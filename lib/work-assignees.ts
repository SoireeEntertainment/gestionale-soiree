/**
 * Contratto assegnazioni Work (primary legacy + WorkAssignee).
 *
 * assigneeUserIds omesso  → preserva le relazioni esistenti
 * assigneeUserIds = []    → rimuove tutte le assegnazioni
 * assigneeUserIds = [...] → sincronizza esattamente quell'insieme
 *
 * Quando la lista è esplicita, assignedToUserId NON può reintrodurre
 * un utente appena rimosso: il primario deve appartenere all'insieme.
 */

export function uniqueAssigneeIds(ids: Array<string | null | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
}

/** Unione deduplicata primario + WorkAssignee (compatibilità legacy). */
export function unionWorkAssigneeIds(
  primaryId: string | null | undefined,
  assigneeUserIds: Array<string | null | undefined>
): string[] {
  return uniqueAssigneeIds([primaryId, ...assigneeUserIds])
}

/**
 * Sceglie l'assegnatario principale in modo deterministico.
 * 1) precedente primario se ancora selezionato
 * 2) preferred (es. legacy assignedToUserId) se ancora selezionato
 * 3) primo della lista
 */
export function pickPrimaryAssigneeId(input: {
  nextIds: string[]
  previousPrimaryId?: string | null
  preferredPrimaryId?: string | null
}): string | null {
  const next = uniqueAssigneeIds(input.nextIds)
  if (next.length === 0) return null
  if (input.previousPrimaryId && next.includes(input.previousPrimaryId)) {
    return input.previousPrimaryId
  }
  if (input.preferredPrimaryId && next.includes(input.preferredPrimaryId)) {
    return input.preferredPrimaryId
  }
  return next[0] ?? null
}

/** Filtro Prisma: lavori assegnati all'utente (primario O relazione). */
export function workAssignedToUserWhere(userId: string): {
  OR: Array<{ assignedToUserId: string } | { assignees: { some: { userId: string } } }>
} {
  return {
    OR: [{ assignedToUserId: userId }, { assignees: { some: { userId } } }],
  }
}

export type ResolveWorkAssigneeUpdateInput = {
  currentPrimaryId: string | null
  currentAssigneeIds: string[]
  /** undefined = preserva; array (anche vuoto) = sync esatto */
  assigneeUserIds?: string[]
  /**
   * Legacy single field.
   * - Con lista esplicita: usato solo come preferenza primaria se presente nella lista.
   * - Senza lista: se valorizzato e assente dall'insieme, viene aggiunto;
   *   se null esplicito non svuota i co-assegnatari (usa assigneeUserIds: []).
   */
  assignedToUserId?: string | null
  assignedToUserIdProvided?: boolean
}

export type ResolveWorkAssigneeUpdateResult = {
  nextIds: string[]
  nextPrimaryId: string | null
  changed: boolean
  newlyAddedIds: string[]
  removedIds: string[]
}

/**
 * Calcola il prossimo insieme di assegnatari e il primario.
 * Pura: nessun accesso DB.
 */
export function resolveWorkAssigneeUpdate(
  input: ResolveWorkAssigneeUpdateInput
): ResolveWorkAssigneeUpdateResult {
  const currentIds = unionWorkAssigneeIds(input.currentPrimaryId, input.currentAssigneeIds)
  const currentSet = new Set(currentIds)

  let nextIds: string[]

  if (input.assigneeUserIds !== undefined) {
    nextIds = uniqueAssigneeIds(input.assigneeUserIds)
  } else {
    nextIds = [...currentIds]
    if (input.assignedToUserIdProvided) {
      if (input.assignedToUserId) {
        if (!nextIds.includes(input.assignedToUserId)) {
          nextIds = uniqueAssigneeIds([...nextIds, input.assignedToUserId])
        }
      }
      // assignedToUserId null senza lista esplicita: non svuota i co-assegnatari
    }
  }

  const preferred =
    input.assignedToUserIdProvided && input.assignedToUserId
      ? input.assignedToUserId
      : input.currentPrimaryId

  const nextPrimaryId = pickPrimaryAssigneeId({
    nextIds,
    previousPrimaryId: input.currentPrimaryId,
    preferredPrimaryId: preferred,
  })

  const nextSet = new Set(nextIds)
  const newlyAddedIds = nextIds.filter((id) => !currentSet.has(id))
  const removedIds = currentIds.filter((id) => !nextSet.has(id))
  const changed =
    newlyAddedIds.length > 0 ||
    removedIds.length > 0 ||
    nextPrimaryId !== (input.currentPrimaryId ?? null)

  return { nextIds, nextPrimaryId, changed, newlyAddedIds, removedIds }
}

export type WorkAssigneeTx = {
  workAssignee: {
    findMany: (args: any) => Promise<Array<{ id: string; userId: string }>>
    createMany: (args: any) => Promise<unknown>
    deleteMany: (args: any) => Promise<unknown>
  }
  work: {
    update: (args: any) => Promise<unknown>
  }
  user: {
    findMany: (args: any) => Promise<Array<{ id: string; isActive: boolean }>>
  }
}

/**
 * Aggiornamento differenziale WorkAssignee + sync assignedToUserId.
 * Preserva relazioni già valide; non cancella/ricrea tutto.
 */
export async function syncWorkAssigneesInTransaction(
  tx: WorkAssigneeTx,
  workId: string,
  nextUserIds: string[],
  options: {
    previousPrimaryId?: string | null
    preferredPrimaryId?: string | null
    /** Se true, nuovi ID devono riferirsi a utenti attivi. Storici inattivi già presenti sono ok. */
    validateActiveForNew?: boolean
    existingUserIds?: string[]
  } = {}
): Promise<{ nextIds: string[]; nextPrimaryId: string | null; added: string[]; removed: string[] }> {
  const nextIds = uniqueAssigneeIds(nextUserIds)
  const existing = await tx.workAssignee.findMany({
    where: { workId },
    select: { id: true, userId: true },
  })
  const existingIds = uniqueAssigneeIds([
    ...(options.existingUserIds ?? []),
    ...existing.map((e) => e.userId),
  ])
  const existingSet = new Set(existing.map((e) => e.userId))
  const nextSet = new Set(nextIds)

  const toAdd = nextIds.filter((id) => !existingSet.has(id))
  const toRemove = existing.filter((e) => !nextSet.has(e.userId)).map((e) => e.userId)

  if (options.validateActiveForNew !== false && toAdd.length > 0) {
    const users = await tx.user.findMany({
      where: { id: { in: toAdd } },
      select: { id: true, isActive: true },
    })
    const byId = new Map(users.map((u) => [u.id, u]))
    for (const id of toAdd) {
      const u = byId.get(id)
      if (!u) throw new Error(`Utente assegnatario non trovato: ${id}`)
      if (!u.isActive) throw new Error(`Utente assegnatario non attivo: ${id}`)
    }
  }

  if (toRemove.length > 0) {
    await tx.workAssignee.deleteMany({
      where: { workId, userId: { in: toRemove } },
    })
  }
  if (toAdd.length > 0) {
    await tx.workAssignee.createMany({
      data: toAdd.map((userId) => ({ workId, userId, role: 'ASSIGNEE' })),
      skipDuplicates: true,
    })
  }

  const nextPrimaryId = pickPrimaryAssigneeId({
    nextIds,
    previousPrimaryId: options.previousPrimaryId,
    preferredPrimaryId: options.preferredPrimaryId,
  })

  await tx.work.update({
    where: { id: workId },
    data: { assignedToUserId: nextPrimaryId },
  })

  return {
    nextIds,
    nextPrimaryId,
    added: toAdd,
    removed: existingIds.filter((id) => !nextSet.has(id)),
  }
}

export function formatAssignees(assignees: { id: string; name: string }[]): string {
  if (assignees.length === 0) return 'Non assegnato'
  if (assignees.length === 1) return assignees[0].name
  return `${assignees[0].name} +${assignees.length - 1}`
}

export function assigneeInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
}
