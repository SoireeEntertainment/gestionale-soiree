/**
 * Servizio transazionale per il completamento personale PED.
 * Usa row lock (SELECT … FOR UPDATE) per evitare lost updates tra owner e delegato.
 */
import type { Prisma, PrismaClient } from '@prisma/client'
import {
  applyPersonalCompletionChange,
  canTogglePersonalCompletion,
  isPersonallyCompleted,
  type PedCompletionFields,
} from '@/lib/ped-dual-completion'
import {
  markShootingReelPublishedIfNeeded,
  syncLinkedShootingReelAfterPedStatusChange,
} from '@/lib/shooting-reel-sync'

type TxClient = Prisma.TransactionClient

export type PedItemLockedRow = {
  id: string
  ownerId: string
  assignedToUserId: string | null
  kind: string
  status: string
  label: string | null
  ownerCompleted: boolean
  assigneeCompleted: boolean
  ownerCompletedAt: Date | null
  assigneeCompletedAt: Date | null
  shootingReelId: string | null
}

export type SetPersonalCompletionResult =
  | {
      ok: true
      ownerCompleted: boolean
      assigneeCompleted: boolean
      status: string
      label: string
      previousPersonalDone: boolean
    }
  | {
      ok: false
      error: string
    }

async function lockPedItem(tx: TxClient, itemId: string): Promise<PedItemLockedRow | null> {
  const rows = await tx.$queryRaw<PedItemLockedRow[]>`
    SELECT
      id,
      "ownerId",
      "assignedToUserId",
      kind,
      status,
      label,
      "ownerCompleted",
      "assigneeCompleted",
      "ownerCompletedAt",
      "assigneeCompletedAt",
      "shootingReelId"
    FROM ped_items
    WHERE id = ${itemId}
    FOR UPDATE
  `
  return rows[0] ?? null
}

function toCompletionFields(row: PedItemLockedRow): PedCompletionFields {
  return {
    kind: row.kind,
    ownerId: row.ownerId,
    assignedToUserId: row.assignedToUserId,
    status: row.status,
    label: row.label,
    ownerCompleted: row.ownerCompleted,
    assigneeCompleted: row.assigneeCompleted,
    ownerCompletedAt: row.ownerCompletedAt,
    assigneeCompletedAt: row.assigneeCompletedAt,
  }
}

type InternalResult = SetPersonalCompletionResult & {
  shooting?: { id: string; status: string; label: string } | null
}

/**
 * Imposta in modo atomico e idempotente il check personale di `actorUserId`.
 * Aggiorna solo il flag pertinente; ricalcola status/label sullo stato locked.
 */
export async function setPedItemPersonalCompletionAtomic(
  db: PrismaClient | TxClient,
  params: {
    itemId: string
    actorUserId: string
    done: boolean
    /** Se true, salta la sync ShootingReel (utile in test o batch esterni). */
    skipShootingSync?: boolean
  }
): Promise<SetPersonalCompletionResult> {
  const run = async (tx: TxClient): Promise<InternalResult> => {
    const locked = await lockPedItem(tx, params.itemId)
    if (!locked) return { ok: false, error: 'Non trovato' }

    if (!canTogglePersonalCompletion(locked, params.actorUserId)) {
      return { ok: false, error: 'Non autorizzato' }
    }

    const fields = toCompletionFields(locked)
    const previousPersonalDone = isPersonallyCompleted(fields, params.actorUserId)

    // Idempotente: stesso valore → no-op (conserva timestamp e check altrui)
    if (previousPersonalDone === params.done) {
      return {
        ok: true,
        ownerCompleted: locked.ownerCompleted,
        assigneeCompleted: locked.assigneeCompleted,
        status: locked.status,
        label: locked.label ?? 'DA_FARE',
        previousPersonalDone,
        shooting: null,
      }
    }

    const patch = applyPersonalCompletionChange(fields, params.actorUserId, params.done)

    await tx.pedItem.update({
      where: { id: params.itemId },
      data: {
        ownerCompleted: patch.ownerCompleted,
        assigneeCompleted: patch.assigneeCompleted,
        ownerCompletedAt: patch.ownerCompletedAt,
        assigneeCompletedAt: patch.assigneeCompletedAt,
        status: patch.status,
        label: patch.label,
      },
    })

    return {
      ok: true,
      ownerCompleted: patch.ownerCompleted,
      assigneeCompleted: patch.assigneeCompleted,
      status: patch.status,
      label: patch.label,
      previousPersonalDone,
      shooting: locked.shootingReelId
        ? { id: locked.shootingReelId, status: patch.status, label: patch.label }
        : null,
    }
  }

  const isRoot = typeof (db as PrismaClient).$transaction === 'function'
  const result = isRoot
    ? await (db as PrismaClient).$transaction(async (tx) => run(tx), {
        isolationLevel: 'ReadCommitted',
        maxWait: 5000,
        timeout: 15000,
      })
    : await run(db as TxClient)

  if (!result.ok) return { ok: false, error: result.error }

  if (!params.skipShootingSync && result.shooting) {
    if (result.shooting.status === 'DONE' && result.shooting.label === 'FATTO') {
      await markShootingReelPublishedIfNeeded(result.shooting.id)
    } else {
      await syncLinkedShootingReelAfterPedStatusChange({
        pedItemId: params.itemId,
        newStatus: result.shooting.status,
        newLabel: result.shooting.label,
      })
    }
  }

  return {
    ok: true,
    ownerCompleted: result.ownerCompleted,
    assigneeCompleted: result.assigneeCompleted,
    status: result.status,
    label: result.label,
    previousPersonalDone: result.previousPersonalDone,
  }
}
