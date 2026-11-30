import { createId } from '@/lib/work-notifications/id'
import {
  normalizeEmail,
  resolveRecipientsByUserIds,
  uniqueIds,
  type DbClient,
} from '@/lib/work-notifications/recipients'
import type {
  WorkNotificationActor,
  WorkNotificationEventType,
  WorkNotificationSnapshot,
} from '@/lib/work-notifications/types'

type EnqueueDb = DbClient & {
  workNotificationOutbox: {
    createMany: (...args: any[]) => Promise<any>
  }
}

export type EnqueueWorkNotificationInput = {
  eventType: WorkNotificationEventType
  /** Se omesso viene generato un eventId univoco. */
  eventId?: string
  actor: WorkNotificationActor
  snapshot: Omit<WorkNotificationSnapshot, 'actorName' | 'actorId' | 'occurredAt'> & {
    occurredAt?: string
  }
  recipientUserIds: string[]
}

export type EnqueueWorkNotificationResult = {
  eventId: string
  eventType: WorkNotificationEventType
  queued: number
  skippedNoEmail: number
  skippedInactive: number
  noRecipients: boolean
}

/**
 * Scrive una riga outbox per destinatario (idempotente su eventId+recipientEmail).
 * Da chiamare nella stessa transazione della mutazione lavoro quando possibile.
 */
export async function enqueueWorkNotifications(
  db: EnqueueDb,
  input: EnqueueWorkNotificationInput
): Promise<EnqueueWorkNotificationResult> {
  const eventId = input.eventId?.trim() || createId()
  const recipientIds = uniqueIds(input.recipientUserIds)
  const occurredAt = input.snapshot.occurredAt ?? new Date().toISOString()

  if (recipientIds.length === 0) {
    return {
      eventId,
      eventType: input.eventType,
      queued: 0,
      skippedNoEmail: 0,
      skippedInactive: 0,
      noRecipients: true,
    }
  }

  const recipients = await resolveRecipientsByUserIds(db, recipientIds)
  let queued = 0
  let skippedNoEmail = 0
  let skippedInactive = 0

  const rows: Array<{
    id: string
    eventId: string
    eventType: string
    workId: string | null
    recipientUserId: string | null
    recipientEmail: string
    payloadSnapshot: object
    status: string
    attempts: number
    nextAttemptAt: Date
  }> = []

  // Dedup per email normalizzata nello stesso evento
  const seenEmails = new Set<string>()

  for (const r of recipients) {
    if (r.diagnostic === 'inactive') {
      skippedInactive += 1
      continue
    }
    if (r.diagnostic === 'missing_email' || !r.email) {
      skippedNoEmail += 1
      const placeholder = `missing:${r.userId}`
      if (seenEmails.has(placeholder)) continue
      seenEmails.add(placeholder)
      rows.push({
        id: createId(),
        eventId,
        eventType: input.eventType,
        workId: input.snapshot.workId,
        recipientUserId: r.userId,
        recipientEmail: placeholder,
        payloadSnapshot: {
          eventId,
          eventType: input.eventType,
          recipientName: r.name,
          actorName: input.actor.name,
          actorId: input.actor.id,
          occurredAt,
          ...input.snapshot,
          includeWorkLink: input.eventType !== 'WORK_DELETED' && Boolean(input.snapshot.workId),
          diagnostic: 'missing_email',
        },
        status: 'SKIPPED_NO_EMAIL',
        attempts: 0,
        nextAttemptAt: new Date(),
      })
      continue
    }

    const email = normalizeEmail(r.email)
    if (seenEmails.has(email)) continue
    seenEmails.add(email)

    rows.push({
      id: createId(),
      eventId,
      eventType: input.eventType,
      workId: input.snapshot.workId,
      recipientUserId: r.userId,
      recipientEmail: email,
      payloadSnapshot: {
        eventId,
        eventType: input.eventType,
        recipientName: r.name,
        actorName: input.actor.name,
        actorId: input.actor.id,
        occurredAt,
        ...input.snapshot,
        includeWorkLink:
          input.snapshot.includeWorkLink !== false &&
          input.eventType !== 'WORK_DELETED' &&
          Boolean(input.snapshot.workId),
      },
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: new Date(),
    })
    queued += 1
  }

  if (rows.length > 0) {
    await db.workNotificationOutbox.createMany({
      data: rows,
      skipDuplicates: true,
    })
  }

  return {
    eventId,
    eventType: input.eventType,
    queued,
    skippedNoEmail,
    skippedInactive,
    noRecipients: false,
  }
}
