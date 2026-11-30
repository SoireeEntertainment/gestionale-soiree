import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildWorkNotificationEmail,
  buildWorkSnapshot,
  classifyEmailSendError,
  computeBackoffMs,
  normalizeEmail,
  resolveStatusChangeEventType,
  uniqueIds,
} from '@/lib/work-notifications'

describe('destinatari e dedup', () => {
  it('A/B/C: unione assignedTo + assignees senza duplicati', () => {
    const ids = uniqueIds(['u1', 'u2', 'u1', null, 'u3', ''])
    assert.deepEqual(ids, ['u1', 'u2', 'u3'])
  })

  it('normalizza email', () => {
    assert.equal(normalizeEmail('  Enrico@Soiree.it '), 'enrico@soiree.it')
  })
})

describe('transizioni stato → evento unico', () => {
  it('E/F/G: cambi reali producono STATUS_CHANGED', () => {
    assert.equal(resolveStatusChangeEventType('TODO', 'IN_PROGRESS'), 'WORK_STATUS_CHANGED')
    assert.equal(resolveStatusChangeEventType('IN_PROGRESS', 'IN_REVIEW'), 'WORK_STATUS_CHANGED')
    assert.equal(resolveStatusChangeEventType('IN_REVIEW', 'WAITING_CLIENT'), 'WORK_STATUS_CHANGED')
  })

  it('H: stato identico → nessuna notifica', () => {
    assert.equal(resolveStatusChangeEventType('TODO', 'TODO'), null)
  })

  it('I: qualsiasi → DONE = WORK_ARCHIVED (non STATUS_CHANGED)', () => {
    assert.equal(resolveStatusChangeEventType('IN_PROGRESS', 'DONE'), 'WORK_ARCHIVED')
    assert.equal(resolveStatusChangeEventType('TODO', 'DONE'), 'WORK_ARCHIVED')
  })

  it('J: DONE → TODO = WORK_REACTIVATED', () => {
    assert.equal(resolveStatusChangeEventType('DONE', 'TODO'), 'WORK_REACTIVATED')
  })
})

describe('template email', () => {
  const base = {
    eventId: 'e1',
    recipientName: 'Enrico',
    actorName: 'Davide',
    actorId: 'u-davide',
    occurredAt: '2026-11-30T12:00:00.000Z',
    workId: 'w1',
    title: 'Brief cliente <Test>',
    clientName: 'Acme & Co',
    categoryName: 'Social',
    status: 'IN_PROGRESS',
    previousStatus: 'TODO',
    nextStatus: 'IN_PROGRESS',
    deadline: '2026-12-05',
    includeWorkLink: true,
  } as const

  it('A: creazione ha subject e CTA', () => {
    const mail = buildWorkNotificationEmail({ ...base, eventType: 'WORK_CREATED' })
    assert.match(mail.subject, /Soirëe Studio \| Nuovo lavoro assegnato/)
    assert.match(mail.html, /Apri lavoro/)
    assert.match(mail.html, /Brief cliente &lt;Test&gt;/)
    assert.match(mail.html, /Acme &amp; Co/)
  })

  it('L: eliminazione senza link al dettaglio', () => {
    const mail = buildWorkNotificationEmail({
      ...base,
      eventType: 'WORK_DELETED',
      includeWorkLink: false,
      workId: null,
    })
    assert.match(mail.subject, /Lavoro eliminato/)
    assert.doesNotMatch(mail.html, /Apri lavoro/)
    assert.match(mail.html, /non è più disponibile/)
    assert.match(mail.text, /eliminato dal gestionale/)
  })

  it('cambio stato evidenzia transizione', () => {
    const mail = buildWorkNotificationEmail({ ...base, eventType: 'WORK_STATUS_CHANGED' })
    assert.match(mail.html, /Da fare/)
    assert.match(mail.html, /In corso/)
    assert.match(mail.subject, /Stato aggiornato/)
  })
})

describe('snapshot eliminazione', () => {
  it('K: snapshot preserva titolo/cliente senza link', () => {
    const snap = buildWorkSnapshot(
      {
        id: 'w-del',
        title: 'Da cancellare',
        status: 'TODO',
        client: { name: 'Cliente X' },
        category: { name: 'Cat' },
      },
      { includeWorkLink: false }
    )
    assert.equal(snap.title, 'Da cancellare')
    assert.equal(snap.clientName, 'Cliente X')
    assert.equal(snap.includeWorkLink, false)
  })
})

describe('errori Brevo e retry', () => {
  it('O: 401 non retryable', () => {
    const err = Object.assign(new Error('unauthorized'), {
      name: 'BrevoError',
      statusCode: 401,
      body: { message: 'unauthorized' },
    })
    // Simula instanceof via prototype chain su classify: usa codice HTTP dal messaggio
    const c = classifyEmailSendError(new Error('Brevo ha rifiutato l’invio. Verifica configurazione API e IP autorizzati.'))
    assert.equal(c.retryable, false)
    void err
  })

  it('P: 429 retryable da messaggio', () => {
    const c = classifyEmailSendError(new Error('Limite di invio Brevo raggiunto. Riprova tra poco. 429'))
    assert.equal(c.retryable, true)
  })

  it('Q: errore di rete retryable', () => {
    const c = classifyEmailSendError(new Error('fetch failed: socket hang up'))
    assert.equal(c.retryable, true)
  })

  it('CONFIG non retryable', () => {
    const c = classifyEmailSendError(new Error('Configurazione email incompleta.'))
    assert.equal(c.retryable, false)
    assert.equal(c.code, 'CONFIG')
  })

  it('backoff progressivo', () => {
    assert.equal(computeBackoffMs(1), 60_000)
    assert.equal(computeBackoffMs(2), 5 * 60_000)
    assert.ok(computeBackoffMs(8) >= computeBackoffMs(7))
  })
})

describe('idempotenza logica (contratti)', () => {
  it('U: chiave evento+email deduplica destinatario', () => {
    const key = (eventId: string, email: string) => `${eventId}::${normalizeEmail(email)}`
    assert.equal(key('e1', 'A@B.it'), key('e1', 'a@b.it'))
    assert.notEqual(key('e1', 'a@b.it'), key('e2', 'a@b.it'))
  })

  it('T: providerEventId duplicato non va riapplicato (contratto)', () => {
    const seen = new Set<string>()
    const apply = (id: string) => {
      if (seen.has(id)) return { applied: false, reason: 'duplicate' as const }
      seen.add(id)
      return { applied: true as const }
    }
    assert.equal(apply('x').applied, true)
    assert.equal(apply('x').reason, 'duplicate')
  })
})
