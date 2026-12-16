'use server'

import { revalidatePath, unstable_cache } from 'next/cache'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { getCurrentUser, canWrite } from '@/lib/auth-dev'
import { prisma } from '@/lib/prisma'
import { workSchema } from '@/lib/validations'
import { parseDeadlineFromInput } from '@/lib/date-utils'
import { dateOnlyToDbDate, formatDateOnly } from '@/lib/timeline-dates'
import { createDefaultWorkStepsForCategory } from '@/app/actions/work-steps'
import { applyWorkDeadlineFilter } from '@/lib/work-deadline-filter'
import {
  applyDeadlineChangeInTransaction,
  createWorkWithDeadlineHistoryInTransaction,
} from '@/lib/work-due-date-history'
import {
  buildWorkSnapshot,
  enqueueWorkNotifications,
  resolveStatusChangeEventType,
  scheduleWorkNotificationProcessing,
  uniqueIds,
} from '@/lib/work-notifications'
import {
  resolveWorkAssigneeUpdate,
  syncWorkAssigneesInTransaction,
  unionWorkAssigneeIds,
  workAssignedToUserWhere,
} from '@/lib/work-assignees'

function revalidateAssigneePaths(userIds: Array<string | null | undefined>) {
  for (const id of uniqueIds(userIds)) {
    revalidatePath(`/works/person/${id}`)
  }
  revalidatePath('/works')
  revalidatePath('/ped')
  revalidatePath('/profilo')
  revalidatePath('/dashboard')
}

function parseWorkDateField(value: string | undefined | null): Date | null {
  if (!value || typeof value !== 'string' || value.trim() === '') return null
  const trimmed = value.trim().slice(0, 10)
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return dateOnlyToDbDate(trimmed)
  return parseDeadlineFromInput(value)
}

async function loadWorkNotificationContext(workId: string) {
  return prisma.work.findUnique({
    where: { id: workId },
    select: {
      id: true,
      title: true,
      description: true,
      status: true,
      priority: true,
      deadline: true,
      assignedToUserId: true,
      client: { select: { name: true } },
      category: { select: { name: true } },
      assignees: { select: { userId: true } },
    },
  })
}

export async function createWork(data: unknown) {
  const user = await getCurrentUser()
  if (!user || !canWrite(user)) throw new Error('Non autorizzato')

  const validated = workSchema.parse(data)
  const deadlineDate = parseWorkDateField(validated.deadline ?? undefined)
  const startDateParsed =
    parseWorkDateField(validated.startDate ?? undefined) ?? dateOnlyToDbDate(formatDateOnly(new Date()))
  const {
    assigneeUserIds,
    startDate: _start,
    deadline: _deadline,
    sourceDailyTaskId: sourceTaskIdRaw,
    ...workFields
  } = validated
  const sourceDailyTaskId = sourceTaskIdRaw?.trim() || null

  if (sourceDailyTaskId) {
    const task = await prisma.dailyTask.findUnique({
      where: { id: sourceDailyTaskId },
      select: { id: true, userId: true, clientId: true },
    })
    if (!task) throw new Error('Task di origine non trovata')
    if (task.userId !== user.id && user.role !== 'ADMIN') {
      throw new Error('Non autorizzato sulla Task di origine')
    }
    if (!task.clientId) {
      throw new Error('La Task deve avere un cliente per generare un Lavoro')
    }
    if (task.clientId !== validated.clientId) {
      throw new Error('Il cliente del Lavoro deve corrispondere a quello della Task')
    }
    const existing = await prisma.work.findUnique({
      where: { sourceDailyTaskId },
      select: { id: true },
    })
    if (existing) {
      throw new Error('Questa Task ha già un Lavoro collegato')
    }
  }

  const resolvedCreate = resolveWorkAssigneeUpdate({
    currentPrimaryId: null,
    currentAssigneeIds: [],
    assigneeUserIds: assigneeUserIds ?? (workFields.assignedToUserId ? [workFields.assignedToUserId] : []),
    assignedToUserId: workFields.assignedToUserId ?? null,
    assignedToUserIdProvided: true,
  })
  const list = resolvedCreate.nextIds

  let work
  try {
    work = await prisma.$transaction(async (tx) => {
      const created = await createWorkWithDeadlineHistoryInTransaction(tx, {
        changedByUserId: user.id,
        workCreate: {
          ...workFields,
          assignedToUserId: null,
          startDate: startDateParsed,
          deadline: deadlineDate,
          originalDeadline: deadlineDate,
          ...(sourceDailyTaskId ? { sourceDailyTaskId } : {}),
        },
      })

      const synced = await syncWorkAssigneesInTransaction(tx, created.id, list, {
        previousPrimaryId: null,
        preferredPrimaryId: workFields.assignedToUserId ?? list[0] ?? null,
      })

      const full = await tx.work.findUniqueOrThrow({
        where: { id: created.id },
        include: { client: true, category: true },
      })

      if (synced.nextIds.length > 0) {
        await enqueueWorkNotifications(tx, {
          eventType: 'WORK_CREATED',
          actor: { id: user.id, name: user.name },
          snapshot: buildWorkSnapshot(full),
          recipientUserIds: synced.nextIds,
        })
      }

      return full
    })
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002' &&
      sourceDailyTaskId
    ) {
      throw new Error('Questa Task ha già un Lavoro collegato')
    }
    throw error
  }

  if (list.length > 0) scheduleWorkNotificationProcessing()

  try {
    await createDefaultWorkStepsForCategory(work.id, validated.categoryId)
  } catch (stepsErr) {
    console.error('[createWork] default steps error', { workId: work.id, error: stepsErr })
  }

  revalidateAssigneePaths(list)
  revalidatePath(`/clients/${validated.clientId}`)
  revalidatePath('/tasks')

  return { success: true, work }
}

export async function syncWorkAssignees(workId: string, userIds: string[]) {
  const user = await getCurrentUser()
  if (!user || !canWrite(user)) throw new Error('Non autorizzato')

  const before = await prisma.work.findUnique({
    where: { id: workId },
    select: {
      assignedToUserId: true,
      assignees: { select: { userId: true } },
    },
  })
  if (!before) throw new Error('Lavoro non trovato')

  const previousAssigneeIds = unionWorkAssigneeIds(
    before.assignedToUserId,
    before.assignees.map((a) => a.userId)
  )
  const resolved = resolveWorkAssigneeUpdate({
    currentPrimaryId: before.assignedToUserId,
    currentAssigneeIds: previousAssigneeIds,
    assigneeUserIds: userIds,
  })

  await prisma.$transaction(async (tx) => {
    await syncWorkAssigneesInTransaction(tx, workId, resolved.nextIds, {
      previousPrimaryId: before.assignedToUserId,
      preferredPrimaryId: resolved.nextPrimaryId,
    })

    const full = await tx.work.findUniqueOrThrow({
      where: { id: workId },
      include: { client: true, category: true },
    })
    if (resolved.newlyAddedIds.length > 0) {
      await enqueueWorkNotifications(tx, {
        eventType: 'WORK_ASSIGNED',
        actor: { id: user.id, name: user.name },
        snapshot: buildWorkSnapshot(full),
        recipientUserIds: resolved.newlyAddedIds,
      })
    }
  })

  scheduleWorkNotificationProcessing()
  revalidateAssigneePaths([...previousAssigneeIds, ...resolved.nextIds])
  revalidatePath(`/works/${workId}`)
}

export async function removeWorkAssignees(workId: string, userIds: string[]) {
  const user = await getCurrentUser()
  if (!user || !canWrite(user)) throw new Error('Non autorizzato')

  const toRemove = new Set(userIds.filter(Boolean))
  if (toRemove.size === 0) return

  const before = await prisma.work.findUnique({
    where: { id: workId },
    select: {
      assignedToUserId: true,
      assignees: { select: { userId: true } },
    },
  })
  if (!before) throw new Error('Lavoro non trovato')

  const currentIds = unionWorkAssigneeIds(
    before.assignedToUserId,
    before.assignees.map((a) => a.userId)
  )
  const nextIds = currentIds.filter((id) => !toRemove.has(id))

  await prisma.$transaction(async (tx) => {
    await syncWorkAssigneesInTransaction(tx, workId, nextIds, {
      previousPrimaryId: before.assignedToUserId,
    })
  })

  revalidateAssigneePaths([...currentIds, ...nextIds])
  revalidatePath(`/works/${workId}`)
}

export async function updateWork(id: string, data: unknown) {
  const user = await getCurrentUser()
  if (!user || !canWrite(user)) throw new Error('Non autorizzato')

  const validated = workSchema.parse(data)
  const deadlineDate = parseWorkDateField(validated.deadline ?? undefined)
  const startDateParsed = parseWorkDateField(validated.startDate ?? undefined)
  const { assigneeUserIds, startDate: _start, deadline: _deadline, ...workFields } = validated
  const raw = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  const assignedToUserIdProvided = Object.prototype.hasOwnProperty.call(raw, 'assignedToUserId')
  const assigneeUserIdsProvided = Object.prototype.hasOwnProperty.call(raw, 'assigneeUserIds')

  const before = await loadWorkNotificationContext(id)
  if (!before) throw new Error('Lavoro non trovato')
  const previousAssigneeIds = unionWorkAssigneeIds(
    before.assignedToUserId,
    before.assignees.map((a) => a.userId)
  )
  const previousStatus = before.status

  const resolved = resolveWorkAssigneeUpdate({
    currentPrimaryId: before.assignedToUserId,
    currentAssigneeIds: previousAssigneeIds,
    assigneeUserIds: assigneeUserIdsProvided ? (assigneeUserIds ?? []) : undefined,
    assignedToUserId: workFields.assignedToUserId ?? null,
    assignedToUserIdProvided,
  })

  const work = await prisma.$transaction(async (tx) => {
    // Protezione concorrente: se le assegnazioni sono cambiate sotto di noi, interrompi.
    const fresh = await tx.work.findUnique({
      where: { id },
      select: {
        assignedToUserId: true,
        assignees: { select: { userId: true } },
        updatedAt: true,
      },
    })
    if (!fresh) throw new Error('Lavoro non trovato')
    const freshIds = unionWorkAssigneeIds(
      fresh.assignedToUserId,
      fresh.assignees.map((a) => a.userId)
    )
    if (
      freshIds.length !== previousAssigneeIds.length ||
      freshIds.some((uid) => !previousAssigneeIds.includes(uid))
    ) {
      throw new Error('Assegnazioni aggiornate da un altro utente. Ricarica e riprova.')
    }

    await applyDeadlineChangeInTransaction(tx, {
      workId: id,
      newDeadline: deadlineDate,
      changedByUserId: user.id,
      workData: {
        title: workFields.title,
        description: workFields.description || null,
        clientId: workFields.clientId,
        categoryId: workFields.categoryId,
        status: workFields.status,
        priority: workFields.priority ?? null,
        // Primary sync happens via syncWorkAssigneesInTransaction below.
        ...(startDateParsed ? { startDate: startDateParsed } : {}),
      },
    })

    if (resolved.changed || assigneeUserIdsProvided || assignedToUserIdProvided) {
      await syncWorkAssigneesInTransaction(tx, id, resolved.nextIds, {
        previousPrimaryId: before.assignedToUserId,
        preferredPrimaryId: resolved.nextPrimaryId,
      })
    }

    const full = await tx.work.findUniqueOrThrow({
      where: { id },
      include: {
        client: true,
        category: true,
        assignees: { select: { userId: true } },
      },
    })

    const currentAssigneeIds = unionWorkAssigneeIds(
      full.assignedToUserId,
      full.assignees.map((a) => a.userId)
    )
    const actor = { id: user.id, name: user.name }

    const statusEvent = resolveStatusChangeEventType(previousStatus, full.status)
    if (statusEvent) {
      await enqueueWorkNotifications(tx, {
        eventType: statusEvent,
        actor,
        snapshot: buildWorkSnapshot(full, {
          previousStatus,
          nextStatus: full.status,
        }),
        recipientUserIds: currentAssigneeIds,
      })
    }

    if (resolved.newlyAddedIds.length > 0) {
      await enqueueWorkNotifications(tx, {
        eventType: 'WORK_ASSIGNED',
        actor,
        snapshot: buildWorkSnapshot(full),
        recipientUserIds: resolved.newlyAddedIds,
      })
    }

    return full
  })

  scheduleWorkNotificationProcessing()

  revalidateAssigneePaths([...previousAssigneeIds, ...resolved.nextIds])
  revalidatePath(`/works/${id}`)
  revalidatePath(`/clients/${validated.clientId}`)
  return { success: true, work }
}

const updateWorkDatesSchema = z
  .object({
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .refine((d) => d.startDate <= d.deadline, {
    message: 'La data di partenza deve essere precedente o uguale alla scadenza',
  })

export async function updateWorkDates(
  workId: string,
  data: unknown
): Promise<{ success: true; startDate: string; deadline: string }> {
  const user = await getCurrentUser()
  if (!user || !canWrite(user)) throw new Error('Non autorizzato')

  const validated = updateWorkDatesSchema.parse(data)
  const nextDeadline = dateOnlyToDbDate(validated.deadline)

  await prisma.$transaction(async (tx) => {
    await applyDeadlineChangeInTransaction(tx, {
      workId,
      newDeadline: nextDeadline,
      changedByUserId: user.id,
      workData: {
        startDate: dateOnlyToDbDate(validated.startDate),
      },
    })
  })

  revalidatePath('/works')
  revalidatePath(`/works/${workId}`)

  return {
    success: true,
    startDate: validated.startDate,
    deadline: validated.deadline,
  }
}

export async function deleteWork(id: string) {
  const user = await getCurrentUser()
  if (!user || !canWrite(user)) throw new Error('Non autorizzato')

  const work = await prisma.work.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      description: true,
      status: true,
      priority: true,
      deadline: true,
      clientId: true,
      assignedToUserId: true,
      client: { select: { name: true } },
      category: { select: { name: true } },
      assignees: { select: { userId: true } },
    },
  })
  if (!work) throw new Error('Lavoro non trovato')

  const recipientIds = uniqueIds([work.assignedToUserId, ...work.assignees.map((a) => a.userId)])

  await prisma.$transaction(async (tx) => {
    if (recipientIds.length > 0) {
      await enqueueWorkNotifications(tx, {
        eventType: 'WORK_DELETED',
        actor: { id: user.id, name: user.name },
        snapshot: {
          ...buildWorkSnapshot(work, { includeWorkLink: false }),
          includeWorkLink: false,
        },
        recipientUserIds: recipientIds,
      })
    }
    await tx.work.delete({ where: { id } })
  })

  scheduleWorkNotificationProcessing()

  revalidatePath('/works')
  revalidatePath(`/works/${id}`)
  revalidatePath('/tasks')
  revalidatePath('/ped')
  revalidatePath('/profilo')
  revalidatePath(`/clients/${work.clientId}`)
  if (work.assignedToUserId) revalidatePath(`/works/person/${work.assignedToUserId}`)
  for (const assignee of work.assignees) {
    revalidatePath(`/works/person/${assignee.userId}`)
  }
  return { success: true }
}

const workStatusSchema = z.enum(['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'WAITING_CLIENT', 'DONE', 'PAUSED', 'CANCELED'])

const updateWorkFromPedSchema = z.object({
  title: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  status: workStatusSchema.optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).nullable().optional(),
  deadline: z.string().nullable().optional(), // YYYY-MM-DD or null/empty to remove deadline
  assignedToUserId: z.string().nullable().optional(),
  assigneeUserIds: z.array(z.string().min(1)).optional(),
})

export async function updateWorkStatus(workId: string, status: z.infer<typeof workStatusSchema>) {
  const user = await getCurrentUser()
  if (!user || !canWrite(user)) throw new Error('Non autorizzato')
  const parsedStatus = workStatusSchema.parse(status)

  const current = await loadWorkNotificationContext(workId)
  if (!current) throw new Error('Lavoro non trovato')
  if (current.status === parsedStatus) {
    return { success: true, unchanged: true as const }
  }

  const eventType = resolveStatusChangeEventType(current.status, parsedStatus)
  const recipientIds = uniqueIds([
    current.assignedToUserId,
    ...current.assignees.map((a) => a.userId),
  ])

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.work.update({
      where: { id: workId },
      data: { status: parsedStatus },
      include: { client: true, category: true },
    })
    if (eventType && recipientIds.length > 0) {
      await enqueueWorkNotifications(tx, {
        eventType,
        actor: { id: user.id, name: user.name },
        snapshot: buildWorkSnapshot(row, {
          previousStatus: current.status,
          nextStatus: parsedStatus,
        }),
        recipientUserIds: recipientIds,
      })
    }
    return row
  })

  scheduleWorkNotificationProcessing()

  revalidatePath('/works')
  revalidatePath('/ped')
  revalidatePath('/profilo')
  revalidatePath(`/works/${updated.id}`)
  revalidatePath(`/clients/${updated.clientId}`)
  return { success: true }
}

/** Aggiornamento parziale lavoro da contesti calendario/PED. */
export async function updateWorkFromPed(workId: string, payload: unknown) {
  const user = await getCurrentUser()
  if (!user || !canWrite(user)) throw new Error('Non autorizzato')
  const parsed = updateWorkFromPedSchema.parse(payload)

  const current = await prisma.work.findUnique({
    where: { id: workId },
    select: {
      id: true,
      title: true,
      description: true,
      clientId: true,
      categoryId: true,
      status: true,
      priority: true,
      deadline: true,
      assignedToUserId: true,
      assignees: { select: { userId: true } },
    },
  })
  if (!current) throw new Error('Lavoro non trovato')

  const mergedDeadline = parsed.deadline !== undefined
    ? (parsed.deadline ?? '')
    : (current.deadline ? current.deadline.toISOString().slice(0, 10) : '')

  const updatePayload: Record<string, unknown> = {
    title: parsed.title ?? current.title,
    description: parsed.description !== undefined ? (parsed.description ?? '') : (current.description ?? ''),
    clientId: current.clientId,
    categoryId: current.categoryId,
    status: parsed.status ?? current.status,
    priority: parsed.priority !== undefined ? (parsed.priority ?? undefined) : (current.priority ?? undefined),
    deadline: mergedDeadline,
  }

  // Solo se il client PED invia assegnazioni: sync esplicito.
  // Altrimenti omettere preserva le relazioni (niente overwrite da assignedToUserId singolo).
  if (parsed.assigneeUserIds !== undefined) {
    updatePayload.assigneeUserIds = parsed.assigneeUserIds
    updatePayload.assignedToUserId = parsed.assignedToUserId !== undefined
      ? parsed.assignedToUserId
      : (parsed.assigneeUserIds[0] ?? null)
  } else if (parsed.assignedToUserId !== undefined) {
    // Legacy PED single-select: sostituisci il primario nell'insieme esistente.
    const currentIds = unionWorkAssigneeIds(
      current.assignedToUserId,
      current.assignees.map((a) => a.userId)
    )
    const withoutOldPrimary = currentIds.filter((id) => id !== current.assignedToUserId)
    const next = parsed.assignedToUserId
      ? uniqueIds([...withoutOldPrimary, parsed.assignedToUserId])
      : withoutOldPrimary
    updatePayload.assigneeUserIds = next
    updatePayload.assignedToUserId = parsed.assignedToUserId
  }

  const result = await updateWork(workId, updatePayload)

  revalidatePath('/ped')
  return result
}

export async function getWork(id: string) {
  const user = await getCurrentUser()
  if (!user) throw new Error('Non autorizzato')

  return prisma.work.findUnique({
    where: { id },
    include: {
      client: true,
      category: true,
      assignedTo: true,
      sourceDailyTask: {
        select: {
          id: true,
          title: true,
          status: true,
          dueDate: true,
          clientId: true,
          client: { select: { id: true, name: true } },
          user: { select: { id: true, name: true } },
        },
      },
      dueDateHistory: {
        orderBy: [{ isOriginal: 'desc' }, { changedAt: 'asc' }],
        include: { changedBy: { select: { id: true, name: true } } },
      },
    },
  })
}

export async function getWorks(filters?: {
  clientId?: string
  categoryId?: string
  status?: string
  deadlineFilter?: 'SCADUTI' | 'IN_SCADENZA_7_GIORNI' | 'TUTTI'
  assignedUserId?: string
}) {
  const user = await getCurrentUser()
  if (!user) throw new Error('Non autorizzato')

  const where: Record<string, unknown> = {}

  if (filters?.clientId) {
    where.clientId = filters.clientId
  }

  if (filters?.categoryId) {
    where.categoryId = filters.categoryId
  }

  if (filters?.status) {
    where.status = filters.status
  }

  if (filters?.assignedUserId) {
    Object.assign(where, workAssignedToUserWhere(filters.assignedUserId))
  }

  applyWorkDeadlineFilter(where, filters?.deadlineFilter)

  return prisma.work.findMany({
    where,
    select: {
      id: true,
      title: true,
      description: true,
      clientId: true,
      categoryId: true,
      status: true,
      priority: true,
      deadline: true,
      assignedToUserId: true,
      createdAt: true,
      updatedAt: true,
      client: { select: { id: true, name: true } },
      category: { select: { id: true, name: true } },
      assignedTo: { select: { id: true, name: true } },
      assignees: {
        select: {
          userId: true,
          user: { select: { id: true, name: true } },
        },
      },
      steps: { select: { status: true } },
    },
    orderBy: [
      { deadline: { sort: 'asc', nulls: 'last' } },
      { createdAt: 'desc' },
    ],
  })
}

