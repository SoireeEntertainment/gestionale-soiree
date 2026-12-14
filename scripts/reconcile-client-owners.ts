/**
 * Audit + riconciliazione mirata assegnazioni clienti (assignedToUserId ↔ ClientAssignee OWNER).
 *
 * Default: dry-run (solo report).
 * --apply          applica fix inequibocabili (FK senza OWNER → crea OWNER; mismatch con FK affidabile)
 * --mirabowling    forza allineamento Mirabowling → Alessandro Piccolo (alessandro@soiree.it)
 *
 * Uso:
 *   DATABASE_URL="..." npx tsx scripts/reconcile-client-owners.ts
 *   DATABASE_URL="..." npx tsx scripts/reconcile-client-owners.ts --mirabowling --apply
 */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import { classifyClientAssignment, syncClientPrimaryOwner } from '../lib/client-assignees'

const prisma = new PrismaClient()

const ALESSANDRO_EMAIL = 'alessandro@soiree.it'
const MIRABOWLING_NAME = 'Mirabowling'

async function main() {
  const url = process.env.DATABASE_URL
  if (!url || (!url.startsWith('postgresql://') && !url.startsWith('postgres://'))) {
    console.error('Imposta DATABASE_URL PostgreSQL')
    process.exit(1)
  }

  const apply = process.argv.includes('--apply')
  const fixMirabowling = process.argv.includes('--mirabowling')

  const clients = await prisma.client.findMany({
    select: {
      id: true,
      name: true,
      assignedToUserId: true,
      assignedTo: { select: { id: true, name: true, isActive: true } },
      assignees: { select: { role: true, user: { select: { id: true, name: true, isActive: true } } } },
    },
    orderBy: { name: 'asc' },
  })

  const audit = clients.map(classifyClientAssignment)
  const issues = audit.filter((a) => a.issue !== 'ok')
  console.log(`Clienti totali: ${clients.length}`)
  console.log(`Incoerenze: ${issues.length}`)
  for (const row of issues) {
    console.log(
      JSON.stringify({
        issue: row.issue,
        clientId: row.clientId,
        clientName: row.clientName,
        assignedToUserId: row.assignedToUserId,
        assignedToName: row.assignedToName,
        ownerUserIds: row.ownerUserIds,
        ownerNames: row.ownerNames,
      })
    )
  }

  if (fixMirabowling) {
    const mira = clients.filter((c) => c.name.trim().toLowerCase() === MIRABOWLING_NAME.toLowerCase())
    if (mira.length !== 1) {
      console.error(`Mirabowling non univoco: trovati ${mira.length}`)
      process.exit(1)
    }
    const alessandro = await prisma.user.findFirst({
      where: { email: { equals: ALESSANDRO_EMAIL, mode: 'insensitive' } },
    })
    if (!alessandro) {
      console.error(`Utente ${ALESSANDRO_EMAIL} non trovato`)
      process.exit(1)
    }
    console.log('Mirabowling BEFORE:', {
      id: mira[0].id,
      assignedToUserId: mira[0].assignedToUserId,
      assignedTo: mira[0].assignedTo?.name,
      assignees: mira[0].assignees.map((a) => ({ role: a.role, name: a.user.name, id: a.user.id })),
    })
    if (apply) {
      await prisma.$transaction(async (tx) => {
        await syncClientPrimaryOwner(tx, mira[0].id, alessandro.id)
      })
      const after = await prisma.client.findUnique({
        where: { id: mira[0].id },
        include: {
          assignedTo: true,
          assignees: { include: { user: true } },
        },
      })
      console.log('Mirabowling AFTER:', {
        id: after?.id,
        assignedToUserId: after?.assignedToUserId,
        assignedTo: after?.assignedTo?.name,
        assignees: after?.assignees.map((a) => ({ role: a.role, name: a.user.name, id: a.user.id })),
      })
    } else {
      console.log('DRY-RUN: passa --apply per allineare Mirabowling → Alessandro Piccolo')
    }
  }

  if (apply && !fixMirabowling) {
    // Fix inequibocabili: FK senza OWNER → crea OWNER dal FK; OWNER senza FK → set FK
    let fixed = 0
    for (const row of issues) {
      if (row.issue === 'fk_without_owner' && row.assignedToUserId) {
        await prisma.$transaction(async (tx) => {
          await syncClientPrimaryOwner(tx, row.clientId, row.assignedToUserId)
        })
        fixed++
      } else if (row.issue === 'owner_without_fk' && row.ownerUserIds.length === 1) {
        await prisma.$transaction(async (tx) => {
          await syncClientPrimaryOwner(tx, row.clientId, row.ownerUserIds[0])
        })
        fixed++
      } else if (row.issue === 'fk_vs_owner_mismatch' && row.assignedToUserId) {
        // Preferisci il FK del form come fonte operativa
        await prisma.$transaction(async (tx) => {
          await syncClientPrimaryOwner(tx, row.clientId, row.assignedToUserId)
        })
        fixed++
      } else {
        console.log(`SKIP ambiguo: ${row.clientName} (${row.issue})`)
      }
    }
    console.log(`Fix applicati: ${fixed}`)
  } else if (!apply) {
    console.log('DRY-RUN completo. Usa --apply e/o --mirabowling per scrivere.')
  }
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
