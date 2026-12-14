/**
 * Sincronizzazione unica assegnatario principale cliente ↔ ClientAssignee OWNER.
 * Fonte operativa del form: assignedToUserId (un solo responsabile).
 * ClientAssignee.OWNER deve coincidere con quel valore.
 */
import type { Prisma } from '@prisma/client'

export type ClientAssigneeTx = {
  clientAssignee: {
    findMany: (args: any) => Promise<Array<{ id: string; userId: string; role: string }>>
    create: (args: any) => Promise<unknown>
    update: (args: any) => Promise<unknown>
    delete: (args: any) => Promise<unknown>
    deleteMany: (args: any) => Promise<unknown>
  }
  client: {
    update: (args: any) => Promise<unknown>
  }
}

/**
 * Allinea assignedToUserId e l'unico OWNER in ClientAssignee.
 * - Preserva collaboratori ASSIGNEE non coinvolti.
 * - Se il nuovo owner era ASSIGNEE, lo promuove a OWNER.
 * - Rimuove i precedenti OWNER non più pertinenti (non li degrada automaticamente ad ASSIGNEE).
 */
export async function syncClientPrimaryOwner(
  tx: ClientAssigneeTx | Prisma.TransactionClient,
  clientId: string,
  ownerUserId: string | null
): Promise<void> {
  const assignees = await tx.clientAssignee.findMany({
    where: { clientId },
    select: { id: true, userId: true, role: true },
  })

  if (!ownerUserId) {
    const owners = assignees.filter((a) => a.role === 'OWNER')
    if (owners.length > 0) {
      await tx.clientAssignee.deleteMany({
        where: { clientId, role: 'OWNER' },
      })
    }
    await tx.client.update({
      where: { id: clientId },
      data: { assignedToUserId: null },
    })
    return
  }

  const existingForOwner = assignees.find((a) => a.userId === ownerUserId)
  const otherOwners = assignees.filter((a) => a.role === 'OWNER' && a.userId !== ownerUserId)

  for (const stale of otherOwners) {
    await tx.clientAssignee.delete({ where: { id: stale.id } })
  }

  if (existingForOwner) {
    if (existingForOwner.role !== 'OWNER') {
      await tx.clientAssignee.update({
        where: { id: existingForOwner.id },
        data: { role: 'OWNER' },
      })
    }
  } else {
    await tx.clientAssignee.create({
      data: { clientId, userId: ownerUserId, role: 'OWNER' },
    })
  }

  await tx.client.update({
    where: { id: clientId },
    data: { assignedToUserId: ownerUserId },
  })
}

export type ClientAssignmentAuditRow = {
  clientId: string
  clientName: string
  assignedToUserId: string | null
  assignedToName: string | null
  ownerUserIds: string[]
  ownerNames: string[]
  issue:
    | 'ok'
    | 'fk_vs_owner_mismatch'
    | 'fk_without_owner'
    | 'owner_without_fk'
    | 'multiple_owners'
    | 'inactive_user'
}

export function classifyClientAssignment(row: {
  id: string
  name: string
  assignedToUserId: string | null
  assignedTo: { id: string; name: string; isActive: boolean } | null
  assignees: Array<{ role: string; user: { id: string; name: string; isActive: boolean } }>
}): ClientAssignmentAuditRow {
  const owners = row.assignees.filter((a) => a.role === 'OWNER')
  const ownerUserIds = owners.map((o) => o.user.id)
  const ownerNames = owners.map((o) => o.user.name)
  const base: ClientAssignmentAuditRow = {
    clientId: row.id,
    clientName: row.name,
    assignedToUserId: row.assignedToUserId,
    assignedToName: row.assignedTo?.name ?? null,
    ownerUserIds,
    ownerNames,
    issue: 'ok',
  }

  if (owners.some((o) => !o.user.isActive) || (row.assignedTo && !row.assignedTo.isActive)) {
    return { ...base, issue: 'inactive_user' }
  }
  if (owners.length > 1) return { ...base, issue: 'multiple_owners' }
  if (row.assignedToUserId && owners.length === 0) return { ...base, issue: 'fk_without_owner' }
  if (!row.assignedToUserId && owners.length === 1) return { ...base, issue: 'owner_without_fk' }
  if (row.assignedToUserId && owners.length === 1 && owners[0].user.id !== row.assignedToUserId) {
    return { ...base, issue: 'fk_vs_owner_mismatch' }
  }
  return base
}
