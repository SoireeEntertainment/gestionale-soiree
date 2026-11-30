/**
 * Legacy wrapper: le notifiche lavori passano da lib/work-notifications (outbox).
 * Mantenuto per compatibilità import/test storici.
 */
import { sendEmail } from '@/lib/email/brevo'
import { buildWorkNotificationEmail } from '@/lib/work-notifications'

type WorkEmailData = {
  id: string
  title: string
  description?: string | null
  status: string
  priority?: string | null
  deadline?: Date | null
  client: { name: string }
  category: { name: string }
}

type WorkRecipient = {
  id: string
  name: string
  email: string
}

export function buildWorkAssignedEmail({
  user,
  work,
  workUrl,
}: {
  user: WorkRecipient
  work: WorkEmailData
  workUrl: string
}): { subject: string; html: string; text: string } {
  void workUrl
  return buildWorkNotificationEmail({
    eventId: 'legacy',
    eventType: 'WORK_ASSIGNED',
    recipientName: user.name,
    actorName: 'Sistema',
    actorId: 'system',
    occurredAt: new Date().toISOString(),
    workId: work.id,
    title: work.title,
    clientName: work.client.name,
    categoryName: work.category.name,
    status: work.status,
    priority: work.priority,
    deadline: work.deadline ? work.deadline.toISOString().slice(0, 10) : null,
    descriptionPreview: work.description?.trim()?.slice(0, 350) ?? null,
    includeWorkLink: true,
  })
}

export async function sendWorkAssignedEmail({
  user,
  work,
}: {
  user: WorkRecipient
  work: WorkEmailData
}) {
  const workUrl = `${(process.env.NEXT_PUBLIC_APP_URL?.trim() || 'http://localhost:3000').replace(/\/$/, '')}/works/${work.id}`
  const { subject, html, text } = buildWorkAssignedEmail({ user, work, workUrl })
  await sendEmail({
    to: user.email,
    subject,
    html,
    text,
    tags: ['work-notification', 'WORK_ASSIGNED', 'legacy'],
  })
}
