/**
 * Allinea Alessandro Piccolo nel DB in modo idempotente e mirato.
 * Aggiorna esclusivamente il nome dell'account esistente (email case-insensitive).
 * Non modifica email, clerkId, ruolo, isActive, né altri utenti.
 * Non ripristina mai il vecchio nome "Alessandro".
 *
 * Uso:
 *   DATABASE_URL="postgresql://..." npx tsx scripts/ensure-user-alessandro.ts
 *   DATABASE_URL="postgresql://..." npx tsx scripts/ensure-user-alessandro.ts --update-only
 *
 * --update-only (consigliato in Production):
 *   - non crea account se assente
 *   - richiede ID = KNOWN_PRODUCTION_ID
 *   - fallisce se ID diverso o record mancante
 */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

const TARGET_EMAIL = 'alessandro@soiree.it'
const TARGET_NAME = 'Alessandro Piccolo'
/** ID noto in Production (verificato per email); usato solo come controllo, non per creare. */
const KNOWN_PRODUCTION_ID = 'cmxenalud0000dlwtpexg8jao'

async function main() {
  const updateOnly = process.argv.includes('--update-only')
  const url = process.env.DATABASE_URL
  if (!url || (!url.startsWith('postgresql://') && !url.startsWith('postgres://'))) {
    console.error(
      'Imposta DATABASE_URL con URL PostgreSQL (es.: DATABASE_URL="postgresql://..." npx tsx scripts/ensure-user-alessandro.ts)'
    )
    process.exit(1)
  }

  const existing = await prisma.user.findMany({
    where: { email: { equals: TARGET_EMAIL, mode: 'insensitive' } },
    orderBy: { createdAt: 'asc' },
  })

  if (existing.length > 1) {
    console.error(
      `Trovati ${existing.length} account con email case-insensitive ${TARGET_EMAIL}. Non creo duplicati; risolvi manualmente.`
    )
    for (const u of existing) {
      console.error(`- id=${u.id} email=${u.email} name=${u.name} role=${u.role} isActive=${u.isActive}`)
    }
    process.exit(1)
  }

  if (existing.length === 0) {
    if (updateOnly) {
      console.error(
        `UPDATE-ONLY: nessun account con email ${TARGET_EMAIL}. Interrompo senza creare.`
      )
      process.exit(1)
    }
    const created = await prisma.user.create({
      data: {
        name: TARGET_NAME,
        email: TARGET_EMAIL,
        role: 'ADMIN',
        isActive: true,
      },
    })
    console.log('CREATED: Alessandro Piccolo')
    console.log(
      JSON.stringify(
        {
          id: created.id,
          name: created.name,
          email: created.email,
          role: created.role,
          isActive: created.isActive,
          clerkId: created.clerkId,
        },
        null,
        2
      )
    )
    return
  }

  const user = existing[0]

  if (updateOnly && user.id !== KNOWN_PRODUCTION_ID) {
    console.error(
      `UPDATE-ONLY: ID effettivo ${user.id} ≠ ID atteso ${KNOWN_PRODUCTION_ID}. Interrompo.`
    )
    process.exit(1)
  }

  if (!updateOnly && user.id !== KNOWN_PRODUCTION_ID) {
    console.warn(
      `WARN: ID effettivo ${user.id} diverso dall'ID noto ${KNOWN_PRODUCTION_ID} (ok se ambiente non-Production).`
    )
  }

  console.log(
    'BEFORE:',
    JSON.stringify({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      isActive: user.isActive,
      clerkId: user.clerkId,
    })
  )

  if (user.name === TARGET_NAME) {
    console.log('SKIP: Alessandro Piccolo già allineato (solo nome verificato)')
    console.log(
      'AFTER:',
      JSON.stringify({
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        isActive: user.isActive,
        clerkId: user.clerkId,
      })
    )
    return
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { name: TARGET_NAME },
  })
  console.log('UPDATED: nome → Alessandro Piccolo (altri campi invariati)')
  console.log(
    'AFTER:',
    JSON.stringify({
      id: updated.id,
      name: updated.name,
      email: updated.email,
      role: updated.role,
      isActive: updated.isActive,
      clerkId: updated.clerkId,
    })
  )
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
