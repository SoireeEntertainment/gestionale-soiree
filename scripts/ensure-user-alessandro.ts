/**
 * Inserisce Alessandro nel DB in modo idempotente e mirato.
 * Non modifica altri utenti, non elimina dati, non esegue il seed completo.
 *
 * Uso:
 *   DATABASE_URL="postgresql://..." npx tsx scripts/ensure-user-alessandro.ts
 *
 * clerkId resta null: al primo accesso Clerk lo collega via email verificata.
 */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

const TARGET = {
  name: 'Alessandro',
  email: 'alessandro@soiree.it',
  role: 'ADMIN' as const,
  isActive: true,
}

async function main() {
  const url = process.env.DATABASE_URL
  if (!url || (!url.startsWith('postgresql://') && !url.startsWith('postgres://'))) {
    console.error(
      'Imposta DATABASE_URL con URL PostgreSQL (es.: DATABASE_URL="postgresql://..." npx tsx scripts/ensure-user-alessandro.ts)'
    )
    process.exit(1)
  }

  const existing = await prisma.user.findMany({
    where: { email: { equals: TARGET.email, mode: 'insensitive' } },
    orderBy: { createdAt: 'asc' },
  })

  if (existing.length > 1) {
    console.error(
      `Trovati ${existing.length} account con email case-insensitive ${TARGET.email}. Non creo duplicati; risolvi manualmente.`
    )
    for (const u of existing) {
      console.error(`- id=${u.id} email=${u.email} role=${u.role} isActive=${u.isActive} clerkId=${u.clerkId ?? 'null'}`)
    }
    process.exit(1)
  }

  if (existing.length === 1) {
    const user = existing[0]
    const needsUpdate =
      user.email !== TARGET.email ||
      user.name !== TARGET.name ||
      user.role !== TARGET.role ||
      user.isActive !== TARGET.isActive

    if (!needsUpdate) {
      console.log('SKIP: Alessandro già presente e allineato')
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

    // Aggiorna solo i campi richiesti per Alessandro; non tocca clerkId né altri utenti.
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        email: TARGET.email,
        name: TARGET.name,
        role: TARGET.role,
        isActive: TARGET.isActive,
      },
    })
    console.log('UPDATED: Alessandro allineato (clerkId invariato)')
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

  const created = await prisma.user.create({
    data: {
      name: TARGET.name,
      email: TARGET.email,
      role: TARGET.role,
      isActive: TARGET.isActive,
      // clerkId omesso: collegamento automatico al primo login Clerk via email
    },
  })
  console.log('CREATED: Alessandro')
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
