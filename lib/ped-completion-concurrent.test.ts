/**
 * Test di concorrenza reali su PostgreSQL isolato.
 * Richiede DATABASE_URL puntata a un DB di test (non Production).
 *
 *   DATABASE_URL="postgresql://gestionale:gestionale@localhost:5432/gestionale_test_conc" \
 *     npx prisma migrate deploy && npm run test:ped:concurrent
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it, before, after } from 'node:test'
import { PrismaClient } from '@prisma/client'
import { setPedItemPersonalCompletionAtomic } from './ped-completion-service'

const url = process.env.DATABASE_URL ?? ''
const isPostgres = url.startsWith('postgresql://') || url.startsWith('postgres://')
const looksLocal =
  url.includes('localhost') ||
  url.includes('127.0.0.1') ||
  url.includes('gestionale_test')

const run = isPostgres && looksLocal

describe('PED dual completion concurrency (PostgreSQL)', { skip: !run }, () => {
  const prisma = new PrismaClient()
  let ownerId = ''
  let assigneeId = ''
  let clientId = ''
  let itemId = ''

  before(async () => {
    const suffix = randomUUID().slice(0, 8)
    const owner = await prisma.user.create({
      data: {
        name: `Owner Conc ${suffix}`,
        email: `owner-conc-${suffix}@test.local`,
        role: 'ADMIN',
        isActive: true,
      },
    })
    const assignee = await prisma.user.create({
      data: {
        name: `Assignee Conc ${suffix}`,
        email: `assignee-conc-${suffix}@test.local`,
        role: 'ADMIN',
        isActive: true,
      },
    })
    const client = await prisma.client.create({
      data: {
        name: `Client Conc ${suffix}`,
        assignedToUserId: owner.id,
      },
    })
    ownerId = owner.id
    assigneeId = assignee.id
    clientId = client.id
  })

  after(async () => {
    if (itemId) await prisma.pedItem.deleteMany({ where: { id: itemId } }).catch(() => {})
    if (clientId) await prisma.client.deleteMany({ where: { id: clientId } }).catch(() => {})
    if (ownerId) await prisma.user.deleteMany({ where: { id: { in: [ownerId, assigneeId] } } }).catch(() => {})
    await prisma.$disconnect()
  })

  it('owner e delegato aggiornano in parallelo → entrambi i check true e DONE', async () => {
    const item = await prisma.pedItem.create({
      data: {
        ownerId,
        assignedToUserId: assigneeId,
        clientId,
        date: new Date('2026-12-15T00:00:00.000Z'),
        kind: 'CONTENT',
        type: 'REEL',
        title: 'Concurrent dual check',
        priority: 'MEDIUM',
        label: 'DA_FARE',
        status: 'TODO',
        ownerCompleted: false,
        assigneeCompleted: false,
      },
    })
    itemId = item.id

    const [r1, r2] = await Promise.all([
      setPedItemPersonalCompletionAtomic(prisma, {
        itemId,
        actorUserId: ownerId,
        done: true,
        skipShootingSync: true,
      }),
      setPedItemPersonalCompletionAtomic(prisma, {
        itemId,
        actorUserId: assigneeId,
        done: true,
        skipShootingSync: true,
      }),
    ])

    assert.equal(r1.ok, true)
    assert.equal(r2.ok, true)

    const final = await prisma.pedItem.findUniqueOrThrow({ where: { id: itemId } })
    assert.equal(final.ownerCompleted, true)
    assert.equal(final.assigneeCompleted, true)
    assert.equal(final.status, 'DONE')
    assert.equal(final.label, 'FATTO')
  })

  it('completamento e riapertura concorrenti: stato coerente con last writer locked', async () => {
    await prisma.pedItem.update({
      where: { id: itemId },
      data: {
        ownerCompleted: false,
        assigneeCompleted: false,
        status: 'TODO',
        label: 'DA_FARE',
      },
    })

    // Owner completa; subito dopo (in parallelo) riapre — entrambi devono finire in modo atomico
    const [a, b] = await Promise.all([
      setPedItemPersonalCompletionAtomic(prisma, {
        itemId,
        actorUserId: ownerId,
        done: true,
        skipShootingSync: true,
      }),
      setPedItemPersonalCompletionAtomic(prisma, {
        itemId,
        actorUserId: assigneeId,
        done: true,
        skipShootingSync: true,
      }),
    ])
    assert.equal(a.ok && b.ok, true)

    // Riapertura owner in parallelo a set idempotente assignee already true
    const [reopen, idem] = await Promise.all([
      setPedItemPersonalCompletionAtomic(prisma, {
        itemId,
        actorUserId: ownerId,
        done: false,
        skipShootingSync: true,
      }),
      setPedItemPersonalCompletionAtomic(prisma, {
        itemId,
        actorUserId: assigneeId,
        done: true,
        skipShootingSync: true,
      }),
    ])
    assert.equal(reopen.ok, true)
    assert.equal(idem.ok, true)

    const final = await prisma.pedItem.findUniqueOrThrow({ where: { id: itemId } })
    assert.equal(final.ownerCompleted, false)
    assert.equal(final.assigneeCompleted, true)
    assert.equal(final.status, 'TODO')
    assert.notEqual(final.label, 'FATTO')
  })

  it('set ripetuto con stesso valore è idempotente', async () => {
    await prisma.pedItem.update({
      where: { id: itemId },
      data: {
        ownerCompleted: true,
        assigneeCompleted: false,
        status: 'TODO',
        label: 'DA_FARE',
        ownerCompletedAt: new Date('2026-06-01T00:00:00.000Z'),
      },
    })
    const before = await prisma.pedItem.findUniqueOrThrow({ where: { id: itemId } })
    const r = await setPedItemPersonalCompletionAtomic(prisma, {
      itemId,
      actorUserId: ownerId,
      done: true,
      skipShootingSync: true,
    })
    assert.equal(r.ok, true)
    const after = await prisma.pedItem.findUniqueOrThrow({ where: { id: itemId } })
    assert.equal(after.ownerCompleted, true)
    assert.equal(
      after.ownerCompletedAt?.toISOString(),
      before.ownerCompletedAt?.toISOString()
    )
  })

  it('estraneo non autorizzato', async () => {
    const stranger = await prisma.user.create({
      data: {
        name: 'Stranger',
        email: `stranger-${randomUUID().slice(0, 8)}@test.local`,
        role: 'ADMIN',
        isActive: true,
      },
    })
    const r = await setPedItemPersonalCompletionAtomic(prisma, {
      itemId,
      actorUserId: stranger.id,
      done: true,
      skipShootingSync: true,
    })
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.error, /autorizzato/i)
    await prisma.user.delete({ where: { id: stranger.id } })
  })
})
