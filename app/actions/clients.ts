'use server'

import { revalidatePath, revalidateTag, unstable_cache } from 'next/cache'
import { getCurrentUser, canWrite } from '@/lib/auth-dev'
import { prisma } from '@/lib/prisma'
import { clientSchema } from '@/lib/validations'
import { syncClientPrimaryOwner } from '@/lib/client-assignees'

const normalizeNameForDuplicate = (name: string) =>
  name.trim().toLowerCase().replace(/\s+/g, ' ')

function bustClientCaches(clientId?: string) {
  revalidatePath('/clients')
  revalidatePath('/ped')
  revalidatePath('/works')
  if (clientId) {
    revalidatePath(`/clients/${clientId}`)
    revalidateTag(`client-${clientId}`)
  }
  revalidateTag('clients')
}

export async function createClient(data: unknown) {
  const user = await getCurrentUser()
  if (!user || !canWrite(user)) {
    console.warn('[createClient] 401: user=', !!user, 'canWrite=', user ? canWrite(user) : false)
    throw new Error('Non autorizzato')
  }

  const validated = clientSchema.parse(data)
  const normalizedName = normalizeNameForDuplicate(validated.name)
  const existing = await prisma.client.findMany({ select: { name: true } })
  const isDuplicate = existing.some(
    (c) => normalizeNameForDuplicate(c.name) === normalizedName
  )
  if (isDuplicate) throw new Error('Cliente già esistente con questo nome')

  const ownerUserId = validated.assignedToUserId || null
  if (ownerUserId) {
    const owner = await prisma.user.findFirst({ where: { id: ownerUserId, isActive: true } })
    if (!owner) throw new Error('Assegnatario non valido')
  }

  const client = await prisma.$transaction(async (tx) => {
    const created = await tx.client.create({
      data: {
        name: validated.name.trim(),
        contactName: validated.contactName?.trim() || null,
        email: validated.email?.trim() || null,
        phone: validated.phone?.trim() || null,
        notes: validated.notes?.trim() || null,
        websiteUrl: validated.websiteUrl === '' ? null : validated.websiteUrl,
        industryCategory: validated.industryCategory?.trim() || null,
        assignedToUserId: null,
        metaBusinessSuiteUrl: validated.metaBusinessSuiteUrl === '' ? null : validated.metaBusinessSuiteUrl,
        gestioneInserzioniUrl: validated.gestioneInserzioniUrl === '' ? null : validated.gestioneInserzioniUrl,
      },
    })
    await syncClientPrimaryOwner(tx, created.id, ownerUserId)
    return tx.client.findUniqueOrThrow({ where: { id: created.id } })
  })

  bustClientCaches(client.id)
  return { success: true, client }
}

export async function updateClient(id: string, data: unknown) {
  const user = await getCurrentUser()
  if (!user || !canWrite(user)) {
    console.warn('[updateClient] 401: clientId=', id, 'user=', !!user)
    throw new Error('Non autorizzato')
  }

  const validated = clientSchema.parse(data)
  const ownerUserId = validated.assignedToUserId || null
  if (ownerUserId) {
    const owner = await prisma.user.findFirst({ where: { id: ownerUserId, isActive: true } })
    if (!owner) throw new Error('Assegnatario non valido')
  }

  const client = await prisma.$transaction(async (tx) => {
    await tx.client.update({
      where: { id },
      data: {
        name: validated.name.trim(),
        contactName: validated.contactName?.trim() || null,
        email: validated.email?.trim() || null,
        phone: validated.phone?.trim() || null,
        notes: validated.notes?.trim() || null,
        websiteUrl: validated.websiteUrl === '' ? null : validated.websiteUrl,
        industryCategory: validated.industryCategory?.trim() || null,
        metaBusinessSuiteUrl: validated.metaBusinessSuiteUrl === '' ? null : validated.metaBusinessSuiteUrl,
        gestioneInserzioniUrl: validated.gestioneInserzioniUrl === '' ? null : validated.gestioneInserzioniUrl,
      },
    })
    // Sempre sincronizza OWNER ↔ assignedToUserId (anche null = nessun assegnatario)
    await syncClientPrimaryOwner(tx, id, ownerUserId)
    return tx.client.findUniqueOrThrow({ where: { id } })
  })

  bustClientCaches(id)
  return { success: true, client }
}

export async function deleteClient(id: string) {
  const user = await getCurrentUser()
  if (!user || !canWrite(user)) throw new Error('Non autorizzato')

  await prisma.client.delete({
    where: { id },
  })

  revalidatePath('/clients')
  return { success: true }
}

/** Query completa (richiede migration con assignees, websiteUrl, industryCategory). */
async function getClientFull(id: string) {
  return prisma.client.findUnique({
    where: { id },
    include: {
      assignedTo: true,
      assignees: { include: { user: true } },
      clientCategories: { include: { category: true } },
      works: {
        include: { category: true, assignedTo: true },
        orderBy: { createdAt: 'desc' },
      },
      // Evitiamo selezione "completa" di Preventivo (che include `prospectName`)
      // per restare compatibili anche quando la migrazione non è presente sul DB.
      preventivi: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          title: true,
          type: true,
          status: true,
          createdAt: true,
          filePath: true,
          items: {
            select: { id: true, description: true, quantity: true, unitPrice: true },
          },
        },
      },
    },
  })
}

/** Query compatibile con DB senza migration (no assignees, no websiteUrl/industryCategory). */
async function getClientLegacy(id: string) {
  return prisma.client.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      contactName: true,
      email: true,
      phone: true,
      notes: true,
      assignedToUserId: true,
      metaBusinessSuiteUrl: true,
      gestioneInserzioniUrl: true,
      createdAt: true,
      updatedAt: true,
      assignedTo: true,
      clientCategories: { include: { category: true } },
      works: {
        include: { category: true, assignedTo: true },
        orderBy: { createdAt: 'desc' },
      },
      // Legacy: selezione esplicita per escludere `prospectName` (compatibile DB non migrato).
      preventivi: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          title: true,
          type: true,
          status: true,
          createdAt: true,
          filePath: true,
          items: {
            select: { id: true, description: true, quantity: true, unitPrice: true },
          },
        },
      },
    },
  }).then((row) => row ? { ...row, assignees: [] as { userId: string; role: string; user: { id: string; name: string; email: string } }[], websiteUrl: null as string | null, industryCategory: null as string | null } : null)
}

export async function getClient(id: string) {
  const user = await getCurrentUser()
  if (!user) throw new Error('Non autorizzato')

  return unstable_cache(
    async () => {
      try {
        const full = await getClientFull(id)
        return full ?? null
      } catch (err) {
        console.warn('[getClient] Full query failed (migration may be missing), falling back to legacy:', err instanceof Error ? err.message : err)
        return getClientLegacy(id)
      }
    },
    ['client', id],
    { revalidate: 60, tags: [`client-${id}`, 'clients'] }
  )()
}

/**
 * Se il cliente non ha ancora un responsabile, assegna l'utente come OWNER
 * (es. quando aggiunge il cliente al PED). Non sovrascrive una scelta manuale già presente.
 */
export async function ensureClientAssigneeIfNone(clientId: string, userId: string): Promise<void> {
  const client = await prisma.client.findUnique({
    where: { id: clientId },
    include: { assignees: true },
  })
  if (!client) return
  // Scelta manuale già presente sul FK → non toccare
  if (client.assignedToUserId) return
  // OWNER già presente → allinea solo il FK se manca
  const existingOwner = client.assignees.find((a) => a.role === 'OWNER')
  if (existingOwner) {
    if (!client.assignedToUserId) {
      await prisma.$transaction(async (tx) => {
        await syncClientPrimaryOwner(tx, clientId, existingOwner.userId)
      })
      bustClientCaches(clientId)
    }
    return
  }
  if (client.assignees.length > 0) return

  await prisma.$transaction(async (tx) => {
    await syncClientPrimaryOwner(tx, clientId, userId)
  })
  bustClientCaches(clientId)
}

/** Overview percentuale completamento lavori per categoria (mese corrente). */
export async function getClientCategoryOverview(
  clientId: string,
  year: number,
  month: number
): Promise<{ categoryId: string; categoryName: string; completed: number; total: number }[]> {
  const user = await getCurrentUser()
  if (!user) return []

  try {
    const start = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0))
    const end = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999))

    const works = await prisma.work.findMany({
      where: {
        clientId,
        updatedAt: { gte: start, lte: end },
      },
      select: { categoryId: true, status: true },
    })

    const categories = await prisma.category.findMany({ orderBy: { name: 'asc' } })
    return categories.map((cat) => {
      const inCat = works.filter((w) => w.categoryId === cat.id)
      const total = inCat.length
      const completed = inCat.filter((w) => w.status === 'DONE').length
      return { categoryId: cat.id, categoryName: cat.name, completed, total }
    })
  } catch (err) {
    console.warn('[getClientCategoryOverview] Query failed:', err instanceof Error ? err.message : err)
    return []
  }
}

