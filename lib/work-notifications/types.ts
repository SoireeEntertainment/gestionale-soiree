export const WORK_NOTIFICATION_EVENT_TYPES = [
  'WORK_CREATED',
  'WORK_ASSIGNED',
  'WORK_STATUS_CHANGED',
  'WORK_ARCHIVED',
  'WORK_REACTIVATED',
  'WORK_DELETED',
  'WORK_TEST',
] as const

export type WorkNotificationEventType = (typeof WORK_NOTIFICATION_EVENT_TYPES)[number]

export const WORK_NOTIFICATION_STATUSES = [
  'PENDING',
  'SENDING',
  'ACCEPTED',
  'DELIVERED',
  'FAILED',
  'BOUNCED',
  'BLOCKED',
  'SKIPPED_NO_EMAIL',
] as const

export type WorkNotificationStatus = (typeof WORK_NOTIFICATION_STATUSES)[number]

export type WorkNotificationActor = {
  id: string
  name: string
}

export type WorkNotificationSnapshot = {
  workId: string | null
  title: string
  clientName: string
  categoryName: string
  status: string
  previousStatus?: string | null
  nextStatus?: string | null
  priority?: string | null
  deadline?: string | null
  descriptionPreview?: string | null
  assigneeNames?: string[]
  actorName: string
  actorId: string
  occurredAt: string
  includeWorkLink: boolean
}

export type WorkNotificationPayload = WorkNotificationSnapshot & {
  eventId: string
  eventType: WorkNotificationEventType
  recipientName: string
}
