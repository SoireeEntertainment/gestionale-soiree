import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  pickPrimaryAssigneeId,
  resolveWorkAssigneeUpdate,
  unionWorkAssigneeIds,
  uniqueAssigneeIds,
} from './work-assignees'

describe('union / unique', () => {
  it('deduplica primario e WorkAssignee', () => {
    assert.deepEqual(unionWorkAssigneeIds('a', ['a', 'b', 'b', null]), ['a', 'b'])
    assert.deepEqual(uniqueAssigneeIds([null, '', 'x', 'x']), ['x'])
  })

  it('compatibilità legacy solo assignedToUserId', () => {
    assert.deepEqual(unionWorkAssigneeIds('legacy', []), ['legacy'])
  })
})

describe('pickPrimaryAssigneeId', () => {
  it('preserva primario se ancora selezionato', () => {
    assert.equal(
      pickPrimaryAssigneeId({
        nextIds: ['b', 'a', 'c'],
        previousPrimaryId: 'a',
        preferredPrimaryId: 'c',
      }),
      'a'
    )
  })

  it('promuove preferred se primario rimosso', () => {
    assert.equal(
      pickPrimaryAssigneeId({
        nextIds: ['b', 'c'],
        previousPrimaryId: 'a',
        preferredPrimaryId: 'c',
      }),
      'c'
    )
  })

  it('null se insieme vuoto', () => {
    assert.equal(pickPrimaryAssigneeId({ nextIds: [], previousPrimaryId: 'a' }), null)
  })
})

describe('resolveWorkAssigneeUpdate contratto', () => {
  it('omesso: preserva assegnazioni', () => {
    const r = resolveWorkAssigneeUpdate({
      currentPrimaryId: 'a',
      currentAssigneeIds: ['a', 'b'],
    })
    assert.deepEqual(new Set(r.nextIds), new Set(['a', 'b']))
    assert.equal(r.nextPrimaryId, 'a')
    assert.equal(r.changed, false)
  })

  it('[]: rimuove tutte', () => {
    const r = resolveWorkAssigneeUpdate({
      currentPrimaryId: 'a',
      currentAssigneeIds: ['a', 'b'],
      assigneeUserIds: [],
    })
    assert.deepEqual(r.nextIds, [])
    assert.equal(r.nextPrimaryId, null)
    assert.deepEqual(r.removedIds.sort(), ['a', 'b'])
  })

  it('lista esplicita: sync esatto e non reintroduce rimosso via assignedToUserId', () => {
    const r = resolveWorkAssigneeUpdate({
      currentPrimaryId: 'a',
      currentAssigneeIds: ['a', 'b', 'c'],
      assigneeUserIds: ['b', 'c'],
      assignedToUserId: 'a',
      assignedToUserIdProvided: true,
    })
    assert.deepEqual(new Set(r.nextIds), new Set(['b', 'c']))
    assert.ok(!r.nextIds.includes('a'))
    assert.equal(r.nextPrimaryId, 'b')
  })

  it('creazione con tre assegnatari', () => {
    const r = resolveWorkAssigneeUpdate({
      currentPrimaryId: null,
      currentAssigneeIds: [],
      assigneeUserIds: ['davide', 'daniele', 'alessandro'],
    })
    assert.deepEqual(r.nextIds, ['davide', 'daniele', 'alessandro'])
    assert.equal(r.nextPrimaryId, 'davide')
    assert.deepEqual(r.newlyAddedIds, ['davide', 'daniele', 'alessandro'])
  })

  it('aggiunta di un assegnatario', () => {
    const r = resolveWorkAssigneeUpdate({
      currentPrimaryId: 'davide',
      currentAssigneeIds: ['davide', 'daniele'],
      assigneeUserIds: ['davide', 'daniele', 'enrico'],
    })
    assert.deepEqual(r.newlyAddedIds, ['enrico'])
    assert.equal(r.nextPrimaryId, 'davide')
  })

  it('rimozione singolo co-assegnatario', () => {
    const r = resolveWorkAssigneeUpdate({
      currentPrimaryId: 'davide',
      currentAssigneeIds: ['davide', 'daniele', 'alessandro'],
      assigneeUserIds: ['davide', 'alessandro'],
    })
    assert.deepEqual(r.removedIds, ['daniele'])
    assert.equal(r.nextPrimaryId, 'davide')
  })

  it('rimozione primario con promozione coerente', () => {
    const r = resolveWorkAssigneeUpdate({
      currentPrimaryId: 'davide',
      currentAssigneeIds: ['davide', 'daniele', 'alessandro'],
      assigneeUserIds: ['daniele', 'alessandro'],
    })
    assert.equal(r.nextPrimaryId, 'daniele')
    assert.ok(!r.nextIds.includes('davide'))
  })

  it('modifica campi non-assignee: omesso non cambia', () => {
    const r = resolveWorkAssigneeUpdate({
      currentPrimaryId: 'a',
      currentAssigneeIds: ['a', 'b'],
      // assigneeUserIds omitted
    })
    assert.equal(r.changed, false)
  })

  it('legacy: solo assignedToUserId nuovo aggiunge senza svuotare', () => {
    const r = resolveWorkAssigneeUpdate({
      currentPrimaryId: 'a',
      currentAssigneeIds: ['a', 'b'],
      assignedToUserId: 'c',
      assignedToUserIdProvided: true,
    })
    assert.deepEqual(new Set(r.nextIds), new Set(['a', 'b', 'c']))
    assert.equal(r.nextPrimaryId, 'a')
  })
})
