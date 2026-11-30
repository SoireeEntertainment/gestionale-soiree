export type {
  WorkNotificationEventType,
  WorkNotificationStatus,
  WorkNotificationActor,
  WorkNotificationSnapshot,
  WorkNotificationPayload,
} from './types'
export { WORK_NOTIFICATION_EVENT_TYPES, WORK_NOTIFICATION_STATUSES } from './types'
export {
  uniqueIds,
  normalizeEmail,
  resolveWorkAssigneeIds,
  resolveRecipientsByUserIds,
  resolveStatusChangeEventType,
} from './recipients'
export { enqueueWorkNotifications } from './enqueue'
export type { EnqueueWorkNotificationInput, EnqueueWorkNotificationResult } from './enqueue'
export {
  processWorkNotificationOutbox,
  scheduleWorkNotificationProcessing,
  retryWorkNotification,
  applyBrevoWebhookEvent,
} from './process'
export { buildWorkNotificationEmail, formatWorkStatusLabel } from './templates'
export { buildWorkSnapshot } from './snapshot'
export { createId } from './id'
export { classifyEmailSendError, computeBackoffMs } from './classify-error'
