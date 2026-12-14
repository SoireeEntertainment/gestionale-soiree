'use client'

import { useState, useMemo, useRef, useEffect, useCallback, startTransition, useDeferredValue } from 'react'
import dynamic from 'next/dynamic'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { PedMonthNav } from './ped-month-nav'
import { PedClientSettings } from './ped-client-settings'
import { PedStats } from './ped-stats'
import { PedMobileAgenda } from './ped-mobile-agenda'
import { setPedItemDoneForCurrentUser, updatePedItem, duplicatePedItem, deletePedItem, reorderPedItemsInDay, setPedItemLabel, fillPedMonth, emptyPedMonth, createPedItem, bulkMovePedItems, bulkSetPedItemLabel, bulkTogglePedItemDone, bulkDeletePedItems, getPedClientMetrics } from '@/app/actions/ped'
import { updateWorkStatus, updateWorkFromPed } from '@/app/actions/works'
import { Button } from '@/components/ui/button'
import { PED_ITEM_TYPE_LABELS, getISOWeekStartKey } from '@/lib/ped-utils'
import { getEffectiveLabel, DEFAULT_LABEL, DONE_LABEL, type PedLabel } from '@/lib/pedLabels'
import {
  applyPersonalCompletionChange,
  isDelegatedContent,
  isPersonallyCompleted,
} from '@/lib/ped-dual-completion'
import { computePedStatsFromItems } from '@/lib/ped-stats'
import { WORK_STATUS_META, normalizeWorkStatus, getWorkStatusMeta } from '@/lib/work-status'
import { showToast } from '@/lib/toast'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'

const PedCalendar = dynamic(
  () => import('./ped-calendar').then((m) => ({ default: m.PedCalendar })),
  { ssr: false, loading: () => <div className="text-white/50 p-4">Caricamento calendario…</div> }
)
const PedItemModal = dynamic(
  () => import('./ped-item-modal').then((m) => ({ default: m.PedItemModal })),
  { ssr: false }
)

type UndoEntry =
  | { type: 'move'; itemId: string; date: string; isExtra: boolean }
  | { type: 'reorder'; dateKey: string; isExtra: boolean; orderedItemIds: string[] }
  | { type: 'toggleDone'; itemId: string; previousPersonalDone: boolean }
  | { type: 'delete'; item: { clientId: string; date: string; kind: string; type: string; title: string; description?: string | null; priority?: string; label?: string | null; status: string; workId?: string | null; isExtra?: boolean; assignedToUserId?: string | null } }

type Client = { id: string; name: string }
type Work = { id: string; title: string }
type PedClientSetting = {
  id: string
  clientId: string
  contentsPerWeek: number
  publishingWeekdays?: number[]
  platforms?: string[]
  client: { id: string; name: string }
}
type PedItem = {
  id: string
  date: string
  clientId: string
  kind: string
  type: string
  title: string
  description?: string | null
  priority?: string
  label?: string | null
  status: string
  ownerCompleted?: boolean
  assigneeCompleted?: boolean
  workId?: string | null
  isExtra?: boolean
  assignedToUserId?: string | null
  assignedTo?: { id: string; name: string } | null
  ownerId?: string
  owner?: { id: string; name: string } | null
  client: { id: string; name: string }
  work?: { id: string; title: string } | null
  shootingReelId?: string | null
  shootingReel?: {
    id: string
    topic: string
    published: boolean
    shooting: {
      id: string
      name: string
      date: string | Date
      location: string | null
    }
  } | null
}
type ComputedStats = {
  dailyStats: Record<string, { total: number; done: number; remainingPct: number; remainingCount?: number }>
  weeklyStats: { weekStart: string; weekEnd: string; total: number; done: number }[]
  monthlyStats: { total: number; done: number }
}
type InitialData = {
  pedClientSettings: PedClientSetting[]
  pedItems: PedItem[]
  assignedWorkDeadlines: WorkDeadlineItem[]
  computedStats: ComputedStats
}

type User = { id: string; name: string }
type WorkDeadlineItem = {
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

function pedPageUrl(year: number, month: number, userId?: string | null, weekStart?: string): string {
  const params = new URLSearchParams()
  if (weekStart) params.set('week', weekStart)
  else {
    params.set('year', String(year))
    params.set('month', String(month))
  }
  if (userId) params.set('userId', userId)
  return `/ped?${params.toString()}`
}

export function PedView({
  initialData,
  clients,
  works,
  users,
  currentUserId,
  currentUserName,
  viewAsUserId,
  viewAsUserName,
  isViewingOtherUser,
  year,
  month,
  weekStart,
}: {
  initialData: InitialData
  clients: Client[]
  works: Work[]
  users: User[]
  currentUserId: string
  currentUserName: string
  viewAsUserId: string
  viewAsUserName: string
  isViewingOtherUser: boolean
  year: number
  month: number
  weekStart: string
}) {
  const router = useRouter()
  const pedRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const schedulePedDataRefresh = useCallback(() => {
    if (pedRefreshTimerRef.current) clearTimeout(pedRefreshTimerRef.current)
    pedRefreshTimerRef.current = setTimeout(() => {
      pedRefreshTimerRef.current = null
      router.refresh()
    }, 160)
  }, [router])
  useEffect(() => {
    return () => {
      if (pedRefreshTimerRef.current) clearTimeout(pedRefreshTimerRef.current)
    }
  }, [])
  const searchParams = useSearchParams()
  useEffect(() => {
    if (!searchParams.get('week') && weekStart) {
      router.replace(pedPageUrl(year, month, isViewingOtherUser ? viewAsUserId : undefined, weekStart), { scroll: false })
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- sync URL once on mount when missing week
  const [modalOpen, setModalOpen] = useState(false)
  const [modalDateKey, setModalDateKey] = useState<string | null>(null)
  const [modalEditItem, setModalEditItem] = useState<PedItem | null>(null)
  const [modalIsExtra, setModalIsExtra] = useState(false)
  const [filterClientId, setFilterClientId] = useState('')
  const [filterType, setFilterType] = useState('')
  const [clientSearchQuery, setClientSearchQuery] = useState('')
  const [clientDropdownOpen, setClientDropdownOpen] = useState(false)
  const clientDropdownRef = useRef<HTMLDivElement>(null)
  const [clientMetrics, setClientMetrics] = useState<{
    expectedMonthlyCount: number
    doneCount: number
    remainingCount: number
    doneByContentType: Record<string, number>
  } | null>(null)
  const [clientMetricsLoading, setClientMetricsLoading] = useState(false)
  const [selectedDateKey, setSelectedDateKey] = useState<string | null>(null)
  const [selectedWork, setSelectedWork] = useState<WorkDeadlineItem | null>(null)
  const [workEditDraft, setWorkEditDraft] = useState<{
    title: string
    description: string
    status: string
    priority: '' | 'LOW' | 'MEDIUM' | 'HIGH'
    deadline: string
    assignedToUserId: string
  } | null>(null)
  const [workSaving, setWorkSaving] = useState(false)
  const [workContextMenu, setWorkContextMenu] = useState<{ x: number; y: number; work: WorkDeadlineItem } | null>(null)
  const [undoEntry, setUndoEntry] = useState<UndoEntry | null>(null)
  const [userDropdownOpen, setUserDropdownOpen] = useState(false)
  const userDropdownRef = useRef<HTMLDivElement>(null)

  // Items con date come stringa (YYYY-MM-DD). Sync da server; usato per optimistic update su spostamento.
  const normalizedInitialItems = useMemo(
    () =>
      initialData.pedItems.map((item) => ({
        ...item,
        date: typeof item.date === 'string' ? item.date : (item.date as unknown as Date).toISOString?.()?.slice(0, 10) ?? '',
      })),
    [initialData.pedItems]
  )
  const [items, setItems] = useState(normalizedInitialItems)
  useEffect(() => {
    setItems(normalizedInitialItems)
  }, [normalizedInitialItems])

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (userDropdownRef.current && !userDropdownRef.current.contains(e.target as Node)) {
        setUserDropdownOpen(false)
      }
      if (clientDropdownRef.current && !clientDropdownRef.current.contains(e.target as Node)) {
        setClientDropdownOpen(false)
      }
    }
    if (userDropdownOpen || clientDropdownOpen) {
      document.addEventListener('click', handleClickOutside)
      return () => document.removeEventListener('click', handleClickOutside)
    }
  }, [userDropdownOpen, clientDropdownOpen])

  useEffect(() => {
    if (!filterClientId) {
      setClientMetrics(null)
      return
    }
    let cancelled = false
    setClientMetricsLoading(true)
    getPedClientMetrics(filterClientId, year, month, viewAsUserId)
      .then((data) => {
        if (!cancelled && data) setClientMetrics(data)
        else if (!cancelled) setClientMetrics(null)
      })
      .catch(() => {
        if (!cancelled) setClientMetrics(null)
      })
      .finally(() => {
        if (!cancelled) setClientMetricsLoading(false)
      })
    return () => { cancelled = true }
  }, [filterClientId, year, month, viewAsUserId])

  // Lista usata per il rendering: date is derived from column (single source of truth dal DB, qui con optimistic update)
  const itemsWithDateString = items
  const itemsRef = useRef(items)
  itemsRef.current = items

  // Stats (and calendar remaining counts) compute only on deferred items — off the urgent paint path.
  // Task chips still update immediately via optimistic `items`.
  const deferredItems = useDeferredValue(itemsWithDateString)
  const deferredStats = useMemo(
    () =>
      computePedStatsFromItems(deferredItems, {
        mode: 'personal',
        subjectUserId: isViewingOtherUser ? viewAsUserId ?? currentUserId : currentUserId,
      }),
    [deferredItems, currentUserId, isViewingOtherUser, viewAsUserId]
  )
  const workDeadlines = initialData.assignedWorkDeadlines ?? []

  const handleOpenAdd = useCallback((dateKey: string) => {
    startTransition(() => {
      setSelectedDateKey(dateKey)
      setModalDateKey(dateKey)
      setModalEditItem(null)
      setModalIsExtra(false)
      setModalOpen(true)
    })
  }, [])

  const handleOpenAddExtra = useCallback((weekStartDateKey: string) => {
    startTransition(() => {
      setModalDateKey(weekStartDateKey)
      setModalEditItem(null)
      setModalIsExtra(true)
      setModalOpen(true)
    })
  }, [])

  const handleOpenEdit = useCallback((item: PedItem) => {
    const dateStr = typeof item.date === 'string' ? item.date.slice(0, 10) : (item.date as unknown as Date).toISOString?.()?.slice(0, 10) ?? ''
    startTransition(() => {
      setSelectedDateKey(dateStr)
      setModalDateKey(dateStr)
      setModalEditItem({ ...item, date: dateStr })
      setModalIsExtra(Boolean(item.isExtra))
      setModalOpen(true)
    })
  }, [])

  const handleToggleDone = useCallback(async (id: string) => {
    const item = itemsRef.current.find((i) => i.id === id)
    if (!item) return
    const ownerId = item.ownerId ?? item.owner?.id ?? currentUserId
    const currentlyDone = isPersonallyCompleted(
      {
        kind: item.kind,
        ownerId,
        assignedToUserId: item.assignedToUserId,
        status: item.status,
        label: item.label,
        ownerCompleted: item.ownerCompleted,
        assigneeCompleted: item.assigneeCompleted,
      },
      currentUserId
    )
    const nextDone = !currentlyDone
    const patch = applyPersonalCompletionChange(
      {
        kind: item.kind,
        ownerId,
        assignedToUserId: item.assignedToUserId,
        status: item.status,
        label: item.label,
        ownerCompleted: item.ownerCompleted ?? false,
        assigneeCompleted: item.assigneeCompleted ?? false,
      },
      currentUserId,
      nextDone
    )
    const previousItems = itemsRef.current
    setItems((prev) =>
      prev.map((i) =>
        i.id === id
          ? {
              ...i,
              status: patch.status,
              label: patch.label,
              ownerCompleted: patch.ownerCompleted,
              assigneeCompleted: patch.assigneeCompleted,
            }
          : i
      )
    )
    startTransition(() => {
      setUndoEntry({ type: 'toggleDone', itemId: id, previousPersonalDone: currentlyDone })
    })

    const result = await setPedItemDoneForCurrentUser(id, nextDone)
    if (!result.ok) {
      setItems(previousItems)
      setUndoEntry(null)
      showToast(result.error ?? 'Errore', 'error')
    }
  }, [currentUserId])

  const handleMoveItem = useCallback(async (itemId: string, targetDate: string, targetIsExtra: boolean) => {
    const item = itemsRef.current.find((i) => i.id === itemId)
    const dateStr = item?.date?.slice(0, 10)
    if (!item) return
    if (dateStr === targetDate && Boolean(item.isExtra) === targetIsExtra) return
    if (typeof updatePedItem !== 'function') {
      alert('Errore: azione non disponibile. Ricarica la pagina.')
      return
    }
    if (dateStr != null) setUndoEntry({ type: 'move', itemId, date: dateStr, isExtra: Boolean(item.isExtra) })
    const previousItems = itemsRef.current
    setItems((prev) =>
      prev.map((i) => (i.id === itemId ? { ...i, date: targetDate, isExtra: targetIsExtra } : i))
    )
    try {
      await updatePedItem(itemId, { date: targetDate, isExtra: targetIsExtra })
    } catch (e) {
      setItems(previousItems)
      setUndoEntry(null)
      showToast(e instanceof Error ? e.message : 'Errore durante lo spostamento', 'error')
    }
  }, [])

  const handleDuplicateItem = useCallback(async (itemId: string, targetDate: string, targetIsExtra: boolean) => {
    try {
      await duplicatePedItem(itemId, targetDate, targetIsExtra)
      schedulePedDataRefresh()
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Errore')
    }
  }, [schedulePedDataRefresh])

  const handleDeleteItem = useCallback(async (itemId: string) => {
    const item = itemsRef.current.find((i) => i.id === itemId)
    const previousItems = itemsRef.current
    // Urgent paint: remove chip immediately. Undo metadata is non-urgent.
    setItems((prev) => prev.filter((i) => i.id !== itemId))
    if (item) {
      const dateStr = typeof item.date === 'string' ? item.date.slice(0, 10) : ''
      startTransition(() => {
        setUndoEntry({
          type: 'delete',
          item: {
            clientId: item.clientId,
            date: dateStr,
            kind: item.kind,
            type: item.type,
            title: item.title,
            description: item.description ?? null,
            priority: item.priority ?? 'MEDIUM',
            label: getEffectiveLabel(item),
            status: item.status,
            workId: item.workId ?? null,
            isExtra: item.isExtra,
            assignedToUserId: item.assignedToUserId ?? null,
          },
        })
      })
    }
    try {
      await deletePedItem(itemId)
    } catch (e) {
      setItems(previousItems)
      setUndoEntry(null)
      showToast(e instanceof Error ? e.message : 'Errore', 'error')
    }
  }, [])

  const getCurrentOrderForDay = useCallback((dateKey: string, isExtra: boolean): string[] => {
    const list = itemsRef.current
    if (isExtra) {
      return list.filter((i) => getISOWeekStartKey(i.date.slice(0, 10)) === dateKey && i.isExtra).map((i) => i.id)
    }
    return list.filter((i) => i.date.slice(0, 10) === dateKey && !i.isExtra).map((i) => i.id)
  }, [])

  const handleReorderInDay = useCallback(async (dateKey: string, isExtra: boolean, orderedItemIds: string[]) => {
    const previousOrder = getCurrentOrderForDay(dateKey, isExtra)
    setUndoEntry({ type: 'reorder', dateKey, isExtra, orderedItemIds: previousOrder })
    const previousItems = itemsRef.current
    setItems((prev) => {
      const isInDay = (i: PedItem) => {
        const key = isExtra ? getISOWeekStartKey(i.date.slice(0, 10)) : i.date.slice(0, 10)
        return key === dateKey && Boolean(i.isExtra) === isExtra
      }
      const dayItemsMap = new Map(prev.filter(isInDay).map((i) => [i.id, i]))
      const reorderedDay = orderedItemIds
        .map((id) => dayItemsMap.get(id))
        .filter((i): i is PedItem => Boolean(i))
      const result: PedItem[] = []
      let dayInserted = false
      for (const item of prev) {
        if (isInDay(item)) {
          if (!dayInserted) {
            result.push(...reorderedDay)
            dayInserted = true
          }
        } else {
          result.push(item)
        }
      }
      if (!dayInserted) result.push(...reorderedDay)
      return result
    })
    try {
      await reorderPedItemsInDay(dateKey, isExtra, orderedItemIds)
    } catch (e) {
      setItems(previousItems)
      setUndoEntry(null)
      showToast(e instanceof Error ? e.message : 'Errore', 'error')
    }
  }, [getCurrentOrderForDay])

  const handleCloseModal = useCallback(() => {
    setModalOpen(false)
    setModalDateKey(null)
    setModalEditItem(null)
    setModalIsExtra(false)
  }, [])

  const handleSetLabel = useCallback(async (id: string, label: string) => {
    const previousItems = itemsRef.current
    const pedLabel = label as PedLabel
    const newStatus = pedLabel === DONE_LABEL ? 'DONE' : 'TODO'
    setItems((prev) =>
      prev.map((i) => (i.id === id ? { ...i, label: pedLabel, status: newStatus } : i))
    )
    const result = await setPedItemLabel(id, label)
    if (!result.ok) {
      setItems(previousItems)
      showToast(result.error ?? 'Errore', 'error')
    }
  }, [])

  const handleUpdateTitle = useCallback(async (id: string, title: string) => {
    const trimmed = title.trim()
    const previousItems = itemsRef.current
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, title: trimmed } : i)))
    try {
      await updatePedItem(id, { title: trimmed })
    } catch (e) {
      setItems(previousItems)
      showToast(e instanceof Error ? e.message : 'Errore', 'error')
    }
  }, [])

  const handleMoveItems = useCallback(async (itemIds: string[], targetDate: string, targetIsExtra: boolean) => {
    const previousItems = itemsRef.current
    const idSet = new Set(itemIds)
    setItems((prev) =>
      prev.map((i) => (idSet.has(i.id) ? { ...i, date: targetDate, isExtra: targetIsExtra } : i))
    )
    try {
      const { applied, error } = await bulkMovePedItems(itemIds, targetDate, targetIsExtra)
      if (error) {
        setItems(previousItems)
        showToast(error, 'error')
        return
      }
      void applied
    } catch (e) {
      setItems(previousItems)
      showToast(e instanceof Error ? e.message : 'Errore durante lo spostamento', 'error')
    }
  }, [])

  const handleBulkSetLabel = useCallback(async (ids: string[], label: string) => {
    const previousItems = itemsRef.current
    const pedLabel = label as PedLabel
    const newStatus = pedLabel === DONE_LABEL ? 'DONE' : 'TODO'
    const idSet = new Set(ids)
    setItems((prev) =>
      prev.map((i) => (idSet.has(i.id) ? { ...i, label: pedLabel, status: newStatus } : i))
    )
    try {
      const { applied, error } = await bulkSetPedItemLabel(ids, label)
      if (error) {
        setItems(previousItems)
        showToast(error, 'error')
      } else if (applied === 0) {
        setItems(previousItems)
      }
    } catch (e) {
      setItems(previousItems)
      showToast(e instanceof Error ? e.message : 'Errore', 'error')
    }
  }, [])

  const handleBulkToggleDone = useCallback(async (ids: string[], done: boolean) => {
    const previousItems = itemsRef.current
    const newStatus = done ? 'DONE' : 'TODO'
    const newLabel = done ? DONE_LABEL : DEFAULT_LABEL
    const idSet = new Set(ids)
    setItems((prev) =>
      prev.map((i) => (idSet.has(i.id) ? { ...i, status: newStatus, label: newLabel } : i))
    )
    try {
      const { applied, error } = await bulkTogglePedItemDone(ids, done)
      if (error) {
        setItems(previousItems)
        showToast(error, 'error')
      } else if (applied === 0) {
        setItems(previousItems)
      }
    } catch (e) {
      setItems(previousItems)
      showToast(e instanceof Error ? e.message : 'Errore', 'error')
    }
  }, [])

  const handleBulkDelete = useCallback(async (ids: string[]) => {
    const previousItems = itemsRef.current
    const idSet = new Set(ids)
    setItems((prev) => prev.filter((i) => !idSet.has(i.id)))
    try {
      const { applied, error } = await bulkDeletePedItems(ids)
      if (error) {
        setItems(previousItems)
        showToast(error, 'error')
      } else if (applied === 0) {
        setItems(previousItems)
      }
    } catch (e) {
      setItems(previousItems)
      showToast(e instanceof Error ? e.message : 'Errore', 'error')
    }
  }, [])

  const handleOpenWork = useCallback((work: WorkDeadlineItem) => {
    setSelectedWork(work)
  }, [])

  const handleWorkContextMenu = useCallback((x: number, y: number, work: WorkDeadlineItem) => {
    setWorkContextMenu({ x, y, work })
  }, [])

  const [filling, setFilling] = useState(false)
  const [emptying, setEmptying] = useState(false)
  const handleFillMonth = async () => {
    setFilling(true)
    try {
      await fillPedMonth(year, month)
      schedulePedDataRefresh()
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Errore')
    } finally {
      setFilling(false)
    }
  }
  const handleEmptyMonth = async () => {
    if (!confirm('Svuotare tutte le task del mese? Questa azione non si può annullare.')) return
    setEmptying(true)
    try {
      await emptyPedMonth(year, month)
      schedulePedDataRefresh()
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Errore')
    } finally {
      setEmptying(false)
    }
  }

  const [undoing, setUndoing] = useState(false)
  const handleUndo = async () => {
    if (!undoEntry) return
    setUndoing(true)
    try {
      switch (undoEntry.type) {
        case 'move':
          await updatePedItem(undoEntry.itemId, { date: undoEntry.date, isExtra: undoEntry.isExtra })
          break
        case 'reorder':
          await reorderPedItemsInDay(undoEntry.dateKey, undoEntry.isExtra, undoEntry.orderedItemIds)
          break
        case 'toggleDone':
          // Ripristina il valore personale precedente (set esplicito, non toggle)
          await setPedItemDoneForCurrentUser(undoEntry.itemId, undoEntry.previousPersonalDone)
          break
        case 'delete':
          await createPedItem(undoEntry.item)
          break
      }
      setUndoEntry(null)
      schedulePedDataRefresh()
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Errore')
    } finally {
      setUndoing(false)
    }
  }

  const handleSelectUser = (userId: string) => {
    setUserDropdownOpen(false)
    const url = pedPageUrl(year, month, userId === currentUserId ? undefined : userId, weekStart)
    router.push(url)
  }

  useEffect(() => {
    if (!workContextMenu) return
    const close = () => setWorkContextMenu(null)
    document.addEventListener('click', close)
    document.addEventListener('contextmenu', close)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('contextmenu', close)
    }
  }, [workContextMenu])

  const handleWorkStatusChange = useCallback(async (workId: string, nextStatus: string) => {
    const normalized = normalizeWorkStatus(nextStatus)
    if (!normalized) return
    try {
      await updateWorkStatus(workId, normalized)
      showToast('Stato lavoro aggiornato', 'success')
      schedulePedDataRefresh()
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Errore aggiornamento stato lavoro', 'error')
    }
  }, [schedulePedDataRefresh])

  useEffect(() => {
    if (!selectedWork) {
      setWorkEditDraft(null)
      return
    }
    setWorkEditDraft({
      title: selectedWork.title,
      description: selectedWork.description ?? '',
      status: normalizeWorkStatus(selectedWork.status) ?? 'TODO',
      priority: (selectedWork.priority as 'LOW' | 'MEDIUM' | 'HIGH' | null) ?? '',
      deadline: selectedWork.deadline ? selectedWork.deadline.slice(0, 10) : '',
      assignedToUserId: selectedWork.assignedToUserId ?? '',
    })
  }, [selectedWork])

  const handleSaveWorkFromPed = useCallback(async () => {
    if (!selectedWork || !workEditDraft) return
    if (!workEditDraft.title.trim()) {
      showToast('Titolo obbligatorio', 'error')
      return
    }
    setWorkSaving(true)
    try {
      await updateWorkFromPed(selectedWork.id, {
        title: workEditDraft.title.trim(),
        description: workEditDraft.description.trim() || null,
        status: normalizeWorkStatus(workEditDraft.status) ?? 'TODO',
        priority: workEditDraft.priority || null,
        deadline: workEditDraft.deadline || null,
        assignedToUserId: workEditDraft.assignedToUserId || null,
      })
      showToast('Lavoro aggiornato', 'success')
      setSelectedWork(null)
      schedulePedDataRefresh()
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Errore aggiornamento lavoro', 'error')
    } finally {
      setWorkSaving(false)
    }
  }, [selectedWork, workEditDraft, schedulePedDataRefresh])

  return (
    <div className="space-y-6">
      <PedMobileAgenda
        weekStart={weekStart}
        viewAsUserId={isViewingOtherUser ? viewAsUserId : null}
        viewAsUserName={viewAsUserName}
        currentUserId={currentUserId}
        items={itemsWithDateString}
        readOnly={isViewingOtherUser}
        filterClientId={filterClientId}
        filterType={filterType}
        clients={clients}
        onFilterClientChange={setFilterClientId}
        onFilterTypeChange={setFilterType}
        onOpenAdd={handleOpenAdd}
        onOpenAddExtra={handleOpenAddExtra}
        onOpenEdit={handleOpenEdit}
        onToggleDone={handleToggleDone}
        onSetLabel={handleSetLabel}
        onMoveItem={handleMoveItem}
        onDuplicateItem={handleDuplicateItem}
        onDeleteItem={handleDeleteItem}
      />

      <div className="hidden md:block space-y-6">
      <PedMonthNav
          year={year}
          month={month}
          weekStart={weekStart}
          userName={viewAsUserName}
          viewAsUserId={isViewingOtherUser ? viewAsUserId : null}
        >
        <div className="flex items-center gap-2 flex-wrap justify-center">
          <div className="relative" ref={userDropdownRef}>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setUserDropdownOpen((o) => !o)}
              className="border border-accent/40 text-white hover:bg-white/10"
            >
              Guarda PED di…
            </Button>
            {userDropdownOpen && (
              <div className="absolute left-0 top-full mt-1 z-50 min-w-[200px] rounded-lg border border-accent/30 bg-dark shadow-xl py-1">
                {users.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => handleSelectUser(u.id)}
                    className={`w-full text-left px-3 py-2 text-sm hover:bg-white/10 transition-colors flex items-center justify-between ${
                      u.id === viewAsUserId ? 'bg-accent/20 text-accent' : 'text-white'
                    }`}
                  >
                    <span>{u.name}</span>
                    {u.id === currentUserId && (
                      <span className="text-xs text-white/70">(tu)</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
          {!isViewingOtherUser && (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleFillMonth}
                disabled={filling}
              >
                {filling ? 'In corso…' : 'Riempi mese'}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleEmptyMonth}
                disabled={emptying}
              >
                {emptying ? 'In corso…' : 'Svuota mese'}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleUndo}
                disabled={!undoEntry || undoing}
              >
                {undoing ? 'Annullamento…' : 'Annulla ultima azione'}
              </Button>
            </>
          )}
        </div>
      </PedMonthNav>

      <div className="space-y-4 w-full">
        {/* Filtri e calendario a larghezza piena */}
        <div className="flex flex-wrap gap-4 items-center" ref={clientDropdownRef}>
          <label className="text-white/70 text-sm flex flex-col gap-1">
            <span>Filtra cliente</span>
            <div className="relative">
              <input
                type="text"
                value={clientSearchQuery !== '' ? clientSearchQuery : (filterClientId ? (clients.find((c) => c.id === filterClientId)?.name ?? '') : '')}
                onChange={(e) => {
                  const v = e.target.value
                  setClientSearchQuery(v)
                  if (!v) setFilterClientId('')
                  setClientDropdownOpen(true)
                }}
                onFocus={() => { setClientDropdownOpen(true); if (filterClientId && !clientSearchQuery) setClientSearchQuery(clients.find((c) => c.id === filterClientId)?.name ?? ''); }}
                placeholder="Cerca o seleziona cliente..."
                className="w-56 px-2 py-1.5 bg-dark border border-accent/20 rounded text-white placeholder:text-white/40"
              />
              {filterClientId && (
                <button
                  type="button"
                  onClick={() => { setFilterClientId(''); setClientSearchQuery(''); setClientMetrics(null); }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-white/60 hover:text-white"
                  aria-label="Rimuovi filtro"
                >
                  ×
                </button>
              )}
              {clientDropdownOpen && (
                <ul className="absolute left-0 top-full mt-1 w-56 max-h-60 overflow-auto bg-dark border border-accent/20 rounded shadow-lg z-20 py-1">
                  <li>
                    <button
                      type="button"
                      className="w-full text-left px-3 py-2 text-sm text-white/80 hover:bg-white/10"
                      onClick={() => { setFilterClientId(''); setClientSearchQuery(''); setClientDropdownOpen(false); }}
                    >
                      Tutti
                    </button>
                  </li>
                  {clients
                    .filter((c) => !clientSearchQuery.trim() || c.name.toLowerCase().includes(clientSearchQuery.trim().toLowerCase()))
                    .map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          className={`w-full text-left px-3 py-2 text-sm hover:bg-white/10 ${c.id === filterClientId ? 'text-accent font-medium' : 'text-white'}`}
                          onClick={() => {
                            setFilterClientId(c.id)
                            setClientSearchQuery('')
                            setClientDropdownOpen(false)
                          }}
                        >
                          {c.name}
                        </button>
                      </li>
                    ))}
                </ul>
              )}
            </div>
          </label>
          <label className="text-white/70 text-sm">
            Filtra tipologia:
            <select
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="ml-2 px-2 py-1 bg-dark border border-accent/20 rounded text-white"
            >
              <option value="">Tutte</option>
              {Object.entries(PED_ITEM_TYPE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
        </div>

        {filterClientId && (
          <div className="flex flex-wrap gap-6 items-start p-4 rounded-xl bg-dark border border-accent/20">
            {clientMetricsLoading ? (
              <span className="text-white/60 text-sm">Caricamento metriche…</span>
            ) : clientMetrics ? (
              <>
                <div className="flex flex-wrap gap-4 items-center">
                  <div className="px-3 py-2 rounded-lg bg-white/5">
                    <span className="text-white/60 text-xs block">Previsti (mese)</span>
                    <span className="text-white font-semibold">{clientMetrics.expectedMonthlyCount}</span>
                  </div>
                  <div className="px-3 py-2 rounded-lg bg-white/5">
                    <span className="text-white/60 text-xs block">Fatti</span>
                    <span className="text-white font-semibold">{clientMetrics.doneCount}</span>
                  </div>
                  <div className="px-3 py-2 rounded-lg bg-white/5">
                    <span className="text-white/60 text-xs block">Mancanti</span>
                    <span className="text-white font-semibold">{clientMetrics.remainingCount}</span>
                  </div>
                </div>
                {Object.keys(clientMetrics.doneByContentType).length > 0 && (() => {
                  const entries = Object.entries(clientMetrics.doneByContentType)
                  const total = entries.reduce((s, [, c]) => s + c, 0) || 1
                  const colors = ['#a78bfa', '#34d399', '#f59e0b', '#ef4444', '#06b6d4', '#ec4899']
                  let acc = 0
                  const gradientStops = entries.map(([, count], i) => {
                    const pct = (100 * count) / total
                    acc += pct
                    return `${colors[i % colors.length]} ${acc - pct}% ${acc}%`
                  }).join(', ')
                  return (
                    <div className="flex items-center gap-4">
                      <span className="text-white/60 text-sm">Fatti per tipologia:</span>
                      <div className="flex items-center gap-2">
                        <div
                          className="w-24 h-24 rounded-full border-4 border-white/20 flex-shrink-0"
                          style={{ background: `conic-gradient(${gradientStops})` }}
                        />
                        <ul className="text-xs text-white/80 space-y-0.5">
                          {entries.map(([type, count]) => (
                            <li key={type}>
                              {PED_ITEM_TYPE_LABELS[type] ?? type}: {count}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  )
                })()}
              </>
            ) : (
              <span className="text-white/60 text-sm">Nessuna configurazione PED per questo cliente nel mese.</span>
            )}
          </div>
        )}

        <div className="bg-dark border border-accent/20 rounded-xl p-4 overflow-hidden">
          <p className="text-xs text-white/50 mb-2">
            Ridimensiona il riquadro trascinando l’angolo in basso a destra. Usa i controlli sotto per larghezza colonne e altezza righe.
          </p>
          <div
            className="border border-accent/20 rounded-lg overflow-hidden bg-white/5 flex flex-col"
            style={{
              resize: 'both',
              minWidth: 800,
              minHeight: 420,
              width: '100%',
              height: 520,
            }}
          >
            <div className="flex-1 min-h-0 flex flex-col">
              <PedCalendar
                year={year}
                month={month}
                items={itemsWithDateString}
                workDeadlines={workDeadlines}
                dailyStats={deferredStats.dailyStats}
                currentUserId={currentUserId}
                viewAsUserId={viewAsUserId}
                readOnly={isViewingOtherUser}
                onOpenAdd={handleOpenAdd}
                onOpenAddExtra={handleOpenAddExtra}
                onOpenEdit={handleOpenEdit}
                onToggleDone={handleToggleDone}
                onSetLabel={handleSetLabel}
                onMoveItem={handleMoveItem}
                onMoveItems={handleMoveItems}
                onDuplicateItem={handleDuplicateItem}
                onDeleteItem={handleDeleteItem}
                onBulkSetLabel={handleBulkSetLabel}
                onBulkToggleDone={handleBulkToggleDone}
                onBulkDelete={handleBulkDelete}
                onReorderInDay={handleReorderInDay}
                onSelectDay={setSelectedDateKey}
                onUpdateTitle={handleUpdateTitle}
                onOpenWork={handleOpenWork}
                onWorkContextMenu={handleWorkContextMenu}
                filterClientId={filterClientId}
                filterType={filterType}
              />
            </div>
          </div>
        </div>

      </div>
      </div>

        {/* Statistiche */}
        <PedStats
          stats={deferredStats}
          selectedDateKey={selectedDateKey}
          year={year}
          month={month}
        />

        {/* Clienti del PED */}
        <PedClientSettings
          settings={initialData.pedClientSettings}
          clients={clients}
          userName={viewAsUserName}
          readOnly={isViewingOtherUser}
          year={year}
          month={month}
          onDataMutated={schedulePedDataRefresh}
        />

      <PedItemModal
        open={modalOpen}
        onClose={handleCloseModal}
        dateKey={modalDateKey}
        editItem={modalEditItem}
        initialIsExtra={modalIsExtra}
        clients={clients}
        works={works}
        users={users}
        currentUserId={currentUserId}
        onSuccess={schedulePedDataRefresh}
      />

      {workContextMenu && (
        <div
          className="fixed z-50 min-w-[240px] py-1 bg-dark border border-accent/20 rounded-lg shadow-lg"
          style={{ left: workContextMenu.x, top: workContextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-2 py-1.5 text-xs font-semibold text-white/60 uppercase tracking-wide border-b border-white/10 mb-1">
            Lavoro
          </div>
          {(['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'DONE'] as const).map((status) => (
            <button
              key={status}
              type="button"
              className="w-full text-left px-4 py-2 text-sm text-white hover:bg-white/10 flex items-center gap-2"
              onClick={() => {
                void handleWorkStatusChange(workContextMenu.work.id, status)
                setWorkContextMenu(null)
              }}
            >
              <span className={`w-2 h-2 rounded-full ${getWorkStatusMeta(status).badgeClassName.split(' ')[0]}`} />
              {WORK_STATUS_META[status].label}
            </button>
          ))}
          <div className="border-t border-white/10 my-1" />
          <button
            type="button"
            className="w-full text-left px-4 py-2 text-sm text-white hover:bg-accent/10"
            onClick={() => {
              setSelectedWork(workContextMenu.work)
              setWorkContextMenu(null)
            }}
          >
            Modifica lavoro
          </button>
          <Link
            href={`/works/${workContextMenu.work.id}`}
            className="block w-full text-left px-4 py-2 text-sm text-white hover:bg-accent/10"
            onClick={() => setWorkContextMenu(null)}
          >
            Apri lavoro
          </Link>
          <Link
            href={`/clients/${workContextMenu.work.clientId}`}
            className="block w-full text-left px-4 py-2 text-sm text-white hover:bg-accent/10"
            onClick={() => setWorkContextMenu(null)}
          >
            Apri cliente
          </Link>
        </div>
      )}

      <Dialog open={!!selectedWork} onOpenChange={(open) => !open && setSelectedWork(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Dettaglio lavoro</DialogTitle>
          </DialogHeader>
          {selectedWork && workEditDraft && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div className="text-white/70">
                  Cliente: <span className="text-white">{selectedWork.client.name}</span>
                </div>
                <div className="text-white/70">
                  Categoria: <span className="text-white">{selectedWork.category.name}</span>
                </div>
              </div>
              <div>
                <label className="block text-sm text-white/70 mb-1">Titolo</label>
                <input
                  type="text"
                  value={workEditDraft.title}
                  onChange={(e) => setWorkEditDraft((d) => (d ? { ...d, title: e.target.value } : d))}
                  className="w-full px-3 py-2 bg-dark border border-accent/20 rounded text-white"
                />
              </div>
              <div>
                <label className="block text-sm text-white/70 mb-1">Descrizione</label>
                <textarea
                  value={workEditDraft.description}
                  onChange={(e) => setWorkEditDraft((d) => (d ? { ...d, description: e.target.value } : d))}
                  className="w-full px-3 py-2 bg-dark border border-accent/20 rounded text-white min-h-24"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm text-white/70 mb-1">Stato</label>
                  <select
                    value={workEditDraft.status}
                    onChange={(e) => setWorkEditDraft((d) => (d ? { ...d, status: e.target.value } : d))}
                    className="w-full px-3 py-2 bg-dark border border-accent/20 rounded text-white"
                  >
                    {(['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'WAITING_CLIENT', 'DONE', 'PAUSED', 'CANCELED'] as const).map((k) => (
                      <option key={k} value={k}>{WORK_STATUS_META[k].label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm text-white/70 mb-1">Priorita</label>
                  <select
                    value={workEditDraft.priority}
                    onChange={(e) => setWorkEditDraft((d) => (d ? { ...d, priority: e.target.value as any } : d))}
                    className="w-full px-3 py-2 bg-dark border border-accent/20 rounded text-white"
                  >
                    <option value="">Nessuna</option>
                    <option value="LOW">Bassa</option>
                    <option value="MEDIUM">Media</option>
                    <option value="HIGH">Alta</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm text-white/70 mb-1">Deadline</label>
                  <input
                    type="date"
                    value={workEditDraft.deadline}
                    onChange={(e) => setWorkEditDraft((d) => (d ? { ...d, deadline: e.target.value } : d))}
                    className="w-full px-3 py-2 bg-dark border border-accent/20 rounded text-white"
                  />
                </div>
                <div>
                  <label className="block text-sm text-white/70 mb-1">Assegnato a</label>
                  <select
                    value={workEditDraft.assignedToUserId}
                    onChange={(e) => setWorkEditDraft((d) => (d ? { ...d, assignedToUserId: e.target.value } : d))}
                    className="w-full px-3 py-2 bg-dark border border-accent/20 rounded text-white"
                  >
                    <option value="">Nessuno</option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>{u.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="ghost" onClick={() => setSelectedWork(null)} disabled={workSaving}>Annulla</Button>
                <Button onClick={() => void handleSaveWorkFromPed()} disabled={workSaving}>
                  {workSaving ? 'Salvataggio...' : 'Salva'}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
