'use client'

import { useMemo, useState, useEffect, useRef, useCallback, memo, startTransition } from 'react'
import { createPortal } from 'react-dom'
import { toDateString, getCurrentWeekStartString, getISOWeekStartKey } from '@/lib/ped-utils'
import { PED_LABELS, PED_LABEL_CONFIG } from '@/lib/pedLabels'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { PedItem, WorkDeadlineItem, PedDayCellData } from './ped-types'
import { PedCalendarGrid } from './ped-calendar-grid'
import { DRAG_TYPE } from './ped-task-card'

export type { PedItem, WorkDeadlineItem } from './ped-types'
export { DRAG_TYPE }

const STORAGE_KEY_COLUMNS = 'ped-calendar-column-widths'
const DEFAULT_COL_WIDTH = 160
const DEFAULT_EXTRA_WIDTH = 140
const MIN_COL_WIDTH = 80

const EMPTY_ITEMS = [] as PedItem[]
const EMPTY_WORKS = [] as WorkDeadlineItem[]
/** Shared empty selection — never mutate. */
const EMPTY_SELECTION: Set<string> = new Set()

const DEFAULT_COLUMN_WIDTHS = [...Array(5).fill(DEFAULT_COL_WIDTH), DEFAULT_EXTRA_WIDTH] as number[]

/** Reuse previous array references when item identity (===) sequence is unchanged. */
function stabilizeRecordArrays<T>(
  next: Record<string, T[]>,
  prevRef: { current: Record<string, T[]> }
): Record<string, T[]> {
  const prev = prevRef.current
  const result: Record<string, T[]> = {}
  for (const key of Object.keys(next)) {
    const nextArr = next[key]
    const prevArr = prev[key]
    if (
      prevArr &&
      prevArr.length === nextArr.length &&
      prevArr.every((item, i) => item === nextArr[i])
    ) {
      result[key] = prevArr
    } else {
      result[key] = nextArr
    }
  }
  prevRef.current = result
  return result
}

function loadColumnWidthsFromStorage(): number[] | null {
  if (typeof window === 'undefined') return null
  try {
    const s = localStorage.getItem(STORAGE_KEY_COLUMNS)
    if (s) {
      const parsed = JSON.parse(s) as number[]
      if (Array.isArray(parsed) && parsed.length === 6) return parsed
      if (Array.isArray(parsed) && parsed.length === 8) {
        return [parsed[0], parsed[1], parsed[2], parsed[3], parsed[4], parsed[7]]
      }
    }
  } catch {}
  return null
}

function buildCalendarGrid(year: number, month: number): { dateKey: string; dayNum: number; isCurrentMonth: boolean }[][] {
  const first = new Date(Date.UTC(year, month - 1, 1))
  const last = new Date(Date.UTC(year, month, 0))
  const firstWeekday = (first.getUTCDay() + 6) % 7
  const daysInMonth = last.getUTCDate()
  const weeks: { dateKey: string; dayNum: number; isCurrentMonth: boolean }[][] = []
  let week: { dateKey: string; dayNum: number; isCurrentMonth: boolean }[] = []
  for (let i = 0; i < firstWeekday; i++) {
    const d = new Date(first)
    d.setUTCDate(d.getUTCDate() - (firstWeekday - i))
    week.push({ dateKey: toDateString(d), dayNum: d.getUTCDate(), isCurrentMonth: false })
  }
  for (let day = 1; day <= daysInMonth; day++) {
    week.push({
      dateKey: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      dayNum: day,
      isCurrentMonth: true,
    })
    if (week.length === 7) {
      weeks.push(week)
      week = []
    }
  }
  if (week.length > 0) {
    let nextDay = 1
    while (week.length < 7) {
      const d = new Date(Date.UTC(year, month, nextDay))
      week.push({ dateKey: toDateString(d), dayNum: nextDay, isCurrentMonth: false })
      nextDay++
    }
    weeks.push(week)
  }
  return weeks.map((w) => w.slice(0, 5))
}

type ContextMenuState = { x: number; y: number; item: PedItem } | null
type InlineEditTitleState = { item: PedItem; x: number; y: number } | null
type MarqueeRect = { startX: number; startY: number; endX: number; endY: number }
type PendingDelete = { ids: string[]; singleId: string } | null

type DragPayload = { id?: string; ids?: string[]; date: string; isExtra: boolean; copyMode?: boolean }

/** Id dell'utente di cui si sta visualizzando il PED (per stile "delegated": usa i suoi colori, non quelli del loggato). */
function PedCalendarInner({
  year,
  month,
  items,
  workDeadlines = [],
  dailyStats,
  currentUserId,
  viewAsUserId = null,
  alwaysUsePriorityStyle = false,
  readOnly = false,
  onOpenAdd,
  onOpenAddExtra,
  onOpenEdit,
  onToggleDone,
  onSetLabel,
  onMoveItem,
  onMoveItems,
  onDuplicateItem,
  onDeleteItem,
  onBulkSetLabel,
  onBulkToggleDone,
  onBulkDelete,
  onReorderInDay,
  onSelectDay,
  onUpdateTitle,
  onOpenWork,
  onWorkContextMenu,
  filterClientId,
  filterType,
}: {
  year: number
  month: number
  items: PedItem[]
  workDeadlines?: WorkDeadlineItem[]
  dailyStats: Record<string, { total: number; done: number; remainingPct: number; remainingCount?: number }>
  currentUserId: string
  /** Quando si visualizza il PED di un altro utente, il badge “Delegato” è calcolato rispetto a lui. */
  viewAsUserId?: string | null
  /** In scheda cliente: non marcare come “Delegato” (sempre stile etichetta standard). */
  alwaysUsePriorityStyle?: boolean
  readOnly?: boolean
  onOpenAdd?: (dateKey: string) => void
  onOpenAddExtra?: (weekStartDateKey: string) => void
  onOpenEdit: (item: PedItem) => void
  onToggleDone: (id: string) => void
  onSetLabel?: (id: string, label: string) => void | Promise<void>
  onMoveItem: (itemId: string, targetDate: string, targetIsExtra: boolean) => void | Promise<void>
  onMoveItems?: (itemIds: string[], targetDate: string, targetIsExtra: boolean) => void | Promise<void>
  onDuplicateItem: (itemId: string, targetDate: string, targetIsExtra: boolean) => void | Promise<void>
  onDeleteItem: (itemId: string) => void | Promise<void>
  onBulkSetLabel?: (ids: string[], label: string) => void | Promise<void>
  onBulkToggleDone?: (ids: string[], done: boolean) => void | Promise<void>
  onBulkDelete?: (ids: string[]) => void | Promise<void>
  onReorderInDay: (dateKey: string, isExtra: boolean, orderedItemIds: string[]) => void | Promise<void>
  onSelectDay?: (dateKey: string) => void
  onUpdateTitle?: (id: string, title: string) => void | Promise<void>
  onOpenWork?: (work: WorkDeadlineItem) => void
  onWorkContextMenu?: (x: number, y: number, work: WorkDeadlineItem) => void
  filterClientId: string
  filterType: string
}) {
  const effectiveViewerId = viewAsUserId ?? currentUserId
  /** Colori personali: soggetto PED visualizzato. Null in vista globale cliente. */
  const colorSubjectUserId = alwaysUsePriorityStyle ? null : effectiveViewerId
  const showAsDelegated = useCallback(
    (item: PedItem) =>
      !alwaysUsePriorityStyle &&
      item.assignedToUserId != null &&
      (item.assignedToUserId !== effectiveViewerId || item.ownerId !== effectiveViewerId),
    [alwaysUsePriorityStyle, effectiveViewerId]
  )
  const [columnWidths, setColumnWidths] = useState<number[]>(DEFAULT_COLUMN_WIDTHS)
  const [resizingCol, setResizingCol] = useState<number | null>(null)
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null)
  const [pendingDelete, setPendingDelete] = useState<PendingDelete>(null)
  const [inlineEditTitle, setInlineEditTitle] = useState<InlineEditTitleState>(null)
  const [inlineEditValue, setInlineEditValue] = useState('')
  const inlineEditInputRef = useRef<HTMLInputElement>(null)
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(EMPTY_SELECTION)
  const selectedItemIdsRef = useRef(selectedItemIds)
  selectedItemIdsRef.current = selectedItemIds
  const getSelectedIds = useCallback(() => Array.from(selectedItemIdsRef.current), [])
  const clearSelection = useCallback(() => {
    setSelectedItemIds((prev) => (prev.size === 0 ? prev : EMPTY_SELECTION))
  }, [])
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null)
  const marqueeStartRef = useRef<{ x: number; y: number } | null>(null)
  const marqueeRectRef = useRef<MarqueeRect | null>(null)
  const calendarScrollRef = useRef<HTMLDivElement>(null)
  const justDraggedRef = useRef(false)
  const mayPersistRef = useRef(false)
  const itemIdOrderRef = useRef<string[]>([])
  const didAutoScrollRef = useRef(false)
  const itemsByDayPrevRef = useRef<Record<string, PedItem[]>>({})
  const workDeadlinesByDayPrevRef = useRef<Record<string, WorkDeadlineItem[]>>({})
  const weekendWorkDeadlinesByWeekPrevRef = useRef<Record<string, WorkDeadlineItem[]>>({})
  const extraItemsByWeekPrevRef = useRef<Record<string, PedItem[]>>({})
  const portalReady = typeof document !== 'undefined'
  itemIdOrderRef.current = items.map((i) => i.id)

  // Settimana corrente (ISO lunedì) per marcare la riga e auto-scroll una tantum
  const currentWeekStart = useMemo(() => getCurrentWeekStartString(), [])

  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    document.addEventListener('click', close)
    document.addEventListener('contextmenu', close)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('contextmenu', close)
    }
  }, [contextMenu])

  useEffect(() => {
    if (inlineEditTitle) {
      setInlineEditValue(inlineEditTitle.item.title)
      queueMicrotask(() => inlineEditInputRef.current?.focus())
    }
  }, [inlineEditTitle])

  useEffect(() => {
    const storedCols = loadColumnWidthsFromStorage()
    if (storedCols) setColumnWidths(storedCols)
    const t = setTimeout(() => {
      mayPersistRef.current = true
    }, 0)
    return () => clearTimeout(t)
  }, [])

  useEffect(() => {
    if (!mayPersistRef.current) return
    try {
      localStorage.setItem(STORAGE_KEY_COLUMNS, JSON.stringify(columnWidths))
    } catch {}
  }, [columnWidths])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') clearSelection()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [clearSelection])

  const handleMarqueeStart = useCallback((e: React.MouseEvent) => {
    if (readOnly || resizingCol !== null) return
    const target = e.target as HTMLElement
    if (target.closest('li[data-ped-item-id]') || target.closest('th')) return
    e.preventDefault()
    marqueeStartRef.current = { x: e.clientX, y: e.clientY }
    setMarquee({ startX: e.clientX, startY: e.clientY, endX: e.clientX, endY: e.clientY })
  }, [readOnly, resizingCol])

  const handleMarqueeMove = useMemo(() => {
    let raf = 0
    return (e: MouseEvent) => {
      if (!marqueeStartRef.current) return
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        setMarquee((prev) => {
          if (!prev || !marqueeStartRef.current) return prev
          return {
            ...prev,
            endX: e.clientX,
            endY: e.clientY,
          }
        })
        raf = 0
      })
    }
  }, [])

  marqueeRectRef.current = marquee

  const handleMarqueeEnd = useCallback(() => {
    const rect = marqueeRectRef.current
    setMarquee(null)
    marqueeStartRef.current = null
    if (!rect || !calendarScrollRef.current) return
    const minX = Math.min(rect.startX, rect.endX)
    const maxX = Math.max(rect.startX, rect.endX)
    const minY = Math.min(rect.startY, rect.endY)
    const maxY = Math.max(rect.startY, rect.endY)
    const els = calendarScrollRef.current.querySelectorAll<HTMLElement>('[data-ped-item-id]')
    const ids = new Set<string>()
    els.forEach((el) => {
      const id = el.getAttribute('data-ped-item-id')
      if (!id) return
      const r = el.getBoundingClientRect()
      if (r.right < minX || r.left > maxX || r.bottom < minY || r.top > maxY) return
      ids.add(id)
    })
    setSelectedItemIds(ids.size === 0 ? EMPTY_SELECTION : ids)
  }, [])

  useEffect(() => {
    if (!marquee) return
    const onMove = (e: MouseEvent) => handleMarqueeMove(e)
    const onUp = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      handleMarqueeEnd()
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
  }, [marquee, handleMarqueeMove, handleMarqueeEnd])

  // Auto-scroll alla settimana corrente una sola volta all'apertura, solo dentro
  // il contenitore del calendario (mai sulla pagina: evita il salto al PED in scheda cliente).
  useEffect(() => {
    if (didAutoScrollRef.current) return
    let attempts = 0
    const maxAttempts = 10
    const tryScroll = () => {
      const container = calendarScrollRef.current
      const el = container?.querySelector<HTMLElement>('[data-current-week="true"]')
      if (container && el) {
        const delta =
          el.getBoundingClientRect().top - container.getBoundingClientRect().top
        container.scrollTo({
          top: Math.max(0, container.scrollTop + delta),
          behavior: 'smooth',
        })
        didAutoScrollRef.current = true
        return
      }
      attempts += 1
      if (attempts < maxAttempts) setTimeout(tryScroll, 80)
    }
    const t = setTimeout(tryScroll, 100)
    return () => clearTimeout(t)
  }, [])

  const handleItemClick = useCallback((e: React.MouseEvent, item: PedItem) => {
    if (justDraggedRef.current) return
    if (e.metaKey || e.ctrlKey) {
      setSelectedItemIds((prev) => {
        const next = new Set(prev)
        if (next.has(item.id)) next.delete(item.id)
        else next.add(item.id)
        return next
      })
      return
    }
    if (e.shiftKey) {
      setSelectedItemIds((prev) => {
        const next = new Set(prev)
        const order = itemIdOrderRef.current
        const idx = order.indexOf(item.id)
        if (idx === -1) {
          next.add(item.id)
          return next
        }
        const lastIdx = order.findIndex((id) => prev.has(id))
        if (lastIdx === -1) {
          next.add(item.id)
          return next
        }
        const from = Math.min(lastIdx, idx)
        const to = Math.max(lastIdx, idx)
        for (let i = from; i <= to; i++) next.add(order[i])
        return next
      })
      return
    }
    setSelectedItemIds((prev) => (prev.has(item.id) && prev.size === 1 ? EMPTY_SELECTION : new Set([item.id])))
  }, [])

  const handleOpenContextMenu = useCallback((e: React.MouseEvent, item: PedItem) => {
    e.preventDefault()
    startTransition(() => setContextMenu({ x: e.clientX, y: e.clientY, item }))
  }, [])

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move'
  }, [])

  const parseDragPayload = (raw: string): DragPayload | null => {
    try {
      return JSON.parse(raw) as DragPayload
    } catch {
      return null
    }
  }

  const handleDropOnDay = useCallback(
    (targetDateKey: string, e: React.DragEvent) => {
      e.preventDefault()
      if (readOnly) return
      const raw = e.dataTransfer.getData(DRAG_TYPE)
      if (!raw) return
      const payload = parseDragPayload(raw)
      if (!payload) return
      const { date, isExtra, copyMode } = payload
      if (payload.ids && payload.ids.length > 0) {
        if (copyMode) return // bulk copy not implemented
        if (typeof onMoveItems === 'function') {
          queueMicrotask(() => {
            onMoveItems(payload.ids!, targetDateKey, false)
          })
        }
        return
      }
      const id = payload.id
      if (!id) return
      if (copyMode) {
        if (typeof onDuplicateItem === 'function') {
          queueMicrotask(() => {
            onDuplicateItem(id, targetDateKey, false)
          })
        }
        return
      }
      if (targetDateKey === date && !isExtra) return
      if (typeof onMoveItem === 'function') {
        queueMicrotask(() => {
          onMoveItem(id, targetDateKey, false)
        })
      }
    },
    [readOnly, onMoveItems, onDuplicateItem, onMoveItem]
  )

  const handleDropOnExtra = useCallback(
    (weekStartKey: string, e: React.DragEvent) => {
      e.preventDefault()
      if (readOnly) return
      const raw = e.dataTransfer.getData(DRAG_TYPE)
      if (!raw) return
      const payload = parseDragPayload(raw)
      if (!payload) return
      const { date, isExtra, copyMode } = payload
      if (payload.ids && payload.ids.length > 0) {
        if (copyMode) return
        if (typeof onMoveItems === 'function') {
          queueMicrotask(() => {
            onMoveItems(payload.ids!, weekStartKey, true)
          })
        }
        return
      }
      const id = payload.id
      if (!id) return
      if (copyMode) {
        if (typeof onDuplicateItem === 'function') {
          queueMicrotask(() => {
            onDuplicateItem(id, weekStartKey, true)
          })
        }
        return
      }
      const currentWeek = getISOWeekStartKey(date)
      if (currentWeek === weekStartKey && isExtra) return
      if (typeof onMoveItem === 'function') {
        queueMicrotask(() => {
          onMoveItem(id, weekStartKey, true)
        })
      }
    },
    [readOnly, onMoveItems, onDuplicateItem, onMoveItem]
  )

  const itemsByDayRef = useRef<Record<string, PedItem[]>>({})
  const extraItemsByWeekRef = useRef<Record<string, PedItem[]>>({})

  const handleReorderAtIndex = useCallback(
    (dateKey: string, isExtra: boolean, dropIndex: number, e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (readOnly) return
      const raw = e.dataTransfer.getData(DRAG_TYPE)
      if (!raw) return
      const payload = parseDragPayload(raw)
      if (!payload) return
      const { date, isExtra: dragIsExtra, copyMode } = payload
      if (copyMode || dragIsExtra !== isExtra) return
      if (isExtra) {
        if (getISOWeekStartKey(date) !== dateKey) return
      } else {
        if (date !== dateKey && !payload.ids?.length) return
      }
      const dayItems = isExtra
        ? (extraItemsByWeekRef.current[dateKey] ?? EMPTY_ITEMS)
        : (itemsByDayRef.current[dateKey] ?? EMPTY_ITEMS)
      const currentIds = dayItems.map((i) => i.id)
      if (payload.ids && payload.ids.length > 0) {
        const toInsert = payload.ids
        const needMove = toInsert.some((id) => !currentIds.includes(id))
        if (needMove) {
          if (typeof onMoveItems === 'function') {
            queueMicrotask(() => {
              onMoveItems(toInsert, dateKey, isExtra)
            })
          }
          return
        }
        const newOrder = currentIds.filter((x) => !toInsert.includes(x))
        newOrder.splice(dropIndex, 0, ...toInsert)
        const orderToSave = isExtra
          ? newOrder.filter((id) => dayItems.find((i) => i.id === id)?.isExtra)
          : newOrder
        if (orderToSave.length > 0 && typeof onReorderInDay === 'function') {
          queueMicrotask(() => {
            onReorderInDay(dateKey, isExtra, orderToSave)
          })
        }
        return
      }
      const id = payload.id
      if (!id) return
      if (!currentIds.includes(id)) return
      const newOrder = currentIds.filter((x) => x !== id)
      newOrder.splice(dropIndex, 0, id)
      const orderToSave = isExtra
        ? newOrder.filter((id) => dayItems.find((i) => i.id === id)?.isExtra)
        : newOrder
      if (orderToSave.length > 0 && typeof onReorderInDay === 'function') {
        queueMicrotask(() => {
          onReorderInDay(dateKey, isExtra, orderToSave)
        })
      }
    },
    [readOnly, onMoveItems, onReorderInDay]
  )

  const columnWidthsRef = useRef(columnWidths)
  columnWidthsRef.current = columnWidths

  const onColResizeStart = useCallback((colIndex: number) => (e: React.MouseEvent) => {
    e.preventDefault()
    setResizingCol(colIndex)
    const startX = e.clientX
    const startW = columnWidthsRef.current[colIndex]
    const onMove = (move: MouseEvent) => {
      const newW = Math.max(MIN_COL_WIDTH, startW + (move.clientX - startX))
      setColumnWidths((prev) => {
        const next = [...prev]
        next[colIndex] = newW
        return next
      })
    }
    const onUp = () => {
      setResizingCol(null)
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }, [])

  const grid = useMemo(() => buildCalendarGrid(year, month), [year, month])

  // Date is derived from column: items are grouped by item.date (single source of truth dal DB)
  const itemsByDay = useMemo(() => {
    const map: Record<string, PedItem[]> = {}
    for (const item of items) {
      if (item.isExtra) continue
      const dateKey = item.date.slice(0, 10)
      const d = new Date(dateKey + 'T00:00:00.000Z')
      const day = d.getUTCDay()
      if (day === 0 || day === 6) continue
      if (filterClientId && item.clientId !== filterClientId) continue
      if (filterType && item.type !== filterType) continue
      if (!map[dateKey]) map[dateKey] = []
      map[dateKey].push(item)
    }
    return stabilizeRecordArrays(map, itemsByDayPrevRef)
  }, [items, filterClientId, filterType])

  const workDeadlinesByDay = useMemo(() => {
    const map: Record<string, WorkDeadlineItem[]> = {}
    for (const work of workDeadlines) {
      const dateKey = work.date.slice(0, 10)
      const d = new Date(dateKey + 'T00:00:00.000Z')
      const day = d.getUTCDay()
      if (day === 0 || day === 6) continue
      if (filterClientId && work.clientId !== filterClientId) continue
      if (!map[dateKey]) map[dateKey] = []
      map[dateKey].push(work)
    }
    return stabilizeRecordArrays(map, workDeadlinesByDayPrevRef)
  }, [workDeadlines, filterClientId])

  const weekendWorkDeadlinesByWeek = useMemo(() => {
    const map: Record<string, WorkDeadlineItem[]> = {}
    for (const work of workDeadlines) {
      const dateKey = work.date.slice(0, 10)
      const d = new Date(dateKey + 'T00:00:00.000Z')
      const day = d.getUTCDay()
      if (day !== 0 && day !== 6) continue
      if (filterClientId && work.clientId !== filterClientId) continue
      const weekStart = getISOWeekStartKey(dateKey)
      if (!map[weekStart]) map[weekStart] = []
      map[weekStart].push(work)
    }
    return stabilizeRecordArrays(map, weekendWorkDeadlinesByWeekPrevRef)
  }, [workDeadlines, filterClientId])

  const extraItemsByWeek = useMemo(() => {
    const byWeek: Record<string, { weekend: PedItem[]; extra: PedItem[] }> = {}
    for (const item of items) {
      const dateKey = item.date.slice(0, 10)
      if (filterClientId && item.clientId !== filterClientId) continue
      if (filterType && item.type !== filterType) continue
      const weekStart = getISOWeekStartKey(dateKey)
      if (!byWeek[weekStart]) byWeek[weekStart] = { weekend: [], extra: [] }
      const d = new Date(dateKey + 'T00:00:00.000Z')
      const isWeekend = d.getUTCDay() === 0 || d.getUTCDay() === 6
      if (item.isExtra) byWeek[weekStart].extra.push(item)
      else if (isWeekend) byWeek[weekStart].weekend.push(item)
    }
    const map: Record<string, PedItem[]> = {}
    for (const weekStart of Object.keys(byWeek)) {
      const { weekend, extra } = byWeek[weekStart]
      weekend.sort((a, b) => a.date.slice(0, 10).localeCompare(b.date.slice(0, 10)))
      map[weekStart] = [...weekend, ...extra]
    }
    return stabilizeRecordArrays(map, extraItemsByWeekPrevRef)
  }, [items, filterClientId, filterType])

  itemsByDayRef.current = itemsByDay
  extraItemsByWeekRef.current = extraItemsByWeek

  const dailyStatsPrevRef = useRef<
    Record<string, { total: number; done: number; remainingPct: number; remainingCount?: number }>
  >({})
  const stabilizedDailyStats = useMemo(() => {
    const prev = dailyStatsPrevRef.current
    const result: typeof prev = {}
    for (const key of Object.keys(dailyStats)) {
      const n = dailyStats[key]
      const p = prev[key]
      if (
        p &&
        p.total === n.total &&
        p.done === n.done &&
        p.remainingPct === n.remainingPct &&
        (p.remainingCount ?? p.total - p.done) === (n.remainingCount ?? n.total - n.done)
      ) {
        result[key] = p
      } else {
        result[key] = n
      }
    }
    dailyStatsPrevRef.current = result
    return result
  }, [dailyStats])

  const weekRowsPrevRef = useRef<
    {
      weekStartKey: string
      days: PedDayCellData[]
      extraItems: PedItem[]
      weekendWorks: WorkDeadlineItem[]
      isCurrentWeek: boolean
    }[]
  >([])

  const weekRows = useMemo(() => {
    const next = grid.map((week) => {
      const weekStartKey = getISOWeekStartKey(week[0].dateKey)
      const days: PedDayCellData[] = week.map((cell) => {
        const stats = stabilizedDailyStats[cell.dateKey] ?? {
          total: 0,
          done: 0,
          remainingPct: 0,
          remainingCount: 0,
        }
        return {
          dateKey: cell.dateKey,
          dayNum: cell.dayNum,
          isCurrentMonth: cell.isCurrentMonth,
          items: itemsByDay[cell.dateKey] ?? EMPTY_ITEMS,
          works: workDeadlinesByDay[cell.dateKey] ?? EMPTY_WORKS,
          remainingPct: stats.remainingPct,
          remainingCount: stats.remainingCount ?? stats.total - stats.done,
          total: stats.total,
          done: stats.done,
        }
      })
      return {
        weekStartKey,
        days,
        extraItems: extraItemsByWeek[weekStartKey] ?? EMPTY_ITEMS,
        weekendWorks: weekendWorkDeadlinesByWeek[weekStartKey] ?? EMPTY_WORKS,
        isCurrentWeek: weekStartKey === currentWeekStart,
      }
    })

    const prev = weekRowsPrevRef.current
    const stabilized = next.map((row, wi) => {
      const prevRow = prev[wi]
      if (!prevRow || prevRow.weekStartKey !== row.weekStartKey) return row
      const days = row.days.map((day, di) => {
        const prevDay = prevRow.days[di]
        if (
          prevDay &&
          prevDay.dateKey === day.dateKey &&
          prevDay.dayNum === day.dayNum &&
          prevDay.isCurrentMonth === day.isCurrentMonth &&
          prevDay.items === day.items &&
          prevDay.works === day.works &&
          prevDay.remainingCount === day.remainingCount &&
          prevDay.remainingPct === day.remainingPct &&
          prevDay.total === day.total &&
          prevDay.done === day.done
        ) {
          return prevDay
        }
        return day
      })
      if (
        prevRow.extraItems === row.extraItems &&
        prevRow.weekendWorks === row.weekendWorks &&
        prevRow.isCurrentWeek === row.isCurrentWeek &&
        days.every((d, i) => d === prevRow.days[i])
      ) {
        return prevRow
      }
      return { ...row, days }
    })
    weekRowsPrevRef.current = stabilized
    if (
      prev.length === stabilized.length &&
      prev.length > 0 &&
      stabilized.every((row, i) => row === prev[i])
    ) {
      return prev
    }
    return stabilized
  }, [
    grid,
    itemsByDay,
    workDeadlinesByDay,
    extraItemsByWeek,
    weekendWorkDeadlinesByWeek,
    stabilizedDailyStats,
    currentWeekStart,
  ])

  const contextMenuPortal =
    contextMenu && !readOnly && portalReady
      ? createPortal(
          (() => {
            const isBulk = selectedItemIds.size >= 2 && selectedItemIds.has(contextMenu.item.id)
            const bulkIds = isBulk ? Array.from(selectedItemIds) : []
            return (
              <div
                className="fixed z-50 min-w-[220px] py-1 bg-dark border border-accent/20 rounded-lg shadow-lg"
                style={{ left: contextMenu.x, top: contextMenu.y }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-2 py-1.5 text-xs font-semibold text-white/60 uppercase tracking-wide border-b border-white/10 mb-1">
                  {isBulk ? `${bulkIds.length} task selezionate` : 'Imposta etichetta'}
                </div>
                {PED_LABELS.map((labelKey) => {
                  const config = PED_LABEL_CONFIG[labelKey]
                  return (
                    <button
                      key={labelKey}
                      type="button"
                      className="w-full text-left px-4 py-2 text-sm flex items-center gap-2 text-white hover:bg-white/10"
                      onClick={() => {
                        if (isBulk && typeof onBulkSetLabel === 'function') {
                          queueMicrotask(() => {
                            onBulkSetLabel(bulkIds, labelKey)
                          })
                        } else if (!isBulk && typeof onSetLabel === 'function') {
                          queueMicrotask(() => {
                            onSetLabel(contextMenu.item.id, labelKey)
                          })
                        }
                        setContextMenu(null)
                      }}
                    >
                      <span
                        className="w-3 h-3 rounded-full shrink-0"
                        style={{ backgroundColor: config.backgroundColor }}
                      />
                      {config.label}
                    </button>
                  )
                })}
                <div className="border-t border-white/10 my-1" />
                {isBulk && typeof onBulkToggleDone === 'function' && (
                  <>
                    <button
                      type="button"
                      className="w-full text-left px-4 py-2 text-sm text-white hover:bg-accent/10"
                      onClick={() => {
                        queueMicrotask(() => {
                          onBulkToggleDone(bulkIds, true)
                        })
                        setContextMenu(null)
                      }}
                    >
                      Segna come fatto
                    </button>
                    <button
                      type="button"
                      className="w-full text-left px-4 py-2 text-sm text-white hover:bg-accent/10"
                      onClick={() => {
                        queueMicrotask(() => {
                          onBulkToggleDone(bulkIds, false)
                        })
                        setContextMenu(null)
                      }}
                    >
                      Segna come non fatto
                    </button>
                  </>
                )}
                {!isBulk && typeof onUpdateTitle === 'function' && (
                  <button
                    type="button"
                    className="w-full text-left px-4 py-2 text-sm text-white hover:bg-accent/10"
                    onClick={() => {
                      setInlineEditTitle({ item: contextMenu.item, x: contextMenu.x, y: contextMenu.y })
                      setContextMenu(null)
                    }}
                  >
                    Modifica
                  </button>
                )}
                <button
                  type="button"
                  className="w-full text-left px-4 py-2 text-sm text-white hover:bg-accent/10"
                  onClick={() => {
                    if (isBulk && typeof onDuplicateItem === 'function') {
                      const dateKey = contextMenu.item.date.slice(0, 10)
                      const isExtra = Boolean(contextMenu.item.isExtra)
                      bulkIds.forEach((id) => {
                        onDuplicateItem(id, dateKey, isExtra)
                      })
                    } else if (!isBulk && typeof onDuplicateItem === 'function') {
                      const dateKey = contextMenu.item.date.slice(0, 10)
                      onDuplicateItem(contextMenu.item.id, dateKey, Boolean(contextMenu.item.isExtra))
                    }
                    setContextMenu(null)
                  }}
                >
                  Duplica
                </button>
                <button
                  type="button"
                  className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-red-500/20"
                  onClick={() => {
                    const ids = isBulk ? bulkIds : [contextMenu.item.id]
                    if (ids.length === 0) {
                      setContextMenu(null)
                      return
                    }
                    setPendingDelete({
                      ids,
                      singleId: contextMenu.item.id,
                    })
                    setContextMenu(null)
                  }}
                >
                  Elimina
                </button>
              </div>
            )
          })(),
          document.body
        )
      : null

  const inlineEditPortal =
    inlineEditTitle && typeof onUpdateTitle === 'function' && portalReady
      ? createPortal(
          <div
            className="fixed z-[60] min-w-[240px] p-2 bg-dark border border-accent/20 rounded-lg shadow-lg"
            style={{ left: inlineEditTitle.x, top: inlineEditTitle.y }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-xs text-white/70 mb-1.5">Modifica titolo</div>
            <input
              ref={inlineEditInputRef}
              type="text"
              value={inlineEditValue}
              onChange={(e) => setInlineEditValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  const title = inlineEditValue.trim()
                  if (title) {
                    onUpdateTitle(inlineEditTitle.item.id, title)
                    setInlineEditTitle(null)
                  }
                }
                if (e.key === 'Escape') {
                  setInlineEditTitle(null)
                }
              }}
              onBlur={() => {
                const title = inlineEditValue.trim()
                if (title && title !== inlineEditTitle.item.title) {
                  onUpdateTitle(inlineEditTitle.item.id, title)
                }
                setInlineEditTitle(null)
              }}
              className="w-full px-3 py-2 bg-white/10 border border-accent/20 rounded text-white text-sm"
              placeholder="Titolo"
            />
          </div>,
          document.body
        )
      : null

  const handleConfirmDelete = useCallback(() => {
    const pending = pendingDelete
    setPendingDelete(null)
    if (!pending || pending.ids.length === 0) return
    if (pending.ids.length > 1 && typeof onBulkDelete === 'function') {
      void onBulkDelete(pending.ids)
    } else {
      void onDeleteItem(pending.singleId)
    }
    startTransition(() => {
      clearSelection()
    })
  }, [pendingDelete, onBulkDelete, onDeleteItem, clearSelection])

  const deleteCount = pendingDelete?.ids.length ?? 0
  const isBulkDelete = deleteCount > 1

  return (
    <div className="flex flex-col h-full min-h-0 [font-size:1.15em]">
      <PedCalendarGrid
        weekRows={weekRows}
        columnWidths={columnWidths}
        selectedCount={selectedItemIds.size}
        selectedItemIds={selectedItemIds}
        readOnly={readOnly}
        currentUserId={currentUserId}
        colorSubjectUserId={colorSubjectUserId}
        marquee={marquee}
        calendarScrollRef={calendarScrollRef}
        onMarqueeStart={handleMarqueeStart}
        onColResizeStart={onColResizeStart}
        onClearSelection={clearSelection}
        onDragOver={handleDragOver}
        onDropOnDay={handleDropOnDay}
        onDropOnExtra={handleDropOnExtra}
        onOpenAdd={onOpenAdd}
        onOpenAddExtra={onOpenAddExtra}
        onSelectDay={onSelectDay}
        onOpenWork={onOpenWork}
        onWorkContextMenu={onWorkContextMenu}
        onToggleDone={onToggleDone}
        onOpenEdit={onOpenEdit}
        onItemClick={handleItemClick}
        onOpenContextMenu={handleOpenContextMenu}
        onReorderAtIndex={handleReorderAtIndex}
        showAsDelegated={showAsDelegated}
        getSelectedIds={getSelectedIds}
        justDraggedRef={justDraggedRef}
      />

      {contextMenuPortal}
      {inlineEditPortal}

      <Dialog
        open={pendingDelete != null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null)
        }}
      >
        <DialogContent className="max-w-md" hideClose>
          <DialogHeader>
            <DialogTitle>
              {isBulkDelete ? `Eliminare ${deleteCount} task?` : 'Eliminare questa task?'}
            </DialogTitle>
            <DialogDescription>
              {isBulkDelete
                ? 'Le task selezionate verranno rimosse dal PED.'
                : 'Questa azione rimuoverà la task dal PED.'}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setPendingDelete(null)}>
              Annulla
            </Button>
            <Button type="button" variant="danger" onClick={handleConfirmDelete} autoFocus>
              Elimina
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export const PedCalendar = memo(PedCalendarInner)
