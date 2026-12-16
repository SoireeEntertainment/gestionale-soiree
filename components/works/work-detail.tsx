'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Work, Client, Category, User } from '@prisma/client'
import { format } from 'date-fns'
import { it } from 'date-fns/locale'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { WorkForm } from './work-form'
import { deleteWork } from '@/app/actions/works'
import { useRouter } from 'next/navigation'
import { WorkStatusBadge } from './work-status-badge'
import { WorkChecklistSection } from './work-checklist-section'
import { WorkDueDateHistory } from './work-due-date-history'
import { dbDateToDateOnly, getWorkEffectiveStartDate } from '@/lib/timeline-dates'
import type { CurrentUser } from '@/lib/auth-dev'
import { unionWorkAssigneeIds } from '@/lib/work-assignees'

type DueDateHistoryEntry = {
  id: string
  previousDeadline: Date | null
  newDeadline: Date | null
  changedAt: Date
  isOriginal: boolean
  note: string | null
  changedBy: { id: string; name: string }
}

type SourceDailyTask = {
  id: string
  title: string
  status: string
  dueDate: Date
  clientId: string | null
  client: { id: string; name: string } | null
  user: { id: string; name: string }
}

interface WorkDetailProps {
  work: Work & {
    client: Client
    category: Category
    assignedTo?: User | null
    originalDeadline?: Date | null
    dueDateHistory?: DueDateHistoryEntry[]
    sourceDailyTask?: SourceDailyTask | null
  }
  clients: Client[]
  categories: Category[]
  users: User[]
  currentUser: CurrentUser
  assigneeUserIds?: string[]
  returnTo?: string
}

const priorityLabels: Record<string, string> = {
  LOW: 'Bassa',
  MEDIUM: 'Media',
  HIGH: 'Alta',
}

export function WorkDetail({ work, clients, categories, users, currentUser, assigneeUserIds = [], returnTo = '/works' }: WorkDetailProps) {
  const router = useRouter()
  const [isEditOpen, setIsEditOpen] = useState(false)

  const effectiveAssigneeIds = unionWorkAssigneeIds(work.assignedToUserId, assigneeUserIds)
  const assigneeNames = effectiveAssigneeIds
    .map((id) => users.find((u) => u.id === id)?.name)
    .filter((n): n is string => !!n)
  const isAssigned = effectiveAssigneeIds.includes(currentUser.id)
  const canAdmin = currentUser.role === 'ADMIN'
  const canManage = canAdmin || isAssigned

  const handleDelete = async () => {
    if (!confirm('Sei sicuro di voler eliminare questo lavoro?')) return

    try {
      await deleteWork(work.id)
      router.push(returnTo)
    } catch (error) {
      console.error('Error:', error)
      alert('Errore nell\'eliminazione')
    }
  }

  const isExpired = work.deadline && new Date(work.deadline) < new Date() && work.status !== 'DONE'
  const effectiveStart = getWorkEffectiveStartDate(work)

  return (
    <div className="min-h-screen bg-dark p-4 md:p-6">
      <div className="w-full px-4 md:w-[90vw] md:max-w-[90vw] md:px-6 mx-auto">
        <div className="flex flex-col gap-4 mb-6 md:flex-row md:items-center md:justify-between">
          <div className="min-w-0">
            <Link href={returnTo} className="text-accent hover:underline mb-2 inline-block text-sm md:text-base">
              ← Lavori
            </Link>
            <h1 className="text-2xl md:text-3xl font-bold text-white break-words">{work.title}</h1>
          </div>
          <div className="flex flex-col sm:flex-row gap-2 w-full md:w-auto">
            <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
              <DialogTrigger asChild>
                <Button className="w-full min-h-[44px] md:w-auto md:min-h-0">Modifica</Button>
              </DialogTrigger>
              <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>Modifica Lavoro</DialogTitle>
                </DialogHeader>
                <WorkForm
                  work={work}
                  clients={clients}
                  categories={categories}
                  users={users}
                  initialAssigneeUserIds={effectiveAssigneeIds}
                  onSuccess={() => setIsEditOpen(false)}
                />
              </DialogContent>
            </Dialog>
            <Button variant="danger" onClick={handleDelete} className="w-full min-h-[44px] md:w-auto md:min-h-0">
              Elimina
            </Button>
          </div>
        </div>

        <div className="bg-dark border border-accent/20 rounded-lg p-4 md:p-6 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <div className="text-sm text-white/50 mb-1">Cliente</div>
              <Link
                href={`/clients/${work.clientId}`}
                className="text-accent hover:underline"
              >
                {work.client.name}
              </Link>
            </div>
            <div>
              <div className="text-sm text-white/50 mb-1">Categoria</div>
              <Link
                href={`/categories/${work.categoryId}`}
                className="text-accent hover:underline"
              >
                {work.category.name}
              </Link>
            </div>
            <div>
              <div className="text-sm text-white/50 mb-1">Stato</div>
              <WorkStatusBadge status={work.status} className="text-sm" />
            </div>
            {work.priority && (
              <div>
                <div className="text-sm text-white/50 mb-1">Priorità</div>
                <span className="text-white">{priorityLabels[work.priority]}</span>
              </div>
            )}
            <div>
              <div className="text-sm text-white/50 mb-1">Data di partenza</div>
              <span className="text-white">
                {format(effectiveStart, 'dd MMMM yyyy', { locale: it })}
              </span>
            </div>
            {work.deadline && (
              <div>
                <div className="text-sm text-white/50 mb-1">Scadenza</div>
                <span className={isExpired ? 'text-red-400' : 'text-white'}>
                  {format(new Date(work.deadline), 'dd MMMM yyyy HH:mm', { locale: it })}
                  {isExpired && <span className="ml-2 text-xs">(Scaduto)</span>}
                </span>
              </div>
            )}
            <div>
              <div className="text-sm text-white/50 mb-1">Assegnato a</div>
              <span className="text-white">
                {assigneeNames.length > 0 ? assigneeNames.join(', ') : 'Non assegnato'}
              </span>
            </div>
          </div>

          {work.sourceDailyTask ? (
            <div className="rounded-xl border border-accent/20 bg-accent/[0.04] p-4">
              <div className="text-sm font-semibold text-accent mb-2">Task di origine</div>
              <div className="space-y-1 text-sm text-white/80">
                <p className="font-medium text-white">{work.sourceDailyTask.title}</p>
                <p>
                  Cliente:{' '}
                  <span className="text-white/70">
                    {work.sourceDailyTask.client?.name ?? work.client.name}
                  </span>
                </p>
                <p>
                  Scadenza Task:{' '}
                  <span className="text-white/70">
                    {format(
                      new Date(`${dbDateToDateOnly(work.sourceDailyTask.dueDate)}T12:00:00`),
                      'dd MMMM yyyy',
                      { locale: it }
                    )}
                  </span>
                </p>
                <p>
                  Stato Task:{' '}
                  <span className="text-white/70">
                    {work.sourceDailyTask.status === 'DONE' ? 'Completata' : 'Aperta'}
                  </span>
                </p>
                <Link
                  href={`/tasks?taskId=${work.sourceDailyTask.id}`}
                  className="mt-2 inline-flex text-accent hover:underline"
                >
                  Apri nella pagina Task
                </Link>
              </div>
            </div>
          ) : null}

          <div>
            <div className="text-sm text-white/50 mb-1">Descrizione</div>
            {work.description ? (
              <div className="text-white whitespace-pre-wrap break-words leading-relaxed">{work.description}</div>
            ) : (
              <span className="text-white/50">Nessuna descrizione</span>
            )}
          </div>
        </div>

        <div className="mt-6">
          <WorkChecklistSection
            workId={work.id}
            workStatus={work.status}
            categoryName={work.category.name}
            canManage={canManage}
            canAdmin={canAdmin}
          />
        </div>

        <div className="mt-6">
          <WorkDueDateHistory
            originalDeadline={work.originalDeadline ?? null}
            history={work.dueDateHistory ?? []}
          />
        </div>
      </div>
    </div>
  )
}

