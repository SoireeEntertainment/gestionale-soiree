/**
 * Completamento duale PED per contenuti editoriali delegati (kind=CONTENT,
 * assignedToUserId valorizzato e diverso da ownerId).
 * Unico punto di verità per UI, stats, actions, AI.
 */
import {
  DEFAULT_LABEL,
  DONE_LABEL,
  getEffectiveLabel,
  PED_LABEL_CHIP_STYLE,
  type PedLabel,
} from '@/lib/pedLabels'

export type PedCompletionFields = {
  kind: string
  ownerId: string
  assignedToUserId?: string | null
  status: string
  label?: string | null
  priority?: string | null
  ownerCompleted?: boolean | null
  assigneeCompleted?: boolean | null
  ownerCompletedAt?: Date | null
  assigneeCompletedAt?: Date | null
}

/** Contenuto editoriale effettivamente delegato a un altro utente. */
export function isDelegatedContent(item: {
  kind: string
  ownerId: string
  assignedToUserId?: string | null
}): boolean {
  return (
    item.kind === 'CONTENT' &&
    typeof item.assignedToUserId === 'string' &&
    item.assignedToUserId.length > 0 &&
    item.assignedToUserId !== item.ownerId
  )
}

export function getOwnerCompletedFlag(item: PedCompletionFields): boolean {
  if (typeof item.ownerCompleted === 'boolean') return item.ownerCompleted
  // Pre-migration / missing fields: fall back to global status for non-dual paths
  return item.status === 'DONE'
}

export function getAssigneeCompletedFlag(item: PedCompletionFields): boolean {
  if (typeof item.assigneeCompleted === 'boolean') return item.assigneeCompleted
  return false
}

/** Completamento globale: DONE solo se entrambe le parti (quando delegato). */
export function isGloballyCompleted(item: PedCompletionFields): boolean {
  if (!isDelegatedContent(item)) {
    return item.status === 'DONE' || getEffectiveLabel(item) === DONE_LABEL
  }
  return getOwnerCompletedFlag(item) && getAssigneeCompletedFlag(item)
}

/**
 * Completamento personale per un soggetto (owner del PED visualizzato o utente corrente).
 * Per non-delegati: coincide con lo stato globale.
 */
export function isPersonallyCompleted(item: PedCompletionFields, subjectUserId: string): boolean {
  if (!isDelegatedContent(item)) {
    return isGloballyCompleted(item)
  }
  if (subjectUserId === item.ownerId) return getOwnerCompletedFlag(item)
  if (subjectUserId === item.assignedToUserId) return getAssigneeCompletedFlag(item)
  return false
}

/** Ruolo dell'utente sul contenuto: owner | assignee | none */
export function getPedParticipantRole(
  item: { ownerId: string; assignedToUserId?: string | null },
  userId: string
): 'owner' | 'assignee' | 'none' {
  if (userId === item.ownerId) return 'owner'
  if (item.assignedToUserId && userId === item.assignedToUserId) return 'assignee'
  return 'none'
}

export function canTogglePersonalCompletion(
  item: { ownerId: string; assignedToUserId?: string | null; kind: string },
  userId: string
): boolean {
  const role = getPedParticipantRole(item, userId)
  if (role === 'none') return false
  if (!isDelegatedContent(item)) {
    // Single-check: owner or self-assignee can toggle
    return role === 'owner' || role === 'assignee'
  }
  return role === 'owner' || role === 'assignee'
}

/** Conta 0–2 check completati per contenuto delegato. */
export function getDualCompletionProgress(item: PedCompletionFields): {
  doneCount: number
  total: number
} {
  if (!isDelegatedContent(item)) {
    return { doneCount: isGloballyCompleted(item) ? 1 : 0, total: 1 }
  }
  let doneCount = 0
  if (getOwnerCompletedFlag(item)) doneCount++
  if (getAssigneeCompletedFlag(item)) doneCount++
  return { doneCount, total: 2 }
}

/**
 * Etichetta da mostrare nel PED di un soggetto (vista personale).
 * Se il soggetto ha completato la propria parte → FATTO (anche se il globale è ancora TODO).
 * Lo stato persistito globale resta indipendente (isGloballyCompleted).
 */
export function getDisplayLabelForSubject(item: PedCompletionFields, subjectUserId: string): PedLabel {
  if (isPersonallyCompleted(item, subjectUserId)) return DONE_LABEL
  if (isDelegatedContent(item)) {
    const effective = getEffectiveLabel(item)
    if (effective === DONE_LABEL) return DEFAULT_LABEL
    return effective
  }
  const effective = getEffectiveLabel(item)
  return effective === DONE_LABEL ? DEFAULT_LABEL : effective
}

/**
 * Colori chip card PED.
 * Con `subjectUserId`: verde se quel soggetto ha completato la propria parte;
 * altrimenti colore dell'etichetta editoriale aperta (giallo/rosso/blu).
 * Senza soggetto (vista globale cliente): colori dallo stato/label condiviso.
 * Non muta i campi persistiti.
 */
export function getChipStyleForSubject(
  item: PedCompletionFields,
  subjectUserId: string | null | undefined
): { backgroundColor: string; color: string } {
  if (!subjectUserId) {
    return PED_LABEL_CHIP_STYLE[getEffectiveLabel(item)]
  }
  return PED_LABEL_CHIP_STYLE[getDisplayLabelForSubject(item, subjectUserId)]
}

/** Derivazione status/label aggregati da applicare al record. */
export function deriveAggregateStatusLabel(
  item: PedCompletionFields,
  opts?: { preferredOpenLabel?: PedLabel | null }
): { status: 'TODO' | 'DONE'; label: PedLabel } {
  if (isDelegatedContent(item)) {
    const both = getOwnerCompletedFlag(item) && getAssigneeCompletedFlag(item)
    if (both) return { status: 'DONE', label: DONE_LABEL }
    const preferred = opts?.preferredOpenLabel
    const current = getEffectiveLabel(item)
    const openLabel =
      preferred && preferred !== DONE_LABEL
        ? preferred
        : current === DONE_LABEL
          ? DEFAULT_LABEL
          : current
    return { status: 'TODO', label: openLabel }
  }
  // Non-delegato: se ownerCompleted è esplicito, ha precedenza sul vecchio status DONE
  // (evita che una riapertura con ownerCompleted=false resti DONE via fallback legacy).
  const done = getOwnerCompletedFlag(item)
  if (done) return { status: 'DONE', label: DONE_LABEL }
  const preferred = opts?.preferredOpenLabel
  const current = getEffectiveLabel(item)
  const openLabel =
    preferred && preferred !== DONE_LABEL
      ? preferred
      : current === DONE_LABEL
        ? DEFAULT_LABEL
        : current
  return { status: 'TODO', label: openLabel }
}

/**
 * Applica il toggle/set del completamento personale e restituisce i campi da scrivere.
 * Non usa userId dal client oltre all'identità autenticata passata dal server.
 */
export function applyPersonalCompletionChange(
  item: PedCompletionFields,
  actorUserId: string,
  done: boolean,
  now = new Date()
): {
  ownerCompleted: boolean
  assigneeCompleted: boolean
  ownerCompletedAt: Date | null
  assigneeCompletedAt: Date | null
  status: 'TODO' | 'DONE'
  label: PedLabel
} {
  const role = getPedParticipantRole(item, actorUserId)
  if (role === 'none') {
    throw new Error('Non autorizzato')
  }

  let ownerCompleted = getOwnerCompletedFlag(item)
  let assigneeCompleted = getAssigneeCompletedFlag(item)
  let ownerCompletedAt: Date | null =
    item.ownerCompleted && (item as { ownerCompletedAt?: Date | null }).ownerCompletedAt
      ? ((item as { ownerCompletedAt?: Date | null }).ownerCompletedAt ?? null)
      : ownerCompleted
        ? now
        : null
  let assigneeCompletedAt: Date | null =
    item.assigneeCompleted && (item as { assigneeCompletedAt?: Date | null }).assigneeCompletedAt
      ? ((item as { assigneeCompletedAt?: Date | null }).assigneeCompletedAt ?? null)
      : assigneeCompleted
        ? now
        : null

  // Preserve existing timestamps if provided on item
  const existingOwnerAt = (item as { ownerCompletedAt?: Date | null }).ownerCompletedAt
  const existingAssigneeAt = (item as { assigneeCompletedAt?: Date | null }).assigneeCompletedAt
  if (existingOwnerAt !== undefined) ownerCompletedAt = existingOwnerAt ?? null
  if (existingAssigneeAt !== undefined) assigneeCompletedAt = existingAssigneeAt ?? null

  if (!isDelegatedContent(item)) {
    ownerCompleted = done
    ownerCompletedAt = done ? ownerCompletedAt ?? now : null
    assigneeCompleted = false
    assigneeCompletedAt = null
  } else if (role === 'owner') {
    ownerCompleted = done
    ownerCompletedAt = done ? ownerCompletedAt ?? now : null
  } else {
    assigneeCompleted = done
    assigneeCompletedAt = done ? assigneeCompletedAt ?? now : null
  }

  const next: PedCompletionFields = {
    ...item,
    ownerCompleted,
    assigneeCompleted,
  }
  const preferredOpen =
    !done && getEffectiveLabel(item) !== DONE_LABEL ? getEffectiveLabel(item) : DEFAULT_LABEL
  const aggregate = deriveAggregateStatusLabel(next, { preferredOpenLabel: preferredOpen })

  return {
    ownerCompleted,
    assigneeCompleted,
    ownerCompletedAt: ownerCompleted ? ownerCompletedAt ?? now : null,
    assigneeCompletedAt: assigneeCompleted ? assigneeCompletedAt ?? now : null,
    status: aggregate.status,
    label: aggregate.label,
  }
}

/** Inizializza i flag al create in base a label/status e delega. */
export function initialCompletionOnCreate(params: {
  kind: string
  ownerId: string
  assignedToUserId: string | null
  label: string
  status: string
  now?: Date
}): {
  ownerCompleted: boolean
  assigneeCompleted: boolean
  ownerCompletedAt: Date | null
  assigneeCompletedAt: Date | null
  status: string
  label: string
} {
  const now = params.now ?? new Date()
  const done = params.status === 'DONE' || params.label === DONE_LABEL
  const delegated = isDelegatedContent({
    kind: params.kind,
    ownerId: params.ownerId,
    assignedToUserId: params.assignedToUserId,
  })
  if (delegated) {
    // Il creatore può confermare solo la propria parte; il delegato parte sempre da fare.
    // Globale DONE solo dopo la conferma effettiva del delegato (mai in create).
    return {
      ownerCompleted: done,
      assigneeCompleted: false,
      ownerCompletedAt: done ? now : null,
      assigneeCompletedAt: null,
      status: 'TODO',
      label: done ? DEFAULT_LABEL : params.label === DONE_LABEL ? DEFAULT_LABEL : params.label,
    }
  }
  return {
    ownerCompleted: done,
    assigneeCompleted: false,
    ownerCompletedAt: done ? now : null,
    assigneeCompletedAt: null,
    status: done ? 'DONE' : params.status,
    label: done ? DONE_LABEL : params.label,
  }
}

/**
 * Politica cambio/rimozione/nuova delega (assegnatario).
 * Conserva ownerCompleted; resetta assigneeCompleted sul nuovo delegato.
 */
export function completionAfterAssigneeChange(
  item: PedCompletionFields,
  nextAssignedToUserId: string | null
): {
  assignedToUserId: string | null
  ownerCompleted: boolean
  assigneeCompleted: boolean
  ownerCompletedAt: Date | null
  assigneeCompletedAt: Date | null
  status: 'TODO' | 'DONE'
  label: PedLabel
} {
  const prevAssignee = item.assignedToUserId ?? null
  const nextAssignee = nextAssignedToUserId ?? null

  // Assegnatario invariato: non resettare check né timestamp
  if (prevAssignee === nextAssignee) {
    const ownerCompleted = getOwnerCompletedFlag(item)
    const assigneeCompleted = getAssigneeCompletedFlag(item)
    const agg = deriveAggregateStatusLabel({
      ...item,
      assignedToUserId: nextAssignee,
      ownerCompleted,
      assigneeCompleted,
    })
    return {
      assignedToUserId: nextAssignee,
      ownerCompleted,
      assigneeCompleted,
      ownerCompletedAt: (item.ownerCompletedAt ?? null) as Date | null,
      assigneeCompletedAt: (item.assigneeCompletedAt ?? null) as Date | null,
      status: agg.status,
      label: agg.label,
    }
  }

  const ownerCompleted = getOwnerCompletedFlag(item)
  const ownerCompletedAt =
    (item as { ownerCompletedAt?: Date | null }).ownerCompletedAt ?? (ownerCompleted ? new Date() : null)

  const nextDelegated = isDelegatedContent({
    kind: item.kind,
    ownerId: item.ownerId,
    assignedToUserId: nextAssignedToUserId,
  })

  if (!nextDelegated) {
    // Rimozione delega / self-assign: singolo check owner
    const next: PedCompletionFields = {
      ...item,
      assignedToUserId: nextAssignedToUserId,
      ownerCompleted,
      assigneeCompleted: false,
    }
    const agg = deriveAggregateStatusLabel(next)
    return {
      assignedToUserId: nextAssignedToUserId,
      ownerCompleted,
      assigneeCompleted: false,
      ownerCompletedAt: ownerCompleted ? ownerCompletedAt : null,
      assigneeCompletedAt: null,
      status: agg.status,
      label: agg.label,
    }
  }

  // Nuova o diversa delega: non trasferire il check del precedente delegato
  const next: PedCompletionFields = {
    ...item,
    assignedToUserId: nextAssignedToUserId,
    ownerCompleted,
    assigneeCompleted: false,
  }
  const agg = deriveAggregateStatusLabel(next)
  return {
    assignedToUserId: nextAssignedToUserId,
    ownerCompleted,
    assigneeCompleted: false,
    ownerCompletedAt: ownerCompleted ? ownerCompletedAt : null,
    assigneeCompletedAt: null,
    status: agg.status,
    label: agg.label,
  }
}

/** Nome breve per checkbox (primo token) se univoco; altrimenti nome completo. */
export function displayNameForDualCheck(
  name: string,
  otherName: string | null | undefined
): string {
  const first = name.trim().split(/\s+/)[0] || name
  const otherFirst = (otherName ?? '').trim().split(/\s+/)[0] || ''
  if (otherFirst && first.toLowerCase() === otherFirst.toLowerCase()) {
    return name.trim()
  }
  return first
}
