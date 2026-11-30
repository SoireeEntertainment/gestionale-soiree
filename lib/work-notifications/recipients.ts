import type { Prisma } from '@prisma/client'

export function uniqueIds(ids: Array<string | null | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export type DbClient = Prisma.TransactionClient | {
  work: {
    findUnique: (...args: any[]) => Promise<any>
  }
  user: {
    findMany: (...args: any[]) => Promise<any>
  }
}

/** Unione deduplicata assignedToUserId + WorkAssignee.userId. */
export async function resolveWorkAssigneeIds(
  db: DbClient,
  workId: string
): Promise<string[]> {
  const row = await db.work.findUnique({
    where: { id: workId },
    select: {
      assignedToUserId: true,
      assignees: { select: { userId: true } },
    },
  })
  if (!row) return []
  return uniqueIds([row.assignedToUserId, ...row.assignees.map((a: { userId: string }) => a.userId)])
}

export type ResolvedRecipient = {
  userId: string
  name: string
  email: string | null
  diagnostic: 'ok' | 'inactive' | 'missing_email'
}

export async function resolveRecipientsByUserIds(
  db: DbClient,
  userIds: string[]
): Promise<ResolvedRecipient[]> {
  const ids = uniqueIds(userIds)
  if (ids.length === 0) return []

  const users = (await db.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, email: true, isActive: true },
  })) as Array<{ id: string; name: string; email: string; isActive: boolean }>
  const byId = new Map<string, { id: string; name: string; email: string; isActive: boolean }>(
    users.map((u) => [u.id, u])
  )

  return ids.map((id) => {
    const u = byId.get(id)
    if (!u) {
      return { userId: id, name: 'Utente', email: null, diagnostic: 'inactive' as const }
    }
    if (!u.isActive) {
      return { userId: u.id, name: u.name, email: null, diagnostic: 'inactive' as const }
    }
    const email = u.email?.trim() ? normalizeEmail(u.email) : null
    if (!email) {
      return { userId: u.id, name: u.name, email: null, diagnostic: 'missing_email' as const }
    }
    return { userId: u.id, name: u.name, email, diagnostic: 'ok' as const }
  })
}

/**
 * Evento da usare per una transizione di stato.
 * null = nessuno (stato invariato).
 * DONE → WORK_ARCHIVED; DONE→TODO → WORK_REACTIVATED; altrimenti WORK_STATUS_CHANGED.
 * Una sola notifica per destinatario (mai STATUS_CHANGED + ARCHIVED insieme).
 */
export function resolveStatusChangeEventType(
  previousStatus: string,
  nextStatus: string
): 'WORK_STATUS_CHANGED' | 'WORK_ARCHIVED' | 'WORK_REACTIVATED' | null {
  if (previousStatus === nextStatus) return null
  if (nextStatus === 'DONE') return 'WORK_ARCHIVED'
  if (previousStatus === 'DONE' && nextStatus === 'TODO') return 'WORK_REACTIVATED'
  return 'WORK_STATUS_CHANGED'
}
