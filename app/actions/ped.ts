'use server'

import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { Prisma } from '@prisma/client'
import { getCurrentUser } from '@/lib/auth-dev'
import { prisma } from '@/lib/prisma'
import { toDateString, getISOWeekStart, getCalendarRangeUTC, planFillMonthDates } from '@/lib/ped-utils'
import { getEffectiveLabel, PED_LABEL_ORDER, DEFAULT_LABEL, DONE_LABEL, PED_LABELS, type PedLabel } from '@/lib/pedLabels'
import {
  applyPersonalCompletionChange,
  completionAfterAssigneeChange,
  initialCompletionOnCreate,
  isDelegatedContent,
  isGloballyCompleted,
  isPersonallyCompleted,
} from '@/lib/ped-dual-completion'
import { pedClientSettingSchema, pedItemCreateSchema, pedItemUpdateSchema, pedItemSetLabelSchema } from '@/lib/validations'
import {
  markShootingReelPublishedIfNeeded,
  resolveShootingReelForPedItem,
  syncLinkedShootingReelAfterPedStatusChange,
} from '@/lib/shooting-reel-sync'

export type WorkDeadlineForPed = {
  id: string
  title: string
  description?: string | null
  status: string
  priority?: string | null
  date: string
  deadline: string
  clientId: string
  categoryId: string
  assignedToUserId?: string | null
  assigneeUserIds: string[]
  client: { id: string; name: string }
  category: { id: string; name: string }
}

async function getOwnerId(): Promise<string | null> {
  const user = await getCurrentUser()
  return user?.id ?? null
}

export async function getAssignedWorkDeadlinesForPed(
  userId: string,
  rangeStart: Date,
  rangeEnd: Date
): Promise<WorkDeadlineForPed[]> {
  const rows = await prisma.work.findMany({
    where: {
      deadline: { gte: rangeStart, lte: rangeEnd },
      OR: [
        { assignedToUserId: userId },
        { assignees: { some: { userId } } },
      ],
    },
    select: {
      id: true,
      title: true,
      description: true,
      status: true,
      priority: true,
      deadline: true,
      clientId: true,
      categoryId: true,
      assignedToUserId: true,
      client: { select: { id: true, name: true } },
      category: { select: { id: true, name: true } },
      assignees: { select: { userId: true } },
    },
    orderBy: [
      { deadline: 'asc' },
      { createdAt: 'desc' },
    ],
  })

  return rows
    .filter((w) => !!w.deadline)
    .map((w) => ({
      id: w.id,
      title: w.title,
      description: w.description ?? null,
      status: w.status,
      priority: w.priority ?? null,
      date: w.deadline!.toISOString().slice(0, 10),
      deadline: w.deadline!.toISOString(),
      clientId: w.clientId,
      categoryId: w.categoryId,
      assignedToUserId: w.assignedToUserId ?? null,
      assigneeUserIds: w.assignees.map((a) => a.userId),
      client: w.client,
      category: w.category,
    }))
}

/** Per "Guarda PED di...": se fornito, usa questo userId come owner (solo lettura dati). Richiede utente loggato. */
async function getViewOwnerId(viewAsUserId: string | undefined): Promise<string | null> {
  const current = await getCurrentUser()
  if (!current) return null
  if (viewAsUserId) return viewAsUserId
  return current.id
}

async function ensureSortOrderColumn(): Promise<void> {
  try {
    await prisma.$executeRawUnsafe(
      'ALTER TABLE ped_items ADD COLUMN sortOrder INTEGER NOT NULL DEFAULT 0'
    )
  } catch {
    // Colonna già presente
  }
}

export async function getPedMonth(year: number, month: number, viewAsUserId?: string) {
  const ownerId = await getViewOwnerId(viewAsUserId)
  if (!ownerId) throw new Error('Non autorizzato')

  const { start: startDate, end: endDate } = getCalendarRangeUTC(year, month)

  const settings = await prisma.pedClientSetting.findMany({
    where: { ownerId },
    select: {
      id: true,
      ownerId: true,
      clientId: true,
      contentsPerWeek: true,
      publishingWeekdays: true,
      platforms: true,
      createdAt: true,
      updatedAt: true,
      client: { select: { id: true, name: true } },
    },
  })

  const itemWhere = {
    OR: [{ ownerId }, { assignedToUserId: ownerId }],
    date: { gte: startDate, lte: endDate },
  }
  const [allItemsRaw, assignedWorkDeadlines] = await Promise.all([
    prisma.pedItem.findMany({
      where: itemWhere,
      select: {
      id: true,
      ownerId: true,
      assignedToUserId: true,
      clientId: true,
      date: true,
      kind: true,
      type: true,
      title: true,
      description: true,
      priority: true,
      label: true,
      status: true,
      ownerCompleted: true,
      assigneeCompleted: true,
      ownerCompletedAt: true,
      assigneeCompletedAt: true,
      workId: true,
      isExtra: true,
      sortOrder: true,
      platforms: true,
      shootingReelId: true,
      createdAt: true,
      updatedAt: true,
      client: { select: { id: true, name: true } },
      work: { select: { id: true, title: true } },
      owner: { select: { id: true, name: true } },
      assignedTo: { select: { id: true, name: true } },
      shootingReel: {
        select: {
          id: true,
          topic: true,
          published: true,
          shooting: { select: { id: true, name: true, date: true, location: true } },
        },
      },
    },
    }),
    getAssignedWorkDeadlinesForPed(ownerId, startDate, endDate),
  ])

  // Ordine: date → ordine etichetta personale (PED visualizzato) → sortOrder → createdAt
  const labelOrder = (item: (typeof allItemsRaw)[0]) => {
    const personalDone = isPersonallyCompleted(item, ownerId)
    if (personalDone && isDelegatedContent(item) && !isGloballyCompleted(item)) {
      // Completamento personale senza globale: ordina come "fatto per me" in fondo al gruppo aperto
      return PED_LABEL_ORDER[DONE_LABEL]
    }
    if (isGloballyCompleted(item)) return PED_LABEL_ORDER[DONE_LABEL]
    return PED_LABEL_ORDER[getEffectiveLabel(item)] ?? 1
  }
  const items = [...allItemsRaw].sort((a, b) => {
    const da = new Date(a.date).getTime()
    const db = new Date(b.date).getTime()
    if (da !== db) return da - db
    const orderA = labelOrder(a)
    const orderB = labelOrder(b)
    if (orderA !== orderB) return orderA - orderB
    const soA = a.sortOrder ?? 0
    const soB = b.sortOrder ?? 0
    if (soA !== soB) return soA - soB
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  })

  // Statistiche personali del PED visualizzato (ownerId = soggetto PED)
  const dailyStats: Record<string, { total: number; done: number; remainingPct: number; remainingCount: number }> = {}
  const weekMap = new Map<string, { total: number; done: number }>()
  let monthlyTotal = 0
  let monthlyDone = 0

  for (const item of items) {
    const dayKey = toDateString(new Date(item.date))
    if (!dailyStats[dayKey]) dailyStats[dayKey] = { total: 0, done: 0, remainingPct: 0, remainingCount: 0 }
    dailyStats[dayKey].total++
    if (isPersonallyCompleted(item, ownerId)) dailyStats[dayKey].done++
    monthlyTotal++
    if (isPersonallyCompleted(item, ownerId)) monthlyDone++

    const weekStart = getISOWeekStart(new Date(item.date))
    const weekKey = toDateString(weekStart)
    if (!weekMap.has(weekKey)) weekMap.set(weekKey, { total: 0, done: 0 })
    const w = weekMap.get(weekKey)!
    w.total++
    if (isPersonallyCompleted(item, ownerId)) w.done++
  }

  for (const key of Object.keys(dailyStats)) {
    const s = dailyStats[key]
    s.remainingCount = s.total - s.done
    s.remainingPct = s.total === 0 ? 0 : Math.round((s.remainingCount / s.total) * 100)
  }

  const weeklyStats = Array.from(weekMap.entries()).map(([weekStart, { total, done }]) => {
    const d = new Date(weekStart + 'T00:00:00.000Z')
    d.setUTCDate(d.getUTCDate() + 6)
    return {
      weekStart,
      weekEnd: toDateString(d),
      total,
      done,
    }
  })

  const settingsSorted = [...settings].sort((a, b) =>
    a.client.name.localeCompare(b.client.name, 'it')
  )

  return {
    pedClientSettings: settingsSorted.map((s) => ({
      ...s,
      publishingWeekdays: Array.isArray((s as { publishingWeekdays?: number[] }).publishingWeekdays)
        ? (s as { publishingWeekdays: number[] }).publishingWeekdays
        : [],
      platforms: (s as { platforms?: string[] }).platforms ?? [],
    })),
    pedItems: items.map((i) => ({ ...i, platforms: (i as { platforms?: string[] }).platforms ?? [] })),
    assignedWorkDeadlines,
    computedStats: {
      dailyStats,
      weeklyStats,
      monthlyStats: { total: monthlyTotal, done: monthlyDone },
    },
  }
}

/** Statistiche PED per un giorno per un utente (owner o assignedTo). Autorizzato solo se currentUser.id === userId. */
export async function getPedDailyStatsForUser(userId: string, dateKey: string): Promise<{
  total: number
  remaining: number
  done: number
  byLabel: Record<PedLabel, number>
}> {
  const current = await getCurrentUser()
  if (!current || current.id !== userId) throw new Error('Non autorizzato')

  const dayStart = new Date(dateKey + 'T00:00:00.000Z')
  const dayEnd = new Date(dateKey + 'T23:59:59.999Z')
  const itemWhere = {
    OR: [{ ownerId: userId }, { assignedToUserId: userId }],
    date: { gte: dayStart, lte: dayEnd },
  }
  const items = await prisma.pedItem.findMany({
    where: itemWhere,
    select: {
      status: true,
      label: true,
      priority: true,
      kind: true,
      ownerId: true,
      assignedToUserId: true,
      ownerCompleted: true,
      assigneeCompleted: true,
    },
  })

  const byLabel: Record<PedLabel, number> = {
    IN_APPROVAZIONE: 0,
    DA_FARE: 0,
    PRONTO_NON_PUBBLICATO: 0,
    FATTO: 0,
  }
  let done = 0
  for (const item of items) {
    const personalDone = isPersonallyCompleted(item, userId)
    const label = personalDone
      ? DONE_LABEL
      : getEffectiveLabel(item) === DONE_LABEL
        ? DEFAULT_LABEL
        : getEffectiveLabel(item)
    byLabel[label] = (byLabel[label] ?? 0) + 1
    if (personalDone) done++
  }
  const total = items.length
  const remaining = total - done
  return { total, remaining, done, byLabel }
}

function isOverviewAdmin(current: { name: string | null }): boolean {
  return current.name === 'Cristian Palazzolo' || current.name === 'Davide Piccolo'
}

/** Conteggio task PED nel giorno (dateKey YYYY-MM-DD). Autorizzato se currentUser.id === userId o overview-admin. */
export async function getPedDailyTaskCountForUser(userId: string, dateKey: string): Promise<number> {
  const current = await getCurrentUser()
  if (!current) throw new Error('Non autorizzato')
  const isSelf = current.id === userId
  if (!isSelf && !isOverviewAdmin(current)) throw new Error('Non autorizzato')
  const dayStart = new Date(dateKey + 'T00:00:00.000Z')
  const dayEnd = new Date(dateKey + 'T23:59:59.999Z')
  return prisma.pedItem.count({
    where: {
      OR: [{ ownerId: userId }, { assignedToUserId: userId }],
      date: { gte: dayStart, lte: dayEnd },
    },
  })
}

/** Conteggio task PED nella settimana ISO corrente per un utente. Autorizzato se currentUser.id === userId o utente è overview-admin. */
export async function getPedWeeklyTaskCountForUser(userId: string): Promise<number> {
  const current = await getCurrentUser()
  if (!current) throw new Error('Non autorizzato')
  const isSelf = current.id === userId
  if (!isSelf && !isOverviewAdmin(current)) throw new Error('Non autorizzato')

  const now = new Date()
  const weekStart = getISOWeekStart(now)
  const weekEnd = new Date(weekStart)
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 6)
  weekEnd.setUTCHours(23, 59, 59, 999)
  const count = await prisma.pedItem.count({
    where: {
      OR: [{ ownerId: userId }, { assignedToUserId: userId }],
      date: { gte: weekStart, lte: weekEnd },
    },
  })
  return count
}

/** Conteggio task PED nel mese corrente (UTC) per un utente. Autorizzato se currentUser.id === userId o overview-admin. */
export async function getPedMonthlyTaskCountForUser(userId: string): Promise<number> {
  const current = await getCurrentUser()
  if (!current) throw new Error('Non autorizzato')
  const isSelf = current.id === userId
  if (!isSelf && !isOverviewAdmin(current)) throw new Error('Non autorizzato')

  const now = new Date()
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0))
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999))
  return prisma.pedItem.count({
    where: {
      OR: [{ ownerId: userId }, { assignedToUserId: userId }],
      date: { gte: monthStart, lte: monthEnd },
    },
  })
}

export type FillPedMonthForClientResult = {
  created: number
  clientName: string
  warning?: string
}

export async function fillPedMonth(year: number, month: number) {
  const ownerId = await getOwnerId()
  if (!ownerId) throw new Error('Non autorizzato')

  const settings = await prisma.pedClientSetting.findMany({
    where: { ownerId },
    include: { client: { select: { id: true, name: true } } },
  })
  const settingsSorted = settings
    .filter((s) => s.contentsPerWeek > 0)
    .sort((a, b) => a.client.name.localeCompare(b.client.name, 'it'))

  const startStr = `${year}-${String(month).padStart(2, '0')}-01 00:00:00`
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const endStr = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')} 23:59:59`
  const existingItems = await prisma.pedItem.findMany({
    where: {
      ownerId,
      date: { gte: new Date(startStr), lte: new Date(endStr) },
      isExtra: false,
    },
    select: { clientId: true, date: true },
  })
  const existingByClient = new Map<string, string[]>()
  for (const item of existingItems) {
    const dateKey = item.date.toISOString().slice(0, 10)
    const list = existingByClient.get(item.clientId) ?? []
    list.push(dateKey)
    existingByClient.set(item.clientId, list)
  }

  for (const setting of settingsSorted) {
    const plan = planFillMonthDates({
      year,
      month,
      targetCount: setting.contentsPerWeek,
      publishingWeekdays: setting.publishingWeekdays ?? [],
      existingDateKeys: existingByClient.get(setting.clientId) ?? [],
    })
    if (!plan.ok) continue
    for (const dateKey of plan.datesToCreate) {
      await createPedItem({
        clientId: setting.clientId,
        date: dateKey,
        kind: 'CONTENT',
        type: 'POST',
        title: setting.client.name,
        description: null,
        priority: 'MEDIUM',
        isExtra: false,
        platforms: [],
      })
    }
  }
  revalidatePath('/ped')
}

/** Restituisce il setting PED per un singolo cliente (contenuti/mese). Usato nella scheda cliente. */
export async function getPedClientSettingByClient(clientId: string) {
  const ownerId = await getOwnerId()
  if (!ownerId) return null
  const setting = await prisma.pedClientSetting.findUnique({
    where: { ownerId_clientId: { ownerId, clientId } },
    select: { contentsPerWeek: true },
  })
  return setting ? { contentsPerWeek: setting.contentsPerWeek } : null
}

/** Conteggio task PED per un cliente: mese corrente (range calendario) e totale. Per scheda cliente. */
export async function getClientPedTaskCounts(
  clientId: string,
  year: number,
  month: number
): Promise<{ monthCount: number; totalCount: number }> {
  const user = await getCurrentUser()
  if (!user) throw new Error('Non autorizzato')

  const startMonth = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0))
  const lastDay = new Date(Date.UTC(year, month, 0))
  const endMonth = new Date(lastDay.getTime() + 23 * 60 * 60 * 1000 + 59 * 60 * 1000 + 59 * 1000 + 999)

  const [monthCount, totalCount] = await Promise.all([
    prisma.pedItem.count({
      where: { clientId, date: { gte: startMonth, lte: endMonth } },
    }),
    prisma.pedItem.count({ where: { clientId } }),
  ])

  return { monthCount, totalCount }
}

/** Metriche PED per un cliente nel periodo (anno/mese): previsti, fatti, mancanti, breakdown per tipologia. Per filtro cliente. */
export async function getPedClientMetrics(
  clientId: string,
  year: number,
  month: number,
  viewAsUserId?: string | null
): Promise<{
  expectedMonthlyCount: number
  doneCount: number
  remainingCount: number
  doneByContentType: Record<string, number>
} | null> {
  const ownerId = await getViewOwnerId(viewAsUserId ?? undefined)
  if (!ownerId) return null

  const monthStart = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0))
  const monthEnd = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999))

  const [setting, items] = await Promise.all([
    prisma.pedClientSetting.findUnique({
      where: { ownerId_clientId: { ownerId, clientId } },
      select: { contentsPerWeek: true },
    }),
    prisma.pedItem.findMany({
      where: {
        OR: [{ ownerId }, { assignedToUserId: ownerId }],
        clientId,
        date: { gte: monthStart, lte: monthEnd },
      },
      select: {
        status: true,
        type: true,
        kind: true,
        ownerId: true,
        assignedToUserId: true,
        label: true,
        ownerCompleted: true,
        assigneeCompleted: true,
      },
    }),
  ])

  const expectedMonthlyCount = setting ? Math.round(setting.contentsPerWeek * 4) : 0
  // Metriche per persona sul PED: completamento personale del soggetto
  const doneCount = items.filter((i) => isPersonallyCompleted(i, ownerId)).length
  const remainingCount = Math.max(0, expectedMonthlyCount - doneCount)
  const doneByContentType: Record<string, number> = {}
  for (const item of items) {
    if (!isPersonallyCompleted(item, ownerId)) continue
    const t = item.type || 'OTHER'
    doneByContentType[t] = (doneByContentType[t] ?? 0) + 1
  }

  return {
    expectedMonthlyCount,
    doneCount,
    remainingCount,
    doneByContentType,
  }
}

/** Cliente "nel PED": esiste almeno un PedClientSetting O almeno un PedItem per questo clientId. */
export async function isClientInPed(clientId: string): Promise<boolean> {
  const user = await getCurrentUser()
  if (!user) return false
  const [hasSetting, hasItem] = await Promise.all([
    prisma.pedClientSetting.count({ where: { clientId } }).then((n) => n > 0),
    prisma.pedItem.count({ where: { clientId } }).then((n) => n > 0),
  ])
  return hasSetting || hasItem
}

/** Se il cliente è nel PED di almeno un utente, associa la categoria Social (solo creazione, non sovrascrive esistente). Non rimuove Social se poi esce dal PED. */
export async function ensureClientSocialIfInPed(clientId: string): Promise<void> {
  const user = await getCurrentUser()
  if (!user) return

  const inPed = await isClientInPed(clientId)
  if (!inPed) return

  const socialCategory = await prisma.category.findFirst({ where: { name: 'Social' } })
  if (!socialCategory) return

  await prisma.clientCategory.upsert({
    where: { clientId_categoryId: { clientId, categoryId: socialCategory.id } },
    create: { clientId, categoryId: socialCategory.id, status: 'ACTIVE' },
    update: {},
  })
  revalidatePath(`/clients/${clientId}`)
}

/** PED per la scheda cliente: tutti i PedItem e tutti i PedClientSetting del cliente (tutti gli owner), visibili a tutti. */
export async function getPedMonthForClient(clientId: string, year: number, month: number) {
  const currentUser = await getCurrentUser()
  if (!currentUser) throw new Error('Non autorizzato')

  const { start: startDate, end: endDate } = getCalendarRangeUTC(year, month)

  const [allItemsRaw, clientSettings] = await Promise.all([
    prisma.pedItem.findMany({
    where: {
      clientId,
      date: { gte: startDate, lte: endDate },
    },
    include: {
      client: { select: { id: true, name: true } },
      work: { select: { id: true, title: true } },
      owner: { select: { id: true, name: true } },
      assignedTo: { select: { id: true, name: true } },
      shootingReel: {
        select: {
          id: true,
          topic: true,
          published: true,
          shooting: { select: { id: true, name: true, date: true, location: true } },
        },
      },
    },
  }),
    prisma.pedClientSetting.findMany({
      where: { clientId },
      include: { owner: { select: { id: true, name: true } } },
    }),
  ])

  const labelOrder = (item: (typeof allItemsRaw)[0]) => PED_LABEL_ORDER[getEffectiveLabel(item)] ?? 1
  const items = [...allItemsRaw].sort((a, b) => {
    const da = new Date(a.date).getTime()
    const db = new Date(b.date).getTime()
    if (da !== db) return da - db
    const orderA = labelOrder(a)
    const orderB = labelOrder(b)
    if (orderA !== orderB) return orderA - orderB
    const soA = a.sortOrder ?? 0
    const soB = b.sortOrder ?? 0
    if (soA !== soB) return soA - soB
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  })

  const dailyStats: Record<string, { total: number; done: number; remainingPct: number; remainingCount: number }> = {}
  const weekMap = new Map<string, { total: number; done: number }>()
  let monthlyTotal = 0
  let monthlyDone = 0

  // Metriche cliente: completamento globale, ogni PedItem una sola volta
  for (const item of items) {
    const dayKey = toDateString(new Date(item.date))
    if (!dailyStats[dayKey]) dailyStats[dayKey] = { total: 0, done: 0, remainingPct: 0, remainingCount: 0 }
    dailyStats[dayKey].total++
    if (isGloballyCompleted(item)) dailyStats[dayKey].done++
    monthlyTotal++
    if (isGloballyCompleted(item)) monthlyDone++

    const weekStart = getISOWeekStart(new Date(item.date))
    const weekKey = toDateString(weekStart)
    if (!weekMap.has(weekKey)) weekMap.set(weekKey, { total: 0, done: 0 })
    const w = weekMap.get(weekKey)!
    w.total++
    if (isGloballyCompleted(item)) w.done++
  }

  for (const key of Object.keys(dailyStats)) {
    const s = dailyStats[key]
    s.remainingCount = s.total - s.done
    s.remainingPct = s.total === 0 ? 0 : Math.round((s.remainingCount / s.total) * 100)
  }

  const weeklyStats = Array.from(weekMap.entries()).map(([weekStart, { total, done }]) => {
    const d = new Date(weekStart + 'T00:00:00.000Z')
    d.setUTCDate(d.getUTCDate() + 6)
    return {
      weekStart,
      weekEnd: toDateString(d),
      total,
      done,
    }
  })

  return {
    pedItems: items,
    pedClientSettings: clientSettings,
    computedStats: {
      dailyStats,
      weeklyStats,
      monthlyStats: { total: monthlyTotal, done: monthlyDone },
    },
  }
}

/** Riempe il mese solo per un cliente usando i giorni pubblicati configurati per owner+cliente. */
export async function fillPedMonthForClient(
  clientId: string,
  year: number,
  month: number
): Promise<FillPedMonthForClientResult> {
  const ownerId = await getOwnerId()
  if (!ownerId) throw new Error('Non autorizzato')

  const setting = await prisma.pedClientSetting.findUnique({
    where: { ownerId_clientId: { ownerId, clientId } },
    include: { client: { select: { id: true, name: true } } },
  })
  if (!setting) {
    throw new Error('Cliente non presente nel PED')
  }

  const startStr = `${year}-${String(month).padStart(2, '0')}-01 00:00:00`
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const endStr = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')} 23:59:59`
  const items = await prisma.pedItem.findMany({
    where: {
      ownerId,
      clientId,
      date: { gte: new Date(startStr), lte: new Date(endStr) },
      isExtra: false,
    },
    select: { date: true },
  })
  const existingDates = items.map((i) => i.date.toISOString().slice(0, 10))

  const plan = planFillMonthDates({
    year,
    month,
    targetCount: setting.contentsPerWeek,
    publishingWeekdays: setting.publishingWeekdays ?? [],
    existingDateKeys: existingDates,
  })

  if (!plan.ok) {
    throw new Error(plan.message)
  }

  let created = 0
  for (const dateKey of plan.datesToCreate) {
    await createPedItem({
      clientId: setting.clientId,
      date: dateKey,
      kind: 'CONTENT',
      type: 'POST',
      title: setting.client.name,
      description: null,
      priority: 'MEDIUM',
      isExtra: false,
      platforms: [],
    })
    created++
  }

  revalidatePath('/ped')
  revalidatePath(`/clients/${clientId}`)
  return {
    created,
    clientName: setting.client.name,
    warning: plan.warning,
  }
}

/** Svuota il mese nel PED generale: elimina tutte le task del mese (dell'utente). */
export async function emptyPedMonth(year: number, month: number) {
  const ownerId = await getOwnerId()
  if (!ownerId) throw new Error('Non autorizzato')

  const startDate = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0))
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const endDate = new Date(Date.UTC(year, month - 1, lastDay, 23, 59, 59, 999))

  await prisma.pedItem.deleteMany({
    where: { ownerId, date: { gte: startDate, lte: endDate } },
  })
  revalidatePath('/ped')
}

/** Svuota il mese solo per un cliente: elimina tutte le task di quel cliente nel mese. */
export async function emptyPedMonthForClient(clientId: string, year: number, month: number) {
  const ownerId = await getOwnerId()
  if (!ownerId) throw new Error('Non autorizzato')

  const startDate = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0))
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const endDate = new Date(Date.UTC(year, month - 1, lastDay, 23, 59, 59, 999))

  await prisma.pedItem.deleteMany({
    where: { ownerId, clientId, date: { gte: startDate, lte: endDate } },
  })
  revalidatePath('/ped')
  revalidatePath(`/clients/${clientId}`)
}

function isPlatformsColumnError(e: unknown): boolean {
  const msg = (e instanceof Error ? e.message : String(e)).toLowerCase()
  return (
    (msg.includes('does not exist') && msg.includes('platform')) ||
    (msg.includes('unknown column') && msg.includes('platform')) ||
    msg.includes('column "platforms"')
  )
}

export async function upsertPedClientSetting(
  clientId: string,
  contentsPerWeek: number,
  options?: {
    platforms?: string[]
    publishingWeekdays?: number[]
  }
) {
  const ownerId = await getOwnerId()
  if (!ownerId) throw new Error('Non autorizzato')

  const platforms = options?.platforms
  const publishingWeekdays = options?.publishingWeekdays
    ? Array.from(new Set(options.publishingWeekdays.filter((d) => d >= 1 && d <= 7))).sort((a, b) => a - b)
    : undefined

  const validated = pedClientSettingSchema.parse({
    clientId,
    contentsPerWeek,
    platforms: platforms?.length ? platforms : undefined,
    publishingWeekdays,
  })

  try {
    await prisma.pedClientSetting.upsert({
      where: {
        ownerId_clientId: { ownerId, clientId: validated.clientId },
      },
      create: {
        ownerId,
        clientId: validated.clientId,
        contentsPerWeek: validated.contentsPerWeek,
        publishingWeekdays: validated.publishingWeekdays ?? [],
        platforms: validated.platforms ?? [],
      },
      update: {
        contentsPerWeek: validated.contentsPerWeek,
        ...(validated.publishingWeekdays !== undefined && {
          publishingWeekdays: validated.publishingWeekdays,
        }),
        ...(validated.platforms !== undefined && { platforms: validated.platforms }),
      },
    })
  } catch (err) {
    if (isPlatformsColumnError(err)) {
      await prisma.$executeRaw`
        INSERT INTO ped_client_settings (id, "ownerId", "clientId", "contentsPerWeek", "createdAt", "updatedAt")
        VALUES (${randomUUID()}, ${ownerId}, ${validated.clientId}, ${validated.contentsPerWeek}, NOW(), NOW())
        ON CONFLICT ("ownerId", "clientId")
        DO UPDATE SET "contentsPerWeek" = ${validated.contentsPerWeek}, "updatedAt" = NOW()`
    } else {
      throw err
    }
  }

  revalidatePath('/ped')
  revalidatePath(`/clients/${clientId}`)
}

export async function removePedClientSetting(clientId: string) {
  const ownerId = await getOwnerId()
  if (!ownerId) throw new Error('Non autorizzato')

  await prisma.pedClientSetting.deleteMany({
    where: { ownerId, clientId },
  })

  revalidatePath('/ped')
}

function parseDate(dateStr: string): Date {
  const d = new Date(dateStr + 'T00:00:00.000Z')
  if (isNaN(d.getTime())) throw new Error('Data non valida')
  return d
}

export async function createPedItem(payload: unknown) {
  const ownerId = await getOwnerId()
  if (!ownerId) throw new Error('Non autorizzato')

  const validated = pedItemCreateSchema.parse(payload)
  const date = parseDate(validated.date)
  const assignedToUserId = validated.assignedToUserId ?? ownerId

  if (validated.workId) {
    const work = await prisma.work.findUnique({ where: { id: validated.workId } })
    if (!work) throw new Error('Lavoro non trovato')
  }

  const isExtra = validated.isExtra ?? false
  const dayStart = new Date(date)
  dayStart.setUTCHours(0, 0, 0, 0)
  const dayEnd = new Date(date)
  dayEnd.setUTCHours(23, 59, 59, 999)
  const allOwnerItemsRaw = await prisma.pedItem.findMany({
    where: { ownerId },
  })
  const allOwnerItems = allOwnerItemsRaw.filter(
    (item) => item.assignedToUserId === ownerId || item.assignedToUserId === null
  )
  const sameDay = allOwnerItems.filter(
    (item) =>
      item.isExtra === isExtra &&
      new Date(item.date).getTime() >= dayStart.getTime() &&
      new Date(item.date).getTime() <= dayEnd.getTime()
  )
  const maxOrder = sameDay.length > 0 ? Math.max(...sameDay.map((i) => i.sortOrder ?? 0)) : -1
  const sortOrder = maxOrder + 1

  await ensureSortOrderColumn()

  const id = randomUUID()
  const dateStr = date.toISOString().slice(0, 19).replace('T', ' ')
  const desc = validated.description?.trim() || null
  const workId = validated.workId ?? null
  const assignedTo = assignedToUserId ?? null

  const label = validated.label ?? DEFAULT_LABEL
  const status = label === DONE_LABEL ? 'DONE' : 'TODO'
  const platforms = validated.platforms ?? []
  const resolvedType = validated.type
  const shootingReelId = await resolveShootingReelForPedItem({
    clientId: validated.clientId,
    type: resolvedType,
    shootingReelId: validated.shootingReelId,
  })

  const completion = initialCompletionOnCreate({
    kind: validated.kind,
    ownerId,
    assignedToUserId: assignedTo,
    label,
    status,
  })

  await prisma.pedItem.create({
    data: {
      id,
      ownerId,
      assignedToUserId: assignedTo,
      clientId: validated.clientId,
      date: new Date(dateStr),
      kind: validated.kind,
      type: resolvedType,
      title: validated.title,
      description: desc,
      priority: validated.priority ?? 'MEDIUM',
      label: completion.label,
      status: completion.status,
      ownerCompleted: completion.ownerCompleted,
      assigneeCompleted: completion.assigneeCompleted,
      ownerCompletedAt: completion.ownerCompletedAt,
      assigneeCompletedAt: completion.assigneeCompletedAt,
      workId,
      isExtra: !!isExtra,
      sortOrder,
      platforms,
      shootingReelId,
    },
  })

  if (shootingReelId && completion.status === 'DONE') {
    await markShootingReelPublishedIfNeeded(shootingReelId)
  }

  revalidatePath('/ped')
  revalidatePath(`/clients/${validated.clientId}`)

  ensureClientSocialIfInPed(validated.clientId).catch(() => {})

  const { ensureClientAssigneeIfNone } = await import('@/app/actions/clients')
  ensureClientAssigneeIfNone(validated.clientId, ownerId).catch(() => {})

  return { id }
}

/** Aggiorna una task PED. Quando si cambia giorno/colonna (date o isExtra), la data salvata è sempre quella del giorno di destinazione (single source of truth). */
export async function updatePedItem(id: string, payload: unknown) {
  const ownerId = await getOwnerId()
  if (!ownerId) throw new Error('Non autorizzato')

  const existing = await prisma.pedItem.findUnique({
    where: { id },
    select: {
      ownerId: true,
      assignedToUserId: true,
      date: true,
      isExtra: true,
      clientId: true,
      type: true,
      kind: true,
      shootingReelId: true,
      status: true,
      label: true,
      ownerCompleted: true,
      assigneeCompleted: true,
      ownerCompletedAt: true,
      assigneeCompletedAt: true,
    },
  })
  const canEdit = existing && (existing.ownerId === ownerId || existing.assignedToUserId === ownerId)
  if (!canEdit || !existing) throw new Error('Non autorizzato')

  const validated = pedItemUpdateSchema.parse(payload)

  // Costruiamo solo i campi da aggiornare con tipo Prisma esplicito (evita "Invalid invocation")
  const data: Prisma.PedItemUncheckedUpdateInput = {}
  if (validated.date !== undefined) {
    const d = parseDate(validated.date)
    // Date-only: mezzanotte UTC per evitare problemi di timezone (date is derived from column)
    data.date = d.toISOString().slice(0, 10) + 'T00:00:00.000Z'
  }
  if (validated.isExtra !== undefined) data.isExtra = validated.isExtra
  if (validated.clientId !== undefined) data.clientId = validated.clientId
  if (validated.kind !== undefined) data.kind = validated.kind
  if (validated.type !== undefined) data.type = validated.type
  if (validated.title !== undefined) data.title = validated.title
  if (validated.description !== undefined) data.description = validated.description
  if (validated.priority !== undefined) data.priority = validated.priority
  if (validated.platforms !== undefined) data.platforms = validated.platforms
  if (validated.workId !== undefined) {
    if (validated.workId) {
      const work = await prisma.work.findUnique({ where: { id: validated.workId } })
      if (!work) throw new Error('Lavoro non trovato')
    }
    data.workId = validated.workId
  }

  // Label/status: per contenuti delegati non permettere di forzare DONE/FATTO globale
  const nextKind = validated.kind ?? existing.kind
  const nextAssigneeForCheck =
    validated.assignedToUserId !== undefined ? validated.assignedToUserId : existing.assignedToUserId
  const willBeDelegated = isDelegatedContent({
    kind: nextKind,
    ownerId: existing.ownerId,
    assignedToUserId: nextAssigneeForCheck,
  })

  if (validated.label !== undefined || validated.status !== undefined) {
    const wantsDone =
      validated.label === DONE_LABEL || validated.status === 'DONE'
    const wantsOpen =
      (validated.label !== undefined && validated.label !== DONE_LABEL) ||
      validated.status === 'TODO'

    if (willBeDelegated && (wantsDone || wantsOpen)) {
      // Solo conferma personale; non aggira le regole duali
      const done = wantsDone && !wantsOpen ? true : wantsOpen ? false : wantsDone
      // Se solo label intermedia (non FATTO/DA_FARE via status), aggiorna label editoriale
      if (
        validated.label !== undefined &&
        validated.label !== DONE_LABEL &&
        validated.status === undefined
      ) {
        data.label = validated.label
        // Non forzare status DONE; ricalcolo dopo assignee change sotto
      } else {
        const patch = applyPersonalCompletionChange(
          {
            kind: nextKind,
            ownerId: existing.ownerId,
            assignedToUserId: nextAssigneeForCheck,
            status: existing.status,
            label: existing.label,
            ownerCompleted: existing.ownerCompleted,
            assigneeCompleted: existing.assigneeCompleted,
            ownerCompletedAt: existing.ownerCompletedAt,
            assigneeCompletedAt: existing.assigneeCompletedAt,
          },
          ownerId,
          done
        )
        data.ownerCompleted = patch.ownerCompleted
        data.assigneeCompleted = patch.assigneeCompleted
        data.ownerCompletedAt = patch.ownerCompletedAt
        data.assigneeCompletedAt = patch.assigneeCompletedAt
        data.status = patch.status
        data.label = patch.label
      }
    } else if (!willBeDelegated) {
      if (validated.label !== undefined) {
        data.label = validated.label
        data.status = validated.label === DONE_LABEL ? 'DONE' : 'TODO'
        data.ownerCompleted = validated.label === DONE_LABEL
        data.assigneeCompleted = false
        data.ownerCompletedAt = validated.label === DONE_LABEL ? new Date() : null
        data.assigneeCompletedAt = null
      } else if (validated.status !== undefined) {
        data.status = validated.status
        data.label = validated.status === 'DONE' ? DONE_LABEL : DEFAULT_LABEL
        data.ownerCompleted = validated.status === 'DONE'
        data.assigneeCompleted = false
        data.ownerCompletedAt = validated.status === 'DONE' ? new Date() : null
        data.assigneeCompletedAt = null
      }
    }
  }

  if (validated.assignedToUserId !== undefined) {
    const assigneePatch = completionAfterAssigneeChange(
      {
        kind: nextKind,
        ownerId: existing.ownerId,
        assignedToUserId: existing.assignedToUserId,
        status: (data.status as string) ?? existing.status,
        label: (data.label as string) ?? existing.label,
        ownerCompleted:
          typeof data.ownerCompleted === 'boolean' ? data.ownerCompleted : existing.ownerCompleted,
        assigneeCompleted:
          typeof data.assigneeCompleted === 'boolean'
            ? data.assigneeCompleted
            : existing.assigneeCompleted,
        ownerCompletedAt: existing.ownerCompletedAt,
        assigneeCompletedAt: existing.assigneeCompletedAt,
      },
      validated.assignedToUserId
    )
    data.assignedToUserId = assigneePatch.assignedToUserId
    data.ownerCompleted = assigneePatch.ownerCompleted
    data.assigneeCompleted = assigneePatch.assigneeCompleted
    data.ownerCompletedAt = assigneePatch.ownerCompletedAt
    data.assigneeCompletedAt = assigneePatch.assigneeCompletedAt
    data.status = assigneePatch.status
    data.label = assigneePatch.label
  }

  const nextClientId = validated.clientId ?? existing.clientId
  const nextType = validated.type ?? existing.type
  if (validated.shootingReelId !== undefined || validated.type !== undefined || validated.clientId !== undefined) {
    if (nextType !== 'REEL') {
      data.shootingReelId = null
    } else if (validated.shootingReelId !== undefined) {
      data.shootingReelId = await resolveShootingReelForPedItem({
        clientId: nextClientId,
        type: nextType,
        shootingReelId: validated.shootingReelId,
        currentPedItemId: id,
      })
    } else if (validated.clientId !== undefined && existing.shootingReelId) {
      // Cliente cambiato: rivalida o azzera il collegamento
      data.shootingReelId = await resolveShootingReelForPedItem({
        clientId: nextClientId,
        type: nextType,
        shootingReelId: existing.shootingReelId,
        currentPedItemId: id,
      }).catch(() => null)
    }
  }

  if (Object.keys(data).length === 0) return

  await prisma.pedItem.update({
    where: { id },
    data,
  })

  const nextStatus = (data.status as string | undefined) ?? existing.status
  const nextLabel = (data.label as string | undefined) ?? existing.label
  const nextReelId =
    data.shootingReelId !== undefined ? (data.shootingReelId as string | null) : existing.shootingReelId

  // ShootingReel solo a completamento globale
  if (nextReelId && nextStatus === 'DONE' && nextLabel === DONE_LABEL) {
    await markShootingReelPublishedIfNeeded(nextReelId)
  } else {
    await syncLinkedShootingReelAfterPedStatusChange({
      pedItemId: id,
      newStatus: nextStatus,
      newLabel: nextLabel,
    })
  }

  revalidatePath('/ped')
  if (nextClientId) revalidatePath(`/clients/${nextClientId}`)
}

/** Imposta l'etichetta di una task (es. da context menu). Per contenuti delegati FATTO = solo propria conferma. */
export async function setPedItemLabel(id: string, label: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const actorId = await getOwnerId()
    if (!actorId) return { ok: false, error: 'Non autorizzato' }

    const validated = pedItemSetLabelSchema.parse({ id, label })

    const existing = await prisma.pedItem.findUnique({
      where: { id },
      select: {
        ownerId: true,
        assignedToUserId: true,
        kind: true,
        status: true,
        label: true,
        ownerCompleted: true,
        assigneeCompleted: true,
        ownerCompletedAt: true,
        assigneeCompletedAt: true,
      },
    })
    const canEdit = existing && (existing.ownerId === actorId || existing.assignedToUserId === actorId)
    if (!canEdit || !existing) return { ok: false, error: 'Non autorizzato' }

    if (isDelegatedContent(existing) && (validated.label === DONE_LABEL || validated.label === DEFAULT_LABEL)) {
      const done = validated.label === DONE_LABEL
      const patch = applyPersonalCompletionChange(existing, actorId, done)
      await prisma.pedItem.update({
        where: { id },
        data: {
          ownerCompleted: patch.ownerCompleted,
          assigneeCompleted: patch.assigneeCompleted,
          ownerCompletedAt: patch.ownerCompletedAt,
          assigneeCompletedAt: patch.assigneeCompletedAt,
          status: patch.status,
          label: patch.label,
        },
      })
      await syncLinkedShootingReelAfterPedStatusChange({
        pedItemId: id,
        newStatus: patch.status,
        newLabel: patch.label,
      })
    } else if (isDelegatedContent(existing)) {
      // Etichetta editoriale intermedia: non forza DONE globale
      await prisma.pedItem.update({
        where: { id },
        data: {
          label: validated.label,
          status: existing.status === 'DONE' && validated.label === DONE_LABEL ? 'DONE' : 'TODO',
        },
      })
    } else {
      const status = validated.label === DONE_LABEL ? 'DONE' : 'TODO'
      await prisma.pedItem.update({
        where: { id },
        data: {
          label: validated.label,
          status,
          ownerCompleted: status === 'DONE',
          assigneeCompleted: false,
          ownerCompletedAt: status === 'DONE' ? new Date() : null,
          assigneeCompletedAt: null,
        },
      })
      await syncLinkedShootingReelAfterPedStatusChange({
        pedItemId: id,
        newStatus: status,
        newLabel: validated.label,
      })
    }

    revalidatePath('/ped')
    return { ok: true }
  } catch (err) {
    console.error('[setPedItemLabel]', id, err)
    return { ok: false, error: err instanceof Error ? err.message : 'Errore nel salvataggio' }
  }
}

async function canEditPedItem(id: string, ownerId: string): Promise<boolean> {
  const item = await prisma.pedItem.findUnique({
    where: { id },
    select: { ownerId: true, assignedToUserId: true },
  })
  return !!(item && (item.ownerId === ownerId || item.assignedToUserId === ownerId))
}

/** Applica etichetta a più task. */
export async function bulkSetPedItemLabel(ids: string[], label: string): Promise<{ applied: number; error?: string }> {
  try {
    const ownerId = await getOwnerId()
    if (!ownerId) return { applied: 0, error: 'Non autorizzato' }
    if (!label || !PED_LABELS.includes(label as (typeof PED_LABELS)[number])) return { applied: 0, error: 'Etichetta non valida' }
    let applied = 0
    for (const id of ids) {
      const res = await setPedItemLabel(id, label)
      if (res.ok) applied++
    }
    revalidatePath('/ped')
    return { applied }
  } catch (err) {
    console.error('[bulkSetPedItemLabel]', err)
    return { applied: 0, error: err instanceof Error ? err.message : 'Errore' }
  }
}

/** Segna come fatto/non fatto più task (solo conferma personale dell'attore autenticato). */
export async function bulkTogglePedItemDone(ids: string[], done: boolean): Promise<{ applied: number; error?: string }> {
  try {
    const actorId = await getOwnerId()
    if (!actorId) return { applied: 0, error: 'Non autorizzato' }
    let applied = 0
    for (const id of ids) {
      const res = await setPedItemDoneForCurrentUser(id, done)
      if (res.ok) applied++
    }
    revalidatePath('/ped')
    return { applied }
  } catch (err) {
    console.error('[bulkTogglePedItemDone]', err)
    return { applied: 0, error: err instanceof Error ? err.message : 'Errore' }
  }
}

/** Elimina più task in una sola transazione. */
export async function bulkDeletePedItems(ids: string[]): Promise<{ applied: number; error?: string }> {
  try {
    const ownerId = await getOwnerId()
    if (!ownerId) return { applied: 0, error: 'Non autorizzato' }
    if (ids.length === 0) return { applied: 0 }
    const deletableIds: string[] = []
    for (const id of ids) {
      if (await canEditPedItem(id, ownerId)) deletableIds.push(id)
    }
    if (deletableIds.length === 0) return { applied: 0, error: 'Nessuna task eliminabile' }
    await prisma.pedItem.deleteMany({ where: { id: { in: deletableIds } } })
    revalidatePath('/ped')
    return { applied: deletableIds.length }
  } catch (err) {
    console.error('[bulkDeletePedItems]', err)
    return { applied: 0, error: err instanceof Error ? err.message : 'Errore' }
  }
}

/** Sposta più task sulla stessa data. */
export async function bulkMovePedItems(ids: string[], targetDate: string, targetIsExtra: boolean): Promise<{ applied: number; error?: string }> {
  try {
    const ownerId = await getOwnerId()
    if (!ownerId) return { applied: 0, error: 'Non autorizzato' }
    const date = parseDate(targetDate)
    const dateStr = date.toISOString().slice(0, 10) + 'T00:00:00.000Z'
    let applied = 0
    for (const id of ids) {
      if (!(await canEditPedItem(id, ownerId))) continue
      await prisma.pedItem.update({
        where: { id },
        data: { date: new Date(dateStr), isExtra: targetIsExtra },
      })
      applied++
    }
    revalidatePath('/ped')
    return { applied }
  } catch (err) {
    console.error('[bulkMovePedItems]', err)
    return { applied: 0, error: err instanceof Error ? err.message : 'Errore' }
  }
}

export async function reorderPedItemsInDay(dateKey: string, isExtra: boolean, orderedItemIds: string[]) {
  const ownerId = await getOwnerId()
  if (!ownerId) throw new Error('Non autorizzato')
  if (orderedItemIds.length === 0) return

  const itemsRaw = await prisma.pedItem.findMany({
    where: { id: { in: orderedItemIds } },
    select: { id: true, date: true, isExtra: true, ownerId: true, assignedToUserId: true },
  })
  const items = itemsRaw.filter(
    (item) => item.ownerId === ownerId || item.assignedToUserId === ownerId
  )
  const dateStr = dateKey.slice(0, 10)
  for (const item of items) {
    if (item.isExtra !== isExtra) throw new Error('Item non appartiene a questo slot')
    if (isExtra) {
      const weekStart = toDateString(getISOWeekStart(new Date(item.date)))
      if (weekStart !== dateStr) throw new Error('Item non appartiene a questa settimana')
    } else {
      const itemDateStr = new Date(item.date).toISOString().slice(0, 10)
      if (itemDateStr !== dateStr) throw new Error('Item non appartiene a questo giorno')
    }
  }
  if (items.length !== orderedItemIds.length) throw new Error('Lista non valida')

  for (let i = 0; i < orderedItemIds.length; i++) {
    await prisma.pedItem.update({
      where: { id: orderedItemIds[i] },
      data: { sortOrder: i },
    })
  }
  revalidatePath('/ped')
}

export async function deletePedItem(id: string) {
  const ownerId = await getOwnerId()
  if (!ownerId) throw new Error('Non autorizzato')

  const existing = await prisma.pedItem.findUnique({
    where: { id },
    select: { ownerId: true, assignedToUserId: true },
  })
  const canDelete = existing && (existing.ownerId === ownerId || existing.assignedToUserId === ownerId)
  if (!canDelete) throw new Error('Non autorizzato')

  // Eliminare la task NON elimina lo ShootingReel: FK onDelete SetNull libera il collegamento.
  // Undo delete (createPedItem senza shootingReelId) NON ricollega automaticamente il Reel,
  // per evitare di ripristinare un link se nel frattempo l'argomento è stato collegato altrove.
  await prisma.pedItem.delete({ where: { id } })
  revalidatePath('/ped')
}

/**
 * Imposta il completamento personale dell'utente autenticato (idempotente).
 * Per contenuti delegati aggiorna solo ownerCompleted o assigneeCompleted dell'attore.
 * Non accetta userId dal client.
 */
export async function setPedItemDoneForCurrentUser(
  id: string,
  done: boolean
): Promise<{
  ok: boolean
  error?: string
  ownerCompleted?: boolean
  assigneeCompleted?: boolean
  status?: string
  label?: string
}> {
  try {
    const actorId = await getOwnerId()
    if (!actorId) return { ok: false, error: 'Non autorizzato' }

    const item = await prisma.pedItem.findUnique({
      where: { id },
      select: {
        ownerId: true,
        assignedToUserId: true,
        kind: true,
        status: true,
        label: true,
        ownerCompleted: true,
        assigneeCompleted: true,
        ownerCompletedAt: true,
        assigneeCompletedAt: true,
      },
    })
    if (!item) return { ok: false, error: 'Non trovato' }
    if (item.ownerId !== actorId && item.assignedToUserId !== actorId) {
      return { ok: false, error: 'Non autorizzato' }
    }

    const patch = applyPersonalCompletionChange(item, actorId, done)
    await prisma.pedItem.update({
      where: { id },
      data: {
        ownerCompleted: patch.ownerCompleted,
        assigneeCompleted: patch.assigneeCompleted,
        ownerCompletedAt: patch.ownerCompletedAt,
        assigneeCompletedAt: patch.assigneeCompletedAt,
        status: patch.status,
        label: patch.label,
      },
    })

    await syncLinkedShootingReelAfterPedStatusChange({
      pedItemId: id,
      newStatus: patch.status,
      newLabel: patch.label,
    })

    revalidatePath('/ped')
    return {
      ok: true,
      ownerCompleted: patch.ownerCompleted,
      assigneeCompleted: patch.assigneeCompleted,
      status: patch.status,
      label: patch.label,
    }
  } catch (err) {
    console.error('[setPedItemDoneForCurrentUser]', id, err)
    return { ok: false, error: err instanceof Error ? err.message : 'Errore nel salvataggio' }
  }
}

export async function togglePedItemDone(id: string): Promise<{
  ok: boolean
  error?: string
  ownerCompleted?: boolean
  assigneeCompleted?: boolean
  status?: string
  label?: string
}> {
  try {
    const actorId = await getOwnerId()
    if (!actorId) return { ok: false, error: 'Non autorizzato' }

    const item = await prisma.pedItem.findUnique({
      where: { id },
      select: {
        ownerId: true,
        assignedToUserId: true,
        kind: true,
        status: true,
        label: true,
        ownerCompleted: true,
        assigneeCompleted: true,
      },
    })
    if (!item) return { ok: false, error: 'Non trovato' }
    const currentlyDone = isPersonallyCompleted(item, actorId)
    return setPedItemDoneForCurrentUser(id, !currentlyDone)
  } catch (err) {
    console.error('[togglePedItemDone]', id, err)
    return { ok: false, error: err instanceof Error ? err.message : 'Errore nel salvataggio' }
  }
}

export async function duplicatePedItem(id: string, targetDate: string, targetIsExtra?: boolean) {
  const ownerId = await getOwnerId()
  if (!ownerId) throw new Error('Non autorizzato')

  const source = await prisma.pedItem.findUnique({
    where: { id },
  })
  const canDuplicate = source && (source.ownerId === ownerId || source.assignedToUserId === ownerId)
  if (!canDuplicate) throw new Error('Non autorizzato')

  const date = parseDate(targetDate)
  const isExtra = targetIsExtra !== undefined ? targetIsExtra : source.isExtra
  const dayStart = new Date(date)
  dayStart.setUTCHours(0, 0, 0, 0)
  const dayEnd = new Date(date)
  dayEnd.setUTCHours(23, 59, 59, 999)
  const allOwnerItemsRaw = await prisma.pedItem.findMany({
    where: { ownerId },
  })
  const allOwnerItems = allOwnerItemsRaw.filter(
    (item) => item.assignedToUserId === ownerId || item.assignedToUserId === null
  )
  const sameDay = allOwnerItems.filter(
    (item) =>
      item.isExtra === isExtra &&
      new Date(item.date).getTime() >= dayStart.getTime() &&
      new Date(item.date).getTime() <= dayEnd.getTime()
  )
  const maxOrder = sameDay.length > 0 ? Math.max(...sameDay.map((i) => i.sortOrder ?? 0)) : -1
  const sortOrder = maxOrder + 1

  await ensureSortOrderColumn()

  const newId = randomUUID()
  const dateStr = date.toISOString().slice(0, 19).replace('T', ' ')
  const desc = source.description ?? null
  const workId = source.workId ?? null
  const assignedTo = ownerId

  const sourceLabel = getEffectiveLabel(source)
  const dupLabel = sourceLabel === DONE_LABEL ? DEFAULT_LABEL : sourceLabel
  const completion = initialCompletionOnCreate({
    kind: source.kind,
    ownerId,
    assignedToUserId: assignedTo,
    label: dupLabel,
    status: 'TODO',
  })
  // Non copiare shootingReelId: un Reel non può essere collegato a due task.
  // Nessun check completato copiato.
  await prisma.pedItem.create({
    data: {
      id: newId,
      ownerId,
      assignedToUserId: assignedTo,
      clientId: source.clientId,
      date: new Date(dateStr),
      kind: source.kind,
      type: source.type,
      title: source.title + ' (copia)',
      description: desc,
      priority: source.priority,
      label: completion.label,
      status: completion.status,
      ownerCompleted: false,
      assigneeCompleted: false,
      ownerCompletedAt: null,
      assigneeCompletedAt: null,
      workId,
      isExtra: !!isExtra,
      sortOrder,
      platforms: source.platforms ?? [],
      shootingReelId: null,
    },
  })

  revalidatePath('/ped')
}
