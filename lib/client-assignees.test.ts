import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { classifyClientAssignment, syncClientPrimaryOwner } from './client-assignees'

describe('classifyClientAssignment', () => {
  it('rileva mismatch FK vs OWNER (caso Mirabowling)', () => {
    const row = classifyClientAssignment({
      id: 'c1',
      name: 'Mirabowling',
      assignedToUserId: 'alessandro',
      assignedTo: { id: 'alessandro', name: 'Alessandro Piccolo', isActive: true },
      assignees: [
        { role: 'OWNER', user: { id: 'alessia', name: 'Alessia Pilutzu', isActive: true } },
      ],
    })
    assert.equal(row.issue, 'fk_vs_owner_mismatch')
  })

  it('ok quando FK e OWNER coincidono', () => {
    const row = classifyClientAssignment({
      id: 'c1',
      name: 'Mirabowling',
      assignedToUserId: 'alessandro',
      assignedTo: { id: 'alessandro', name: 'Alessandro Piccolo', isActive: true },
      assignees: [
        { role: 'OWNER', user: { id: 'alessandro', name: 'Alessandro Piccolo', isActive: true } },
        { role: 'ASSIGNEE', user: { id: 'davide', name: 'Davide', isActive: true } },
      ],
    })
    assert.equal(row.issue, 'ok')
  })

  it('fk_without_owner / owner_without_fk / multiple_owners', () => {
    assert.equal(
      classifyClientAssignment({
        id: 'c',
        name: 'X',
        assignedToUserId: 'a',
        assignedTo: { id: 'a', name: 'A', isActive: true },
        assignees: [],
      }).issue,
      'fk_without_owner'
    )
    assert.equal(
      classifyClientAssignment({
        id: 'c',
        name: 'X',
        assignedToUserId: null,
        assignedTo: null,
        assignees: [{ role: 'OWNER', user: { id: 'a', name: 'A', isActive: true } }],
      }).issue,
      'owner_without_fk'
    )
    assert.equal(
      classifyClientAssignment({
        id: 'c',
        name: 'X',
        assignedToUserId: 'a',
        assignedTo: { id: 'a', name: 'A', isActive: true },
        assignees: [
          { role: 'OWNER', user: { id: 'a', name: 'A', isActive: true } },
          { role: 'OWNER', user: { id: 'b', name: 'B', isActive: true } },
        ],
      }).issue,
      'multiple_owners'
    )
  })
})

describe('syncClientPrimaryOwner (in-memory tx)', () => {
  function makeTx(initial: Array<{ id: string; userId: string; role: string }>) {
    const assignees = [...initial]
    let assignedToUserId: string | null = null
    const tx = {
      clientAssignee: {
        findMany: async () => assignees.map((a) => ({ ...a })),
        create: async ({ data }: any) => {
          assignees.push({ id: `new-${data.userId}`, userId: data.userId, role: data.role })
        },
        update: async ({ where, data }: any) => {
          const row = assignees.find((a) => a.id === where.id)
          if (row && data.role) row.role = data.role
        },
        delete: async ({ where }: any) => {
          const idx = assignees.findIndex((a) => a.id === where.id)
          if (idx >= 0) assignees.splice(idx, 1)
        },
        deleteMany: async ({ where }: any) => {
          for (let i = assignees.length - 1; i >= 0; i--) {
            if (where.role && assignees[i].role === where.role) assignees.splice(i, 1)
          }
        },
      },
      client: {
        update: async ({ data }: any) => {
          assignedToUserId = data.assignedToUserId
        },
      },
      _assignees: () => assignees,
      _fk: () => assignedToUserId,
    }
    return tx
  }

  it('crea OWNER e setta FK', async () => {
    const tx = makeTx([])
    await syncClientPrimaryOwner(tx as any, 'c1', 'alessandro')
    assert.equal(tx._fk(), 'alessandro')
    assert.equal(tx._assignees().length, 1)
    assert.equal(tx._assignees()[0].role, 'OWNER')
  })

  it('cambio OWNER rimuove precedente e promuove ASSIGNEE esistente', async () => {
    const tx = makeTx([
      { id: '1', userId: 'alessia', role: 'OWNER' },
      { id: '2', userId: 'alessandro', role: 'ASSIGNEE' },
      { id: '3', userId: 'davide', role: 'ASSIGNEE' },
    ])
    await syncClientPrimaryOwner(tx as any, 'c1', 'alessandro')
    assert.equal(tx._fk(), 'alessandro')
    const roles = Object.fromEntries(tx._assignees().map((a) => [a.userId, a.role]))
    assert.equal(roles.alessandro, 'OWNER')
    assert.equal(roles.davide, 'ASSIGNEE')
    assert.equal(roles.alessia, undefined)
  })

  it('null rimuove OWNER e azzera FK preservando ASSIGNEE', async () => {
    const tx = makeTx([
      { id: '1', userId: 'alessandro', role: 'OWNER' },
      { id: '2', userId: 'davide', role: 'ASSIGNEE' },
    ])
    await syncClientPrimaryOwner(tx as any, 'c1', null)
    assert.equal(tx._fk(), null)
    assert.deepEqual(
      tx._assignees().map((a) => a.userId),
      ['davide']
    )
  })
})
