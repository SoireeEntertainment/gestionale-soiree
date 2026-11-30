import { NextRequest, NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import { applyBrevoWebhookEvent } from '@/lib/work-notifications'

/**
 * Webhook Brevo transactional.
 * Autenticazione: header `x-soiree-brevo-secret` o query `?secret=` = BREVO_WEBHOOK_SECRET.
 * Documentazione: https://developers.brevo.com/docs/transactional-webhooks
 */
function isAuthorized(request: NextRequest): boolean {
  const secret = process.env.BREVO_WEBHOOK_SECRET?.trim()
  if (!secret) return false
  const header = request.headers.get('x-soiree-brevo-secret')?.trim()
  const query = request.nextUrl.searchParams.get('secret')?.trim()
  return header === secret || query === secret
}

type BrevoHookBody = {
  event?: string
  email?: string
  'message-id'?: string
  messageId?: string
  id?: number | string
  date?: string
  ts?: number
  ts_event?: number
}

export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: BrevoHookBody | BrevoHookBody[]
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const events = Array.isArray(body) ? body : [body]
  let applied = 0
  let duplicates = 0

  for (const ev of events) {
    const eventName = String(ev.event ?? '').trim()
    if (!eventName) continue
    const messageId = (ev['message-id'] || ev.messageId || '').toString().trim() || null
    const email = ev.email?.trim() || null
    const providerEventId = createHash('sha256')
      .update(
        [
          eventName,
          messageId ?? '',
          email ?? '',
          String(ev.id ?? ''),
          String(ev.ts_event ?? ev.ts ?? ev.date ?? ''),
        ].join('|')
      )
      .digest('hex')

    const result = await applyBrevoWebhookEvent({
      providerEventId,
      messageId,
      event: eventName,
      email,
      payload: ev,
    })
    if (result.reason === 'duplicate') duplicates += 1
    else if (result.applied) applied += 1
  }

  return NextResponse.json({ ok: true, applied, duplicates })
}
