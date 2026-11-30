'use client'

import { useCallback, useEffect, useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import {
  diagnoseWorkNotificationUser,
  listWorkNotificationOutbox,
  processWorkNotificationOutboxNow,
  retryWorkNotificationOutbox,
  sendWorkNotificationTestEmail,
} from '@/app/actions/work-notifications-admin'
import { showToast } from '@/lib/toast'

type Row = Awaited<ReturnType<typeof listWorkNotificationOutbox>>[number]

export function WorkNotificationsPanel() {
  const [rows, setRows] = useState<Row[]>([])
  const [recipient, setRecipient] = useState('')
  const [eventType, setEventType] = useState('')
  const [status, setStatus] = useState('')
  const [diagnosis, setDiagnosis] = useState<string>('')
  const [isPending, startTransition] = useTransition()

  const reload = useCallback(() => {
    startTransition(async () => {
      try {
        const data = await listWorkNotificationOutbox({
          recipient: recipient || undefined,
          eventType: eventType || undefined,
          status: status || undefined,
        })
        setRows(data)
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Errore caricamento', 'error')
      }
    })
  }, [recipient, eventType, status])

  useEffect(() => {
    reload()
  }, [reload])

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2">
        <input
          value={recipient}
          onChange={(e) => setRecipient(e.target.value)}
          placeholder="Destinatario (email)"
          className="min-h-[40px] rounded-md border border-accent/20 bg-[#101317] px-3 text-sm text-white"
        />
        <select
          value={eventType}
          onChange={(e) => setEventType(e.target.value)}
          className="min-h-[40px] rounded-md border border-accent/20 bg-[#101317] px-3 text-sm text-white"
        >
          <option value="">Tutti gli eventi</option>
          {[
            'WORK_CREATED',
            'WORK_ASSIGNED',
            'WORK_STATUS_CHANGED',
            'WORK_ARCHIVED',
            'WORK_REACTIVATED',
            'WORK_DELETED',
            'WORK_TEST',
          ].map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="min-h-[40px] rounded-md border border-accent/20 bg-[#101317] px-3 text-sm text-white"
        >
          <option value="">Tutti gli stati</option>
          {['PENDING', 'SENDING', 'ACCEPTED', 'DELIVERED', 'FAILED', 'BOUNCED', 'BLOCKED', 'SKIPPED_NO_EMAIL'].map(
            (v) => (
              <option key={v} value={v}>
                {v}
              </option>
            )
          )}
        </select>
        <Button type="button" variant="secondary" disabled={isPending} onClick={reload}>
          Filtra
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={isPending}
          onClick={() =>
            startTransition(async () => {
              try {
                const r = await processWorkNotificationOutboxNow()
                showToast(`Processati: accepted ${r.accepted}, failed ${r.failed}`, 'success')
                reload()
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'Errore', 'error')
              }
            })
          }
        >
          Elabora coda
        </Button>
      </div>

      <div className="rounded-xl border border-accent/20 bg-accent/[0.04] p-4 space-y-3">
        <p className="text-sm font-semibold text-accent">Diagnostica / TEST</p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={isPending}
            onClick={() =>
              startTransition(async () => {
                try {
                  const email = recipient.trim() || 'enrico@soiree.it'
                  const d = await diagnoseWorkNotificationUser(email)
                  setDiagnosis(JSON.stringify(d, null, 2))
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'Errore diagnostica', 'error')
                }
              })
            }
          >
            Diagnosi utente
          </Button>
          <Button
            type="button"
            disabled={isPending}
            onClick={() =>
              startTransition(async () => {
                try {
                  const email = recipient.trim() || 'enrico@soiree.it'
                  const r = await sendWorkNotificationTestEmail(email)
                  showToast(
                    `TEST: ${r.notification?.status ?? 'n/d'} (messageId: ${r.notification?.providerMessageId ?? '—'})`,
                    r.notification?.status === 'ACCEPTED' ? 'success' : 'error'
                  )
                  setDiagnosis(JSON.stringify(r, null, 2))
                  reload()
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'Errore test', 'error')
                }
              })
            }
          >
            Invia email TEST
          </Button>
        </div>
        {diagnosis ? (
          <pre className="max-h-64 overflow-auto rounded-lg bg-black/40 p-3 text-[11px] text-white/80">
            {diagnosis}
          </pre>
        ) : null}
      </div>

      <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="min-w-full text-left text-xs text-white/80">
          <thead className="bg-white/5 text-[11px] uppercase tracking-wide text-white/50">
            <tr>
              <th className="px-3 py-2">Data</th>
              <th className="px-3 py-2">Evento</th>
              <th className="px-3 py-2">Lavoro</th>
              <th className="px-3 py-2">Destinatario</th>
              <th className="px-3 py-2">Stato</th>
              <th className="px-3 py-2">Tentativi</th>
              <th className="px-3 py-2">Errore</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-white/10">
                <td className="px-3 py-2 whitespace-nowrap">{new Date(r.createdAt).toLocaleString('it-IT')}</td>
                <td className="px-3 py-2">{r.eventType}</td>
                <td className="px-3 py-2 max-w-[180px] truncate" title={r.title}>
                  {r.title || r.workId || '—'}
                </td>
                <td className="px-3 py-2">{r.recipientEmail}</td>
                <td className="px-3 py-2">{r.status}</td>
                <td className="px-3 py-2">
                  {r.attempts}/{r.maxAttempts}
                </td>
                <td className="px-3 py-2 max-w-[160px] truncate" title={r.lastErrorMessage ?? ''}>
                  {r.lastErrorCode || '—'}
                </td>
                <td className="px-3 py-2">
                  {['FAILED', 'BOUNCED', 'BLOCKED', 'PENDING'].includes(r.status) ? (
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-8 px-2 text-accent"
                      disabled={isPending}
                      onClick={() =>
                        startTransition(async () => {
                          try {
                            const res = await retryWorkNotificationOutbox(r.id)
                            showToast(res.message, res.ok ? 'success' : 'error')
                            reload()
                          } catch (err) {
                            showToast(err instanceof Error ? err.message : 'Errore retry', 'error')
                          }
                        })
                      }
                    >
                      Riprova
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-3 py-6 text-center text-white/40">
                  Nessuna notifica in outbox con questi filtri.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  )
}
