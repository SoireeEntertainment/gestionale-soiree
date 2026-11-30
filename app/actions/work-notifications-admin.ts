'use server'

import { z } from 'zod'
import { getCurrentUser } from '@/lib/auth-dev'
import { prisma } from '@/lib/prisma'
import {
  buildWorkSnapshot,
  enqueueWorkNotifications,
  processWorkNotificationOutbox,
  retryWorkNotification,
  scheduleWorkNotificationProcessing,
} from '@/lib/work-notifications'
import { normalizeEmail } from '@/lib/work-notifications/recipients'

function assertAdmin() {
  return getCurrentUser().then((user) => {
    if (!user || user.role !== 'ADMIN') throw new Error('Non autorizzato')
    return user
  })
}

const listSchema = z.object({
  recipient: z.string().optional(),
  eventType: z.string().optional(),
  status: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  take: z.number().int().min(1).max(200).optional(),
})

export async function listWorkNotificationOutbox(input: unknown = {}) {
  await assertAdmin()
  const parsed = listSchema.parse(input ?? {})
  const where: Record<string, unknown> = {}
  if (parsed.recipient?.trim()) {
    where.recipientEmail = { contains: normalizeEmail(parsed.recipient), mode: 'insensitive' }
  }
  if (parsed.eventType?.trim()) where.eventType = parsed.eventType.trim()
  if (parsed.status?.trim()) where.status = parsed.status.trim()
  if (parsed.from || parsed.to) {
    where.createdAt = {
      ...(parsed.from ? { gte: new Date(parsed.from) } : {}),
      ...(parsed.to ? { lte: new Date(parsed.to) } : {}),
    }
  }

  const rows = await prisma.workNotificationOutbox.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: parsed.take ?? 80,
  })

  return rows.map((r) => ({
    id: r.id,
    eventId: r.eventId,
    eventType: r.eventType,
    workId: r.workId,
    recipientUserId: r.recipientUserId,
    recipientEmail: r.recipientEmail,
    status: r.status,
    attempts: r.attempts,
    maxAttempts: r.maxAttempts,
    nextAttemptAt: r.nextAttemptAt.toISOString(),
    providerMessageId: r.providerMessageId,
    lastErrorCode: r.lastErrorCode,
    lastErrorMessage: r.lastErrorMessage,
    createdAt: r.createdAt.toISOString(),
    sentAt: r.sentAt?.toISOString() ?? null,
    deliveredAt: r.deliveredAt?.toISOString() ?? null,
    title:
      typeof r.payloadSnapshot === 'object' &&
      r.payloadSnapshot &&
      'title' in r.payloadSnapshot
        ? String((r.payloadSnapshot as { title?: string }).title ?? '')
        : '',
  }))
}

export async function retryWorkNotificationOutbox(id: string) {
  await assertAdmin()
  return retryWorkNotification(id)
}

export async function processWorkNotificationOutboxNow() {
  await assertAdmin()
  return processWorkNotificationOutbox({ limit: 50 })
}

/**
 * Invio TEST amministrativo non distruttivo verso un destinatario esistente.
 * Non crea/modifica lavori reali.
 */
export async function sendWorkNotificationTestEmail(recipientEmail: string) {
  const user = await assertAdmin()
  const email = normalizeEmail(recipientEmail)
  if (!email) throw new Error('Email non valida')

  const recipient = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' }, isActive: true },
    select: { id: true, name: true, email: true },
  })
  if (!recipient) throw new Error('Utente destinatario non trovato o non attivo')

  await enqueueWorkNotifications(prisma, {
    eventType: 'WORK_TEST',
    actor: { id: user.id, name: user.name },
    snapshot: buildWorkSnapshot({
      id: 'test',
      title: 'TEST notifiche Lavori (nessun lavoro reale)',
      status: 'TODO',
      client: { name: '—' },
      category: { name: '—' },
      deadline: null,
      description: 'Email di diagnostica amministrativa.',
    }, { includeWorkLink: false }),
    recipientUserIds: [recipient.id],
  })

  scheduleWorkNotificationProcessing()
  // Elabora subito per ottenere feedback
  const result = await processWorkNotificationOutbox({ limit: 10 })
  const latest = await prisma.workNotificationOutbox.findFirst({
    where: { recipientEmail: email, eventType: 'WORK_TEST' },
    orderBy: { createdAt: 'desc' },
  })

  return {
    ok: true,
    process: result,
    notification: latest
      ? {
          id: latest.id,
          status: latest.status,
          providerMessageId: latest.providerMessageId,
          lastErrorCode: latest.lastErrorCode,
          lastErrorMessage: latest.lastErrorMessage,
        }
      : null,
  }
}

export async function diagnoseWorkNotificationUser(email: string) {
  await assertAdmin()
  const normalized = normalizeEmail(email)
  const users = await prisma.user.findMany({
    where: {
      OR: [
        { email: { equals: normalized, mode: 'insensitive' } },
        { email: { contains: normalized.split('@')[0] ?? normalized, mode: 'insensitive' } },
      ],
    },
    select: {
      id: true,
      name: true,
      email: true,
      isActive: true,
      role: true,
      clerkId: true,
    },
  })

  const details = []
  for (const u of users) {
    const asPrimary = await prisma.work.count({ where: { assignedToUserId: u.id } })
    const asAssignee = await prisma.workAssignee.count({ where: { userId: u.id } })
    const recent = await prisma.workNotificationOutbox.findMany({
      where: { recipientEmail: normalizeEmail(u.email) },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true,
        eventType: true,
        status: true,
        createdAt: true,
        providerMessageId: true,
        lastErrorCode: true,
      },
    })
    details.push({
      id: u.id,
      name: u.name,
      email: u.email,
      emailNormalized: JSON.stringify(u.email),
      hasSpaces: /\s/.test(u.email),
      isActive: u.isActive,
      role: u.role,
      hasClerkId: Boolean(u.clerkId),
      worksAsPrimary: asPrimary,
      worksAsAssignee: asAssignee,
      recentNotifications: recent.map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
      })),
    })
  }

  return { users: details }
}
