import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { sendEmail } from '@/lib/email/brevo'
import { classifyEmailSendError, computeBackoffMs } from '@/lib/work-notifications/classify-error'
import { buildWorkNotificationEmail } from '@/lib/work-notifications/templates'
import type { WorkNotificationPayload } from '@/lib/work-notifications/types'

export type ProcessOutboxResult = {
  claimed: number
  accepted: number
  failed: number
  permanentFailed: number
}

/**
 * Claim atomico: PENDING (o FAILED retryable scaduto) → SENDING.
 * Evita doppio invio tra cron e after().
 */
async function claimPendingRows(limit: number): Promise<string[]> {
  const now = new Date()
  const candidates = await prisma.workNotificationOutbox.findMany({
    where: {
      status: { in: ['PENDING', 'FAILED'] },
      nextAttemptAt: { lte: now },
    },
    orderBy: { nextAttemptAt: 'asc' },
    take: limit * 3,
    select: { id: true, attempts: true, maxAttempts: true },
  })

  const eligible = candidates.filter((c) => c.attempts < c.maxAttempts).slice(0, limit)
  const claimed: string[] = []

  for (const row of eligible) {
    const updated = await prisma.workNotificationOutbox.updateMany({
      where: {
        id: row.id,
        status: { in: ['PENDING', 'FAILED'] },
        nextAttemptAt: { lte: now },
      },
      data: {
        status: 'SENDING',
        updatedAt: new Date(),
      },
    })
    if (updated.count === 1) claimed.push(row.id)
  }

  return claimed
}

function asPayload(raw: unknown): WorkNotificationPayload {
  return raw as WorkNotificationPayload
}

export async function processWorkNotificationOutbox(options?: {
  limit?: number
}): Promise<ProcessOutboxResult> {
  const limit = options?.limit ?? 25
  let accepted = 0
  let failed = 0
  let permanentFailed = 0

  const claimedIds = await claimPendingRows(limit)
  if (claimedIds.length === 0) {
    return { claimed: 0, accepted: 0, failed: 0, permanentFailed: 0 }
  }

  const rows = await prisma.workNotificationOutbox.findMany({
    where: { id: { in: claimedIds }, status: 'SENDING' },
  })

  for (const row of rows) {
    if (row.recipientEmail.startsWith('missing:')) {
      await prisma.workNotificationOutbox.update({
        where: { id: row.id },
        data: {
          status: 'SKIPPED_NO_EMAIL',
          lastErrorCode: 'MISSING_EMAIL',
          lastErrorMessage: 'Utente senza indirizzo email',
          attempts: row.attempts + 1,
        },
      })
      continue
    }

    const payload = asPayload(row.payloadSnapshot)
    try {
      const { subject, html, text } = buildWorkNotificationEmail(payload)
      const { messageId } = await sendEmail({
        to: row.recipientEmail,
        subject,
        html,
        text,
        tags: ['work-notification', row.eventType],
        headers: {
          'X-Soiree-Notification-Id': row.id,
          'X-Soiree-Event-Id': row.eventId,
          'X-Soiree-Work-Id': row.workId ?? '',
        },
      })

      await prisma.workNotificationOutbox.update({
        where: { id: row.id },
        data: {
          status: 'ACCEPTED',
          attempts: row.attempts + 1,
          providerMessageId: messageId ?? row.providerMessageId,
          sentAt: new Date(),
          lastErrorCode: null,
          lastErrorMessage: null,
        },
      })
      accepted += 1
    } catch (err) {
      const classified = classifyEmailSendError(err)
      const attempts = row.attempts + 1
      const canRetry = classified.retryable && attempts < row.maxAttempts
      await prisma.workNotificationOutbox.update({
        where: { id: row.id },
        data: {
          status: canRetry ? 'FAILED' : 'FAILED',
          attempts,
          nextAttemptAt: canRetry
            ? new Date(Date.now() + computeBackoffMs(attempts))
            : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
          lastErrorCode: classified.code,
          lastErrorMessage: classified.message.slice(0, 500),
          // Marca permanentemente esauriti i tentativi con nextAttemptAt lontano;
          // il claim filtra attempts < maxAttempts.
        },
      })
      if (canRetry) failed += 1
      else permanentFailed += 1
      console.error('[work-notifications] send failed', {
        id: row.id,
        eventId: row.eventId,
        email: row.recipientEmail,
        code: classified.code,
        retryable: classified.retryable,
        attempts,
      })
    }
  }

  return { claimed: claimedIds.length, accepted, failed, permanentFailed }
}

/** Schedula elaborazione outbox dopo la risposta HTTP (Next.js after). */
export function scheduleWorkNotificationProcessing(): void {
  try {
    // Import dinamico per non rompere contesti non-request (test/script).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { after } = require('next/server') as { after: (fn: () => void) => void }
    after(() => {
      void processWorkNotificationOutbox({ limit: 40 }).catch((err) => {
        console.error('[work-notifications] after() process error', err)
      })
    })
  } catch {
    void processWorkNotificationOutbox({ limit: 40 }).catch((err) => {
      console.error('[work-notifications] process error', err)
    })
  }
}

export async function retryWorkNotification(id: string): Promise<{ ok: boolean; message: string }> {
  const row = await prisma.workNotificationOutbox.findUnique({ where: { id } })
  if (!row) return { ok: false, message: 'Notifica non trovata' }
  if (!['FAILED', 'BOUNCED', 'BLOCKED'].includes(row.status) && row.status !== 'PENDING') {
    if (row.status === 'ACCEPTED' || row.status === 'DELIVERED' || row.status === 'SENDING') {
      return { ok: false, message: 'Notifica già in corso o inviata' }
    }
  }
  if (row.recipientEmail.startsWith('missing:')) {
    return { ok: false, message: 'Destinatario senza email' }
  }

  await prisma.workNotificationOutbox.update({
    where: { id },
    data: {
      status: 'PENDING',
      nextAttemptAt: new Date(),
      // Non azzerare attempts: contano verso maxAttempts; consentiamo un retry manuale
      // alzando maxAttempts se esauriti.
      maxAttempts: Math.max(row.maxAttempts, row.attempts + 3),
      lastErrorCode: null,
      lastErrorMessage: null,
    },
  })

  await processWorkNotificationOutbox({ limit: 5 })
  const refreshed = await prisma.workNotificationOutbox.findUnique({ where: { id } })
  return {
    ok: true,
    message: `Stato aggiornato: ${refreshed?.status ?? 'unknown'}`,
  }
}

export async function applyBrevoWebhookEvent(input: {
  providerEventId: string
  messageId?: string | null
  event: string
  email?: string | null
  payload?: unknown
}): Promise<{ applied: boolean; reason?: string }> {
  try {
    await prisma.brevoWebhookEvent.create({
      data: {
        providerEventId: input.providerEventId,
        messageId: input.messageId ?? null,
        event: input.event,
        email: input.email ?? null,
        payload:
          input.payload === undefined
            ? Prisma.JsonNull
            : (input.payload as Prisma.InputJsonValue),
      },
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return { applied: false, reason: 'duplicate' }
    }
    throw err
  }

  if (!input.messageId) return { applied: true, reason: 'logged_no_message' }

  const event = input.event.toLowerCase()
  let nextStatus: string | null = null
  if (event === 'delivered') nextStatus = 'DELIVERED'
  else if (event === 'hardbounce' || event === 'softbounce' || event === 'bounce') nextStatus = 'BOUNCED'
  else if (event === 'blocked' || event === 'spam' || event === 'invalid_email') nextStatus = 'BLOCKED'
  else if (event === 'request' || event === 'sent') nextStatus = null // già ACCEPTED

  if (!nextStatus) return { applied: true, reason: 'no_status_change' }

  const rows = await prisma.workNotificationOutbox.findMany({
    where: { providerMessageId: input.messageId },
    select: { id: true, status: true },
  })

  for (const row of rows) {
    // Non regressare DELIVERED → altro; non sovrascrivere con stati inferiori fuori ordine.
    if (row.status === 'DELIVERED') continue
    if (nextStatus === 'DELIVERED' || row.status === 'ACCEPTED' || row.status === 'SENDING' || row.status === 'FAILED') {
      await prisma.workNotificationOutbox.update({
        where: { id: row.id },
        data: {
          status: nextStatus,
          deliveredAt: nextStatus === 'DELIVERED' ? new Date() : undefined,
        },
      })
    }
  }

  return { applied: true }
}
