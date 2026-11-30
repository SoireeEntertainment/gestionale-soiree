import type { WorkNotificationEventType, WorkNotificationPayload } from './types'

function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;')
}

export function formatWorkStatusLabel(status: string): string {
  const key = status.trim().toUpperCase()
  if (key === 'TODO' || key === 'DA_FARE') return 'Da fare'
  if (key === 'IN_PROGRESS' || key === 'IN_CORSO') return 'In corso'
  if (key === 'IN_REVIEW' || key === 'IN_REVISIONE') return 'In revisione'
  if (key === 'WAITING_CLIENT' || key === 'ATTESA_CLIENTE') return 'Attesa cliente'
  if (key === 'DONE' || key === 'FATTO' || key === 'COMPLETATO') return 'Fatto'
  if (key === 'PAUSED' || key === 'IN_PAUSA') return 'In pausa'
  if (key === 'CANCELED' || key === 'ANNULLATO' || key === 'CANCELLED') return 'Annullato'
  return status
}

function formatDeadline(deadline?: string | null): string {
  if (!deadline) return 'Non impostata'
  const ymd = deadline.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return deadline
  const [y, m, d] = ymd.split('-')
  return `${d}/${m}/${y}`
}

function getAppUrl(): string {
  const raw = process.env.NEXT_PUBLIC_APP_URL?.trim() || 'http://localhost:3000'
  return raw.endsWith('/') ? raw.slice(0, -1) : raw
}

function eventCopy(eventType: WorkNotificationEventType): {
  subjectPrefix: string
  heading: string
  intro: (p: WorkNotificationPayload) => string
} {
  switch (eventType) {
    case 'WORK_CREATED':
      return {
        subjectPrefix: 'Nuovo lavoro assegnato',
        heading: 'Nuovo lavoro assegnato',
        intro: () => 'Ti è stato assegnato un nuovo lavoro nel gestionale Soirëe Studio.',
      }
    case 'WORK_ASSIGNED':
      return {
        subjectPrefix: 'Nuovo lavoro assegnato',
        heading: 'Sei stato aggiunto a un lavoro',
        intro: () => 'Sei stato aggiunto come assegnatario di un lavoro nel gestionale Soirëe Studio.',
      }
    case 'WORK_STATUS_CHANGED':
      return {
        subjectPrefix: 'Stato aggiornato',
        heading: 'Stato lavoro aggiornato',
        intro: (p) =>
          `Lo stato del lavoro è passato da ${formatWorkStatusLabel(p.previousStatus ?? '')} a ${formatWorkStatusLabel(p.nextStatus ?? p.status)}.`,
      }
    case 'WORK_ARCHIVED':
      return {
        subjectPrefix: 'Lavoro completato',
        heading: 'Lavoro completato e archiviato',
        intro: (p) =>
          `Il lavoro è stato segnato come completato da ${p.actorName} e spostato in Archivio.`,
      }
    case 'WORK_REACTIVATED':
      return {
        subjectPrefix: 'Lavoro riattivato',
        heading: 'Lavoro riattivato dall’Archivio',
        intro: (p) => `Il lavoro è stato riattivato da ${p.actorName} e torna operativo.`,
      }
    case 'WORK_DELETED':
      return {
        subjectPrefix: 'Lavoro eliminato',
        heading: 'Lavoro eliminato',
        intro: (p) =>
          `Il lavoro «${p.title}», relativo al cliente ${p.clientName}, è stato eliminato dal gestionale da ${p.actorName} in data ${formatDeadline(p.occurredAt.slice(0, 10))}.`,
      }
    case 'WORK_TEST':
      return {
        subjectPrefix: 'TEST notifica lavori',
        heading: 'Email di TEST – notifiche Lavori',
        intro: () =>
          'Questa è un’email di TEST amministrativo del sistema notifiche Lavori. Nessun lavoro è stato modificato.',
      }
  }
}

export function buildWorkNotificationEmail(payload: WorkNotificationPayload): {
  subject: string
  html: string
  text: string
} {
  const copy = eventCopy(payload.eventType)
  const subject = `Soirëe Studio | ${copy.subjectPrefix}: ${payload.title}`
  const safeTitle = escapeHtml(payload.title)
  const safeUser = escapeHtml(payload.recipientName || 'utente')
  const safeClient = escapeHtml(payload.clientName)
  const safeCategory = escapeHtml(payload.categoryName)
  const safeStatus = escapeHtml(formatWorkStatusLabel(payload.nextStatus ?? payload.status))
  const safeDeadline = escapeHtml(formatDeadline(payload.deadline))
  const safeActor = escapeHtml(payload.actorName)
  const intro = escapeHtml(copy.intro(payload))
  const workUrl =
    payload.includeWorkLink && payload.workId ? `${getAppUrl()}/works/${payload.workId}` : null

  const statusTransition =
    payload.eventType === 'WORK_STATUS_CHANGED' && payload.previousStatus
      ? `<p style="margin:0 0 8px 0;"><strong>Transizione:</strong> ${escapeHtml(formatWorkStatusLabel(payload.previousStatus))} → ${safeStatus}</p>`
      : `<p style="margin:0 0 8px 0;"><strong>Stato:</strong> ${safeStatus}</p>`

  const cta = workUrl
    ? `<div style="margin-top:24px;">
        <a href="${workUrl}" style="display:inline-block;background:#0d9488;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:8px;font-weight:600;">Apri lavoro</a>
      </div>
      <p style="margin:16px 0 0 0;color:#6b7280;font-size:12px;">Se il pulsante non funziona, copia e incolla questo link nel browser:<br/>${workUrl}</p>`
    : `<p style="margin:16px 0 0 0;color:#6b7280;font-size:12px;">Il dettaglio del lavoro non è più disponibile.</p>`

  const html = `
  <div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#111827;background:#f1f5f9;padding:24px;">
    <div style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:24px;">
      <p style="margin:0 0 4px 0;font-size:12px;letter-spacing:0.04em;text-transform:uppercase;color:#0d9488;font-weight:700;">Soirëe Studio</p>
      <h2 style="margin:0 0 12px 0;font-size:20px;color:#0f172a;">${escapeHtml(copy.heading)}</h2>
      <p style="margin:0 0 16px 0;">Ciao ${safeUser},</p>
      <p style="margin:0 0 18px 0;">${intro}</p>

      <div style="border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;background:#f8fafc;">
        <p style="margin:0 0 8px 0;"><strong>Titolo:</strong> ${safeTitle}</p>
        <p style="margin:0 0 8px 0;"><strong>Cliente:</strong> ${safeClient}</p>
        <p style="margin:0 0 8px 0;"><strong>Categoria:</strong> ${safeCategory}</p>
        ${statusTransition}
        <p style="margin:0 0 8px 0;"><strong>Scadenza:</strong> ${safeDeadline}</p>
        <p style="margin:0;"><strong>Azione di:</strong> ${safeActor}</p>
      </div>

      ${cta}
    </div>
  </div>`

  const textLines = [
    `Ciao ${payload.recipientName},`,
    '',
    copy.intro(payload),
    '',
    `Titolo: ${payload.title}`,
    `Cliente: ${payload.clientName}`,
    `Categoria: ${payload.categoryName}`,
    payload.previousStatus
      ? `Stato: ${formatWorkStatusLabel(payload.previousStatus)} → ${formatWorkStatusLabel(payload.nextStatus ?? payload.status)}`
      : `Stato: ${formatWorkStatusLabel(payload.nextStatus ?? payload.status)}`,
    `Scadenza: ${formatDeadline(payload.deadline)}`,
    `Azione di: ${payload.actorName}`,
    '',
    workUrl ? `Apri lavoro: ${workUrl}` : 'Il dettaglio del lavoro non è più disponibile.',
  ]

  return { subject, html, text: textLines.join('\n') }
}
