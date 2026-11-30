import type { WorkNotificationSnapshot } from '@/lib/work-notifications/types'

type WorkLike = {
  id: string
  title: string
  description?: string | null
  status: string
  priority?: string | null
  deadline?: Date | string | null
  client?: { name: string } | null
  category?: { name: string } | null
  clientName?: string
  categoryName?: string
}

function deadlineToYmd(deadline?: Date | string | null): string | null {
  if (!deadline) return null
  if (typeof deadline === 'string') return deadline.slice(0, 10)
  return deadline.toISOString().slice(0, 10)
}

export function buildWorkSnapshot(
  work: WorkLike,
  opts?: {
    previousStatus?: string | null
    nextStatus?: string | null
    includeWorkLink?: boolean
    assigneeNames?: string[]
  }
): Omit<WorkNotificationSnapshot, 'actorName' | 'actorId' | 'occurredAt'> {
  const desc = work.description?.trim()
  return {
    workId: work.id,
    title: work.title,
    clientName: work.client?.name ?? work.clientName ?? '—',
    categoryName: work.category?.name ?? work.categoryName ?? '—',
    status: opts?.nextStatus ?? work.status,
    previousStatus: opts?.previousStatus ?? null,
    nextStatus: opts?.nextStatus ?? work.status,
    priority: work.priority ?? null,
    deadline: deadlineToYmd(work.deadline),
    descriptionPreview: desc ? desc.slice(0, 350) : null,
    assigneeNames: opts?.assigneeNames,
    includeWorkLink: opts?.includeWorkLink !== false,
  }
}
