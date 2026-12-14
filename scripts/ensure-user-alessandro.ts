/**
 * Allinea Alessandro Piccolo nel DB in modo idempotente e mirato.
 * Aggiorna esclusivamente il nome dell'account esistente (email case-insensitive).
 * Non modifica email, clerkId, ruolo, isActive, né altri utenti.
 * Non ripristina mai il vecchio nome "Alessandro".
 *
 * Uso:
 *   DATABASE_URL="postgresql://..." npx tsx scripts/ensure-user-alessandro.ts
 */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

const TARGET_EMAIL = 'alessandro@soiree.it'
const TARGET_NAME = 'Alessandro Piccolo'
/** ID noto in Production (verificato per email); usato solo come controllo, non per creare. */
const KNOWN_PRODUCTION_ID = 'cmxenalud0000dlwtpexg8jao'

async function main() {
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

  if (existing.length === 1) {
    const user = existing[0]
    if (user.id !== KNOWN_PRODUCTION_ID) {
      console.warn(
        `WARN: ID effettivo ${user.id} diverso dall'ID noto ${KNOWN_PRODUCTION_ID} (ok se ambiente non-Production).`
      )
    }

    if (user.name === TARGET_NAME) {
      console.log('SKIP: Alessandro Piccolo già allineato (solo nome verificato)')
      console.log(
        JSON.stringify(
          {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
            isActive: user.isActive,
            clerkId: user.clerkId,
          },
          null,
          2
        )
      )
      return
    }

    // Aggiorna esclusivamente il nome; non tocca email, ruolo, isActive, clerkId.
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { name: TARGET_NAME },
    })
    console.log('UPDATED: nome → Alessandro Piccolo (altri campi invariati)')
    console.log(
      JSON.stringify(
        {
          id: updated.id,
          name: updated.name,
          email: updated.email,
          role: updated.role,
          isActive: updated.isActive,
          clerkId: updated.clerkId,
        },
        null,
        2
      )
    )
    return
  }

  // Solo se assente: crea con nome completo (nuovi ambienti). Non inventa clerkId.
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
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
