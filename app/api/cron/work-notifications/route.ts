import { NextRequest, NextResponse } from 'next/server'
import { processWorkNotificationOutbox } from '@/lib/work-notifications'

function isAuthorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim()
  if (!secret) return false
  const authHeader = request.headers.get('authorization')
  const token = authHeader?.replace(/^Bearer\s+/i, '').trim()
  return token === secret
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    console.error('[cron/work-notifications] unauthorized')
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const result = await processWorkNotificationOutbox({ limit: 50 })
    return NextResponse.json({ ok: true, ...result })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal error'
    console.error('[cron/work-notifications] FAILED', { message })
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  return GET(request)
}
