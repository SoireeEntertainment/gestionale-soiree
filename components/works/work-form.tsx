'use client'

import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { Work, Client, Category, User } from '@prisma/client'
import { createWork, updateWork } from '@/app/actions/works'
import { createClient } from '@/app/actions/clients'
import { Button } from '@/components/ui/button'
import { LoadingButton } from '@/components/ui/loading-button'
import { WorkAssigneeMultiSelect } from '@/components/works/work-assignee-multi-select'
import { showToast } from '@/lib/toast'
import { measureAction } from '@/lib/measure-action'
import { WORK_STATUS_META } from '@/lib/work-status'
import { dbDateToDateOnly, formatDateOnly } from '@/lib/timeline-dates'
import { unionWorkAssigneeIds } from '@/lib/work-assignees'

export type WorkFormPrefill = {
  clientId?: string
  title?: string
  description?: string
  deadline?: string
  sourceDailyTaskId?: string
  /** Blocca la modifica del cliente (es. creato da Task). */
  lockClient?: boolean
}

interface WorkFormProps {
  work?: Work & { client: Client; category: Category; assignedTo?: User | null }
  clients: Client[]
  categories: Category[]
  users: User[]
  /** Unione effettiva assegnatari (primario + WorkAssignee) in modifica. */
  initialAssigneeUserIds?: string[]
  clientId?: string
  categoryId?: string
  prefill?: WorkFormPrefill
  onSuccess?: (result?: { workId: string }) => void
}

export function WorkForm({
  work,
  clients,
  categories,
  users,
  initialAssigneeUserIds = [],
  clientId: initialClientId,
  categoryId: initialCategoryId,
  prefill,
  onSuccess,
}: WorkFormProps) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [clientOptions, setClientOptions] = useState<Client[]>(clients)
  const [creatingClient, setCreatingClient] = useState(false)
  const [clientSearch, setClientSearch] = useState('')
  const [clientDropdownOpen, setClientDropdownOpen] = useState(false)
  const clientComboboxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setClientOptions(clients)
  }, [clients])

  const lockedClientId = prefill?.lockClient
    ? prefill.clientId || initialClientId || ''
    : initialClientId || prefill?.clientId || ''

  const buildInitialFormData = () => ({
    title: work?.title || prefill?.title || '',
    description: work?.description || prefill?.description || '',
    clientId: work?.clientId || lockedClientId || '',
    categoryId: work?.categoryId || initialCategoryId || '',
    status: work?.status || 'TODO',
    priority: work?.priority || '',
    startDate: work?.startDate
      ? dbDateToDateOnly(work.startDate)
      : work?.createdAt
        ? formatDateOnly(new Date(work.createdAt))
        : formatDateOnly(new Date()),
    deadline: work?.deadline
      ? dbDateToDateOnly(work.deadline)
      : prefill?.deadline || '',
    assigneeUserIds: work
      ? unionWorkAssigneeIds(work.assignedToUserId, initialAssigneeUserIds)
      : ([] as string[]),
  })
  const [formData, setFormData] = useState(buildInitialFormData)

  useEffect(() => {
    if (work) return
    setFormData(buildInitialFormData())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill?.sourceDailyTaskId, prefill?.clientId, prefill?.title, prefill?.description, prefill?.deadline])

  /** Solo creazione lavoro senza cliente già fissato (es. /works), non dalla scheda cliente */
  const canQuickCreateClient = !work && !lockedClientId && !prefill?.lockClient

  const filteredClients = clientSearch.trim()
    ? clientOptions.filter((c) => c.name.toLowerCase().includes(clientSearch.toLowerCase()))
    : clientOptions
  const exactMatch = clientOptions.find((c) => c.name.toLowerCase() === clientSearch.trim().toLowerCase())
  const showCreateClientOption = Boolean(clientSearch.trim()) && !exactMatch

  useEffect(() => {
    if (!canQuickCreateClient || !clientDropdownOpen) return
    function onDocMouseDown(e: MouseEvent) {
      if (clientComboboxRef.current?.contains(e.target as Node)) return
      setClientDropdownOpen(false)
    }
    document.addEventListener('mousedown', onDocMouseDown)
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  }, [canQuickCreateClient, clientDropdownOpen])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (loading) return
    if (canQuickCreateClient && !formData.clientId) {
      showToast('Seleziona un cliente dall’elenco o creane uno nuovo con il nome che hai digitato.', 'error')
      return
    }
    if (formData.startDate && formData.deadline && formData.startDate > formData.deadline) {
      showToast('La data di partenza deve essere precedente o uguale alla scadenza', 'error')
      return
    }
    setLoading(true)
    showToast(work ? 'Salvataggio…' : 'Creazione lavoro…', 'loading')

    try {
      const data = {
        title: formData.title,
        description: formData.description,
        clientId: formData.clientId,
        categoryId: formData.categoryId,
        status: formData.status,
        priority: formData.priority || undefined,
        startDate: formData.startDate,
        deadline: formData.deadline || undefined,
        assigneeUserIds: formData.assigneeUserIds,
        assignedToUserId: formData.assigneeUserIds[0] ?? null,
      }

      if (work) {
        await measureAction('updateWork', () => updateWork(work.id, data))
        showToast('Lavoro aggiornato con successo', 'success')
        onSuccess?.({ workId: work.id })
      } else {
        const created = await measureAction('createWork', () =>
          createWork({
            ...data,
            sourceDailyTaskId: prefill?.sourceDailyTaskId || undefined,
          })
        )
        showToast('Lavoro creato con successo', 'success')
        setFormData(buildInitialFormData())
        setClientSearch('')
        setClientDropdownOpen(false)
        onSuccess?.({ workId: created.work.id })
      }
      router.refresh()
    } catch (error) {
      const msg = error instanceof Error
        ? error.message
        : (work ? 'Errore durante il salvataggio del lavoro' : 'Errore durante la creazione del lavoro')
      showToast(msg, 'error')
    } finally {
      setLoading(false)
    }
  }

  const handleCreateClientFromSearch = async () => {
    const name = clientSearch.trim()
    if (!name) {
      showToast('Inserisci il nome del nuovo cliente', 'error')
      return
    }
    setCreatingClient(true)
    try {
      const res = await createClient({ name })
      if (res.client) {
        setClientOptions((prev) => [...prev, res.client])
        setFormData((fd) => ({ ...fd, clientId: res.client.id }))
        setClientSearch(res.client.name)
        setClientDropdownOpen(false)
        router.refresh()
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Errore nella creazione del cliente', 'error')
    } finally {
      setCreatingClient(false)
    }
  }

  const handleSelectClient = (c: Client) => {
    setFormData((fd) => ({ ...fd, clientId: c.id }))
    setClientSearch(c.name)
    setClientDropdownOpen(false)
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label className="block text-sm font-medium text-white mb-1">
          Titolo *
        </label>
        <input
          type="text"
          required
          value={formData.title}
          onChange={(e) => setFormData({ ...formData, title: e.target.value })}
          className="w-full px-3 py-2 bg-dark border border-accent/20 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-accent"
        />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-white mb-1">
            Cliente *
          </label>
          {canQuickCreateClient ? (
            <div className="relative" ref={clientComboboxRef}>
              <input
                type="text"
                value={clientSearch}
                onChange={(e) => {
                  const v = e.target.value
                  setClientSearch(v)
                  setClientDropdownOpen(true)
                  setFormData((fd) => {
                    if (!v.trim()) return { ...fd, clientId: '' }
                    const sel = fd.clientId ? clientOptions.find((c) => c.id === fd.clientId) : null
                    if (sel && v.trim().toLowerCase() !== sel.name.toLowerCase()) {
                      return { ...fd, clientId: '' }
                    }
                    return fd
                  })
                }}
                onFocus={() => setClientDropdownOpen(true)}
                placeholder="Cerca cliente o scrivi un nome per crearne uno nuovo"
                autoComplete="off"
                className="w-full px-3 py-2 bg-dark border border-accent/20 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-accent"
              />
              {clientDropdownOpen && (
                <div className="absolute z-30 top-full left-0 right-0 mt-1 max-h-52 overflow-y-auto rounded-md border border-accent/20 bg-dark shadow-lg">
                  {filteredClients.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault()
                        handleSelectClient(c)
                      }}
                      className={`block w-full text-left px-3 py-2 text-sm hover:bg-accent/10 ${
                        formData.clientId === c.id ? 'text-accent' : 'text-white'
                      }`}
                    >
                      {c.name}
                    </button>
                  ))}
                  {showCreateClientOption && (
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault()
                        void handleCreateClientFromSearch()
                      }}
                      disabled={creatingClient}
                      className="block w-full text-left px-3 py-2 text-sm text-accent hover:bg-accent/10 border-t border-white/10 disabled:opacity-50"
                    >
                      {creatingClient ? 'Creazione…' : `➕ Crea cliente “${clientSearch.trim()}”`}
                    </button>
                  )}
                  {filteredClients.length === 0 && !showCreateClientOption && clientSearch.trim() && (
                    <div className="px-3 py-2 text-sm text-white/50">Nessun cliente trovato</div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <select
              required
              value={formData.clientId}
              disabled={Boolean(prefill?.lockClient)}
              onChange={(e) => setFormData({ ...formData, clientId: e.target.value })}
              className="w-full px-3 py-2 bg-dark border border-accent/20 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-accent disabled:cursor-not-allowed disabled:opacity-70"
            >
              <option value="">Seleziona cliente</option>
              {clientOptions.map((client) => (
                <option key={client.id} value={client.id}>
                  {client.name}
                </option>
              ))}
            </select>
          )}
          {prefill?.lockClient ? (
            <p className="mt-1 text-[11px] text-white/40">Cliente fissato dalla Task di origine.</p>
          ) : null}
        </div>

        <div>
          <label className="block text-sm font-medium text-white mb-1">
            Categoria *
          </label>
          <select
            required
            value={formData.categoryId}
            onChange={(e) => setFormData({ ...formData, categoryId: e.target.value })}
            className="w-full px-3 py-2 bg-dark border border-accent/20 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-accent"
          >
            <option value="">Seleziona categoria</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label className="block text-sm font-medium text-white mb-1">
          Descrizione
        </label>
        <textarea
          value={formData.description}
          onChange={(e) => setFormData({ ...formData, description: e.target.value })}
          rows={4}
          className="w-full px-3 py-2 bg-dark border border-accent/20 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-accent"
        />
      </div>

      <div className="grid grid-cols-3 gap-4">
        <div>
          <label className="block text-sm font-medium text-white mb-1">
            Stato
          </label>
          <select
            value={formData.status}
            onChange={(e) => setFormData({ ...formData, status: e.target.value })}
            className="w-full px-3 py-2 bg-dark border border-accent/20 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-accent"
          >
            {Object.entries(WORK_STATUS_META).map(([value, meta]) => (
              <option key={value} value={value}>
                {meta.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium text-white mb-1">
            Priorità
          </label>
          <select
            value={formData.priority}
            onChange={(e) => setFormData({ ...formData, priority: e.target.value })}
            className="w-full px-3 py-2 bg-dark border border-accent/20 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-accent"
          >
            <option value="">Nessuna</option>
            <option value="LOW">Bassa</option>
            <option value="MEDIUM">Media</option>
            <option value="HIGH">Alta</option>
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium text-white mb-1">
            Data di partenza
          </label>
          <input
            type="date"
            value={formData.startDate}
            onChange={(e) => setFormData({ ...formData, startDate: e.target.value })}
            className="w-full px-3 py-2 bg-dark border border-accent/20 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-accent [color-scheme:dark]"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-white mb-1">
            Scadenza
          </label>
          <input
            type="date"
            value={formData.deadline}
            onChange={(e) => setFormData({ ...formData, deadline: e.target.value })}
            className="w-full px-3 py-2 bg-dark border border-accent/20 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-accent [color-scheme:dark]"
          />
        </div>
      </div>

      <div>
        <WorkAssigneeMultiSelect
          users={users}
          value={formData.assigneeUserIds}
          onChange={(assigneeUserIds) => setFormData({ ...formData, assigneeUserIds })}
          label="Assegnato a"
        />
      </div>

      <div className="flex justify-end space-x-2 pt-4">
        <Button
          type="button"
          variant="ghost"
          onClick={() => onSuccess?.()}
          disabled={loading}
        >
          Annulla
        </Button>
        <LoadingButton type="submit" loading={loading} loadingText={work ? 'Salvataggio…' : 'Creazione…'}>
          {work ? 'Salva Modifiche' : 'Crea Lavoro'}
        </LoadingButton>
      </div>
    </form>
  )
}

