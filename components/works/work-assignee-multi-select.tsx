'use client'

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, ChevronsUpDown, X } from 'lucide-react'
import { cn } from '@/lib/utils'

export type WorkAssigneeOption = {
  id: string
  name: string
  isActive?: boolean
}

type WorkAssigneeMultiSelectProps = {
  users: WorkAssigneeOption[]
  value: string[]
  onChange: (next: string[]) => void
  label?: string
  placeholder?: string
  disabled?: boolean
  className?: string
}

export function WorkAssigneeMultiSelect({
  users,
  value,
  onChange,
  label = 'Assegnato a',
  placeholder = 'Cerca e seleziona utenti…',
  disabled = false,
  className,
}: WorkAssigneeMultiSelectProps) {
  const listboxId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  const selectedSet = useMemo(() => new Set(value), [value])
  const selectedUsers = useMemo(
    () =>
      value
        .map((id) => users.find((u) => u.id === id))
        .filter((u): u is WorkAssigneeOption => !!u),
    [users, value]
  )

  const available = useMemo(() => {
    const q = query.trim().toLowerCase()
    return users
      .filter((u) => u.isActive !== false)
      .filter((u) => !q || u.name.toLowerCase().includes(q))
  }, [users, query])

  useEffect(() => {
    if (!open) return
    function onDocMouseDown(e: MouseEvent) {
      if (rootRef.current?.contains(e.target as Node)) return
      setOpen(false)
      setQuery('')
    }
    document.addEventListener('mousedown', onDocMouseDown)
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  }, [open])

  useEffect(() => {
    setActiveIndex(0)
  }, [query, open])

  const toggle = (id: string) => {
    if (selectedSet.has(id)) {
      onChange(value.filter((v) => v !== id))
    } else {
      onChange([...value, id])
    }
  }

  const remove = (id: string) => {
    onChange(value.filter((v) => v !== id))
  }

  const clearAll = () => {
    onChange([])
    setQuery('')
    inputRef.current?.focus()
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        return
      }
      setActiveIndex((i) => Math.min(i + 1, Math.max(available.length - 1, 0)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        return
      }
      const target = available[activeIndex]
      if (target) toggle(target.id)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
      setQuery('')
    } else if (e.key === 'Backspace' && !query && value.length > 0) {
      remove(value[value.length - 1])
    }
  }

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <label className="block text-sm font-medium text-white">{label}</label>
        {value.length > 0 ? (
          <button
            type="button"
            onClick={clearAll}
            disabled={disabled}
            className="text-[11px] text-white/45 hover:text-accent disabled:opacity-50"
          >
            Deseleziona tutti
          </button>
        ) : null}
      </div>

      <div
        className={cn(
          'min-h-[42px] w-full rounded-md border border-accent/20 bg-dark px-2 py-1.5',
          'focus-within:ring-2 focus-within:ring-accent',
          disabled && 'opacity-60 pointer-events-none'
        )}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {selectedUsers.map((u) => (
            <span
              key={u.id}
              className="inline-flex max-w-full items-center gap-1 rounded-md border border-accent/25 bg-accent/10 px-2 py-0.5 text-xs text-accent"
            >
              <span className="truncate max-w-[10rem] sm:max-w-[14rem]" title={u.name}>
                {u.name}
              </span>
              <button
                type="button"
                aria-label={`Rimuovi ${u.name}`}
                onClick={() => remove(u.id)}
                className="shrink-0 rounded p-0.5 text-accent/80 hover:bg-accent/20 hover:text-accent"
              >
                <X className="h-3 w-3" aria-hidden />
              </button>
            </span>
          ))}

          <div className="relative flex min-w-[8rem] flex-1 items-center">
            <input
              ref={inputRef}
              type="text"
              value={query}
              disabled={disabled}
              placeholder={selectedUsers.length === 0 ? placeholder : 'Aggiungi…'}
              aria-expanded={open}
              aria-controls={listboxId}
              aria-autocomplete="list"
              role="combobox"
              onChange={(e) => {
                setQuery(e.target.value)
                if (!open) setOpen(true)
              }}
              onFocus={() => setOpen(true)}
              onKeyDown={onKeyDown}
              className="w-full min-w-0 bg-transparent px-1 py-1 text-sm text-white placeholder:text-white/35 focus:outline-none"
            />
            <button
              type="button"
              tabIndex={-1}
              aria-label={open ? 'Chiudi elenco' : 'Apri elenco'}
              onClick={() => {
                setOpen((v) => !v)
                inputRef.current?.focus()
              }}
              className="shrink-0 p-1 text-white/40 hover:text-white/70"
            >
              <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
        </div>
      </div>

      {open ? (
        <div
          id={listboxId}
          role="listbox"
          aria-multiselectable="true"
          className="absolute z-40 mt-1 max-h-56 w-full overflow-y-auto rounded-md border border-accent/20 bg-dark shadow-lg shadow-black/40"
        >
          {available.length === 0 ? (
            <div className="px-3 py-2 text-sm text-white/45">Nessun utente trovato</div>
          ) : (
            available.map((u, index) => {
              const checked = selectedSet.has(u.id)
              const active = index === activeIndex
              return (
                <button
                  key={u.id}
                  type="button"
                  role="option"
                  aria-selected={checked}
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    toggle(u.id)
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 px-3 py-2 text-left text-sm',
                    active ? 'bg-accent/10' : 'hover:bg-white/[0.04]',
                    checked ? 'text-accent' : 'text-white'
                  )}
                >
                  <span
                    className={cn(
                      'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                      checked ? 'border-accent bg-accent/20 text-accent' : 'border-white/25 text-transparent'
                    )}
                  >
                    <Check className="h-3 w-3" aria-hidden />
                  </span>
                  <span className="min-w-0 truncate">{u.name}</span>
                </button>
              )
            })
          )}
        </div>
      ) : null}
    </div>
  )
}
