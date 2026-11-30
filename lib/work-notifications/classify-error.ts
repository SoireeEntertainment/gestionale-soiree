import { BrevoError } from '@getbrevo/brevo'

export type ClassifiedEmailError = {
  retryable: boolean
  code: string
  message: string
}

export function classifyEmailSendError(err: unknown): ClassifiedEmailError {
  if (err instanceof BrevoError) {
    const status = err.statusCode ?? 0
    const message = err.message || 'Brevo error'
    if (status === 429 || status >= 500) {
      return { retryable: true, code: `HTTP_${status || 500}`, message }
    }
    if (status === 401 || status === 403 || status === 400) {
      return { retryable: false, code: `HTTP_${status}`, message }
    }
    return { retryable: status === 0 || status >= 500, code: `HTTP_${status || 'ERR'}`, message }
  }

  if (err instanceof Error) {
    const msg = err.message
    if (
      msg.includes('Configurazione email incompleta') ||
      msg.includes('BREVO_API_KEY') ||
      msg.includes('EMAIL_FROM')
    ) {
      return { retryable: false, code: 'CONFIG', message: msg }
    }
    if (
      /timeout|econnreset|econnrefused|fetch failed|network|socket|429|temporar/i.test(msg)
    ) {
      return { retryable: true, code: 'TRANSIENT', message: msg }
    }
    return { retryable: false, code: 'SEND_FAILED', message: msg }
  }

  return { retryable: true, code: 'UNKNOWN', message: String(err) }
}

/** Backoff progressivo in ms: 1m, 5m, 15m, 1h, 3h, 6h, 12h, 24h */
export function computeBackoffMs(attempt: number): number {
  const minutes = [1, 5, 15, 60, 180, 360, 720, 1440]
  const idx = Math.min(Math.max(attempt - 1, 0), minutes.length - 1)
  return minutes[idx] * 60_000
}
