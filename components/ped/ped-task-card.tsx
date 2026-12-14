'use client'

import { memo, type MutableRefObject, type MouseEvent, type DragEvent } from 'react'
import { PED_ITEM_TYPE_LABELS } from '@/lib/ped-utils'
import {
  displayNameForDualCheck,
  getChipStyleForSubject,
  getDualCompletionProgress,
  isDelegatedContent,
  isPersonallyCompleted,
} from '@/lib/ped-dual-completion'
import type { PedItem } from './ped-types'

export const DRAG_TYPE = 'application/x-ped-item'

/** Chip “Delegato” coerente con i badge Lavoro / status già usati nel PED. */
const DELEGATED_BADGE_CLASS =
  'inline-flex max-w-full shrink-0 items-center rounded-full border border-white/30 bg-black/25 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-white/95'

export type PedTaskCardProps = {
  item: PedItem
  isSelected: boolean
  isDelegated: boolean
  readOnly: boolean
  /** Utente autenticato (per abilitare solo il proprio check). */
  currentUserId: string
  /**
   * Soggetto del PED visualizzato (viewAsUserId o currentUserId).
   * Determina i colori personali. Null = vista globale (es. PED cliente).
   */
  colorSubjectUserId: string | null
  index: number
  dateKey: string
  isExtra: boolean
  onToggleDone: (id: string) => void
  onOpenEdit: (item: PedItem) => void
  onItemClick: (e: MouseEvent, item: PedItem) => void
  onOpenContextMenu: (e: MouseEvent, item: PedItem) => void
  onReorderAtIndex: (dateKey: string, isExtra: boolean, dropIndex: number, e: DragEvent) => void
  getSelectedIds: () => string[]
  justDraggedRef: MutableRefObject<boolean>
}

function PedTaskCardInner({
  item,
  isSelected,
  isDelegated,
  readOnly,
  currentUserId,
  colorSubjectUserId,
  index,
  dateKey,
  isExtra,
  onToggleDone,
  onOpenEdit,
  onItemClick,
  onOpenContextMenu,
  onReorderAtIndex,
  getSelectedIds,
  justDraggedRef,
}: PedTaskCardProps) {
  const ownerId = item.ownerId ?? item.owner?.id ?? ''
  const completionFields = {
    kind: item.kind,
    ownerId,
    assignedToUserId: item.assignedToUserId,
    status: item.status,
    label: item.label,
    ownerCompleted: item.ownerCompleted,
    assigneeCompleted: item.assigneeCompleted,
  }
  // Colori personali del soggetto PED (non mutano label/status persistiti).
  const itemStyle = getChipStyleForSubject(completionFields, colorSubjectUserId)
  const itemDate = item.date.slice(0, 10)
  const delegated =
    !!ownerId &&
    isDelegatedContent({
      kind: item.kind,
      ownerId,
      assignedToUserId: item.assignedToUserId,
    })
  const myDone = currentUserId
    ? isPersonallyCompleted(completionFields, currentUserId)
    : item.status === 'DONE'
  const progress = getDualCompletionProgress(completionFields)

  const ownerName = item.owner?.name ?? 'Owner'
  const assigneeName = item.assignedTo?.name ?? 'Delegato'
  const ownerLabel = displayNameForDualCheck(ownerName, assigneeName)
  const assigneeLabel = displayNameForDualCheck(assigneeName, ownerName)
  const canToggleMine =
    !readOnly && (currentUserId === ownerId || currentUserId === item.assignedToUserId)
  const fromPedTitle = item.owner?.name ? `Dal PED di ${item.owner.name}` : undefined

  return (
    <li
      data-ped-item-id={item.id}
      draggable={!readOnly}
      onClick={readOnly ? undefined : (e) => onItemClick(e, item)}
      onDragOver={
        readOnly
          ? undefined
          : (e) => {
              e.preventDefault()
              e.stopPropagation()
              e.dataTransfer.dropEffect = 'move'
            }
      }
      onDrop={readOnly ? undefined : (e) => onReorderAtIndex(dateKey, isExtra, index, e)}
      onDragStart={
        readOnly
          ? undefined
          : (e) => {
              const copyMode = e.altKey
              const selectedIds = getSelectedIds()
              const ids =
                selectedIds.includes(item.id) && selectedIds.length > 1 ? selectedIds : [item.id]
              const payload =
                ids.length > 1
                  ? { ids, date: itemDate, isExtra: Boolean(item.isExtra), copyMode }
                  : { id: item.id, date: itemDate, isExtra: Boolean(item.isExtra), copyMode }
              e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(payload))
              e.dataTransfer.effectAllowed = copyMode ? 'copy' : 'move'
              if (ids.length > 1) {
                e.dataTransfer.setData('text/plain', `${ids.length} task`)
              }
              justDraggedRef.current = true
            }
      }
      onDragEnd={
        readOnly
          ? undefined
          : () => {
              setTimeout(() => {
                justDraggedRef.current = false
              }, 150)
            }
      }
      onContextMenu={readOnly ? undefined : (e) => onOpenContextMenu(e, item)}
      className={`text-xs flex min-w-0 items-center gap-1.5 overflow-hidden rounded px-2 py-1.5 ${readOnly ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'} ${isSelected ? 'ring-2 ring-accent ring-offset-1 ring-offset-dark' : ''}`}
      style={itemStyle}
    >
      {delegated ? (
        <div
          className="flex max-w-[42%] shrink-0 flex-col gap-0.5 overflow-hidden"
          onClick={(e) => e.stopPropagation()}
          title={`${progress.doneCount}/${progress.total}`}
        >
          <label className="flex min-w-0 items-center gap-1 text-[10px] leading-none">
            <input
              type="checkbox"
              checked={!!item.ownerCompleted}
              disabled={readOnly || currentUserId !== ownerId}
              onChange={
                readOnly || currentUserId !== ownerId
                  ? undefined
                  : (ev) => {
                      ev.stopPropagation()
                      onToggleDone(item.id)
                    }
              }
              className="shrink-0 scale-90 border-white/50"
              aria-label={`Fatto per ${ownerName}`}
              title={currentUserId !== ownerId ? 'Solo lettura: conferma di un altro utente' : undefined}
            />
            <span className="min-w-0 truncate opacity-90" title={`Fatto per ${ownerName}`}>
              {ownerLabel}
            </span>
          </label>
          <label className="flex min-w-0 items-center gap-1 text-[10px] leading-none">
            <input
              type="checkbox"
              checked={!!item.assigneeCompleted}
              disabled={readOnly || currentUserId !== item.assignedToUserId}
              onChange={
                readOnly || currentUserId !== item.assignedToUserId
                  ? undefined
                  : (ev) => {
                      ev.stopPropagation()
                      onToggleDone(item.id)
                    }
              }
              className="shrink-0 scale-90 border-white/50"
              aria-label={`Fatto per ${assigneeName}`}
              title={
                currentUserId !== item.assignedToUserId
                  ? 'Solo lettura: conferma di un altro utente'
                  : undefined
              }
            />
            <span className="min-w-0 truncate opacity-90" title={`Fatto per ${assigneeName}`}>
              {assigneeLabel}
            </span>
          </label>
        </div>
      ) : (
        <input
          type="checkbox"
          checked={myDone}
          disabled={!canToggleMine}
          onChange={
            !canToggleMine
              ? undefined
              : (ev) => {
                  ev.stopPropagation()
                  onToggleDone(item.id)
                }
          }
          className="shrink-0 border-white/50"
          aria-label={myDone ? 'Fatto' : 'Da fare'}
        />
      )}
      {isDelegated && (
        <span className={DELEGATED_BADGE_CLASS} title="Contenuto delegato">
          Delegato
        </span>
      )}
      {item.shootingReelId ? (
        <span className="shrink-0 opacity-70" title="Collegato a shooting Reel" aria-label="Collegato a shooting">
          🎥
        </span>
      ) : null}
      <span
        className={`min-w-0 flex-1 truncate text-left font-medium ${readOnly ? '' : 'cursor-pointer hover:underline'}`}
        onDoubleClick={
          readOnly
            ? undefined
            : (ev) => {
                ev.stopPropagation()
                if (justDraggedRef.current) return
                onOpenEdit(item)
              }
        }
        role={readOnly ? undefined : 'button'}
        title={
          isExtra
            ? `${item.client.name} · ${item.title}`
            : `${item.client.name} · ${PED_ITEM_TYPE_LABELS[item.type] ?? item.type} · ${item.title}`
        }
      >
        {isExtra ? (
          <>
            <span className="font-bold">{item.client.name}</span> · {item.title}
          </>
        ) : (
          <>
            <span className="font-bold">{item.client.name}</span> · {PED_ITEM_TYPE_LABELS[item.type] ?? item.type} ·{' '}
            {item.title}
          </>
        )}
      </span>
      {fromPedTitle && (
        <span
          className="min-w-0 max-w-[32%] shrink truncate text-[10px] text-white/70"
          title={fromPedTitle}
        >
          {fromPedTitle}
        </span>
      )}
    </li>
  )
}

function pedTaskCardPropsAreEqual(prev: PedTaskCardProps, next: PedTaskCardProps): boolean {
  return (
    prev.item.id === next.item.id &&
    prev.item.status === next.item.status &&
    prev.item.label === next.item.label &&
    prev.item.ownerCompleted === next.item.ownerCompleted &&
    prev.item.assigneeCompleted === next.item.assigneeCompleted &&
    prev.item.title === next.item.title &&
    prev.item.date === next.item.date &&
    prev.item.client.name === next.item.client.name &&
    prev.item.owner?.name === next.item.owner?.name &&
    prev.item.assignedTo?.name === next.item.assignedTo?.name &&
    prev.item.type === next.item.type &&
    prev.item.assignedToUserId === next.item.assignedToUserId &&
    prev.item.shootingReelId === next.item.shootingReelId &&
    prev.isSelected === next.isSelected &&
    prev.isDelegated === next.isDelegated &&
    prev.readOnly === next.readOnly &&
    prev.currentUserId === next.currentUserId &&
    prev.colorSubjectUserId === next.colorSubjectUserId &&
    prev.index === next.index &&
    prev.dateKey === next.dateKey &&
    prev.isExtra === next.isExtra
  )
}

export const PedTaskCard = memo(PedTaskCardInner, pedTaskCardPropsAreEqual)
