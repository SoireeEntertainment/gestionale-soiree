import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  applyPersonalCompletionChange,
  completionAfterAssigneeChange,
  deriveAggregateStatusLabel,
  displayNameForDualCheck,
  getChipStyleForSubject,
  getDisplayLabelForSubject,
  getDualCompletionProgress,
  initialCompletionOnCreate,
  isDelegatedContent,
  isGloballyCompleted,
  isPersonallyCompleted,
} from './ped-dual-completion'
import { PED_LABEL_CHIP_STYLE } from './pedLabels'

const owner = 'owner-1'
const assignee = 'assignee-1'
const stranger = 'stranger-1'

function delegatedBase(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'CONTENT',
    ownerId: owner,
    assignedToUserId: assignee,
    status: 'TODO',
    label: 'DA_FARE',
    ownerCompleted: false,
    assigneeCompleted: false,
    ...overrides,
  }
}

describe('isDelegatedContent', () => {
  it('solo CONTENT con assignee diverso da owner', () => {
    assert.equal(
      isDelegatedContent({ kind: 'CONTENT', ownerId: owner, assignedToUserId: assignee }),
      true
    )
    assert.equal(
      isDelegatedContent({ kind: 'CONTENT', ownerId: owner, assignedToUserId: owner }),
      false
    )
    assert.equal(
      isDelegatedContent({ kind: 'CONTENT', ownerId: owner, assignedToUserId: null }),
      false
    )
    assert.equal(
      isDelegatedContent({ kind: 'WORK_TASK', ownerId: owner, assignedToUserId: assignee }),
      false
    )
  })
})

describe('completamento personale e globale', () => {
  it('delegato completa per primo → globale ancora TODO', () => {
    const after = applyPersonalCompletionChange(delegatedBase(), assignee, true)
    assert.equal(after.assigneeCompleted, true)
    assert.equal(after.ownerCompleted, false)
    assert.equal(after.status, 'TODO')
    assert.notEqual(after.label, 'FATTO')
    assert.equal(
      isPersonallyCompleted({ ...delegatedBase(), ...after }, assignee),
      true
    )
    assert.equal(isPersonallyCompleted({ ...delegatedBase(), ...after }, owner), false)
    assert.equal(isGloballyCompleted({ ...delegatedBase(), ...after }), false)
  })

  it('owner completa per primo → globale ancora TODO', () => {
    const after = applyPersonalCompletionChange(delegatedBase(), owner, true)
    assert.equal(after.ownerCompleted, true)
    assert.equal(after.assigneeCompleted, false)
    assert.equal(after.status, 'TODO')
  })

  it('entrambi completano → DONE/FATTO', () => {
    const mid = applyPersonalCompletionChange(delegatedBase(), assignee, true)
    const both = applyPersonalCompletionChange(
      { ...delegatedBase(), ...mid },
      owner,
      true
    )
    assert.equal(both.status, 'DONE')
    assert.equal(both.label, 'FATTO')
    assert.equal(isGloballyCompleted({ ...delegatedBase(), ...both }), true)
  })

  it('riapertura di una sola parte torna a TODO', () => {
    const both = {
      ...delegatedBase(),
      ownerCompleted: true,
      assigneeCompleted: true,
      status: 'DONE',
      label: 'FATTO',
    }
    const reopened = applyPersonalCompletionChange(both, assignee, false)
    assert.equal(reopened.assigneeCompleted, false)
    assert.equal(reopened.ownerCompleted, true)
    assert.equal(reopened.status, 'TODO')
    assert.notEqual(reopened.label, 'FATTO')
  })

  it('estraneo non può modificare', () => {
    assert.throws(() => applyPersonalCompletionChange(delegatedBase(), stranger, true))
  })

  it('contenuto non delegato: singolo check', () => {
    const item = {
      kind: 'CONTENT',
      ownerId: owner,
      assignedToUserId: owner,
      status: 'TODO',
      label: 'DA_FARE',
      ownerCompleted: false,
      assigneeCompleted: false,
    }
    const after = applyPersonalCompletionChange(item, owner, true)
    assert.equal(after.status, 'DONE')
    assert.equal(after.label, 'FATTO')
    assert.equal(after.ownerCompleted, true)
    assert.equal(after.assigneeCompleted, false)
    assert.equal(getDualCompletionProgress(item).total, 1)
  })
})

describe('cambio / rimozione / nuova delega', () => {
  it('cambio delegato resetta solo assigneeCompleted', () => {
    const item = {
      ...delegatedBase(),
      ownerCompleted: true,
      assigneeCompleted: true,
      status: 'DONE',
      label: 'FATTO',
    }
    const next = completionAfterAssigneeChange(item, 'assignee-2')
    assert.equal(next.ownerCompleted, true)
    assert.equal(next.assigneeCompleted, false)
    assert.equal(next.status, 'TODO')
    assert.equal(next.assignedToUserId, 'assignee-2')
  })

  it('rimozione delega: singolo check owner', () => {
    const item = {
      ...delegatedBase(),
      ownerCompleted: true,
      assigneeCompleted: false,
      status: 'TODO',
      label: 'DA_FARE',
    }
    const next = completionAfterAssigneeChange(item, null)
    assert.equal(next.assigneeCompleted, false)
    assert.equal(next.status, 'DONE')
    assert.equal(next.label, 'FATTO')
  })

  it('nuova delega su non-delegato DONE: owner resta fatto, assignee da fare', () => {
    const item = {
      kind: 'CONTENT',
      ownerId: owner,
      assignedToUserId: owner,
      status: 'DONE',
      label: 'FATTO',
      ownerCompleted: true,
      assigneeCompleted: false,
    }
    const next = completionAfterAssigneeChange(item, assignee)
    assert.equal(next.ownerCompleted, true)
    assert.equal(next.assigneeCompleted, false)
    assert.equal(next.status, 'TODO')
  })
})

describe('duplicazione / create', () => {
  it('duplicato nasce senza check', () => {
    const init = initialCompletionOnCreate({
      kind: 'CONTENT',
      ownerId: owner,
      assignedToUserId: owner,
      label: 'DA_FARE',
      status: 'TODO',
    })
    assert.equal(init.ownerCompleted, false)
    assert.equal(init.assigneeCompleted, false)
    assert.equal(init.status, 'TODO')
  })

  it('contenuto delegato creato con label FATTO: solo owner check, globale TODO', () => {
    const init = initialCompletionOnCreate({
      kind: 'CONTENT',
      ownerId: owner,
      assignedToUserId: assignee,
      label: 'FATTO',
      status: 'DONE',
    })
    assert.equal(init.ownerCompleted, true)
    assert.equal(init.assigneeCompleted, false)
    assert.equal(init.status, 'TODO')
    assert.notEqual(init.label, 'FATTO')
  })
})

describe('riapertura non-delegato già DONE', () => {
  it('ownerCompleted=false ha precedenza su status DONE legacy', () => {
    const after = applyPersonalCompletionChange(
      {
        kind: 'CONTENT',
        ownerId: owner,
        assignedToUserId: null,
        status: 'DONE',
        label: 'FATTO',
        ownerCompleted: true,
        assigneeCompleted: false,
      },
      owner,
      false
    )
    assert.equal(after.ownerCompleted, false)
    assert.equal(after.status, 'TODO')
    assert.equal(after.label, 'DA_FARE')
  })

  it('WORK_TASK riapertura analoga', () => {
    const after = applyPersonalCompletionChange(
      {
        kind: 'WORK_TASK',
        ownerId: owner,
        assignedToUserId: null,
        status: 'DONE',
        label: 'FATTO',
        ownerCompleted: true,
        assigneeCompleted: false,
      },
      owner,
      false
    )
    assert.equal(after.status, 'TODO')
    assert.equal(after.ownerCompleted, false)
  })
})

describe('assignee invariato conserva check', () => {
  it('stesso assignedToUserId non resetta assigneeCompleted', () => {
    const item = {
      ...delegatedBase(),
      ownerCompleted: true,
      assigneeCompleted: true,
      status: 'DONE' as const,
      label: 'FATTO',
      ownerCompletedAt: new Date('2026-01-01'),
      assigneeCompletedAt: new Date('2026-01-02'),
    }
    const next = completionAfterAssigneeChange(item, assignee)
    assert.equal(next.ownerCompleted, true)
    assert.equal(next.assigneeCompleted, true)
    assert.equal(next.status, 'DONE')
    assert.equal(next.label, 'FATTO')
  })
})

describe('getDisplayLabelForSubject', () => {
  it('mostra FATTO personale anche se globale ancora TODO', () => {
    const item = {
      ...delegatedBase(),
      ownerCompleted: false,
      assigneeCompleted: true,
      status: 'TODO',
      label: 'DA_FARE',
    }
    assert.equal(getDisplayLabelForSubject(item, assignee), 'FATTO')
    assert.equal(getDisplayLabelForSubject(item, owner), 'DA_FARE')
  })
})

describe('getChipStyleForSubject — colori personali', () => {
  it('entrambi false → giallo per entrambi i soggetti', () => {
    const item = delegatedBase()
    assert.equal(
      getChipStyleForSubject(item, owner).backgroundColor,
      PED_LABEL_CHIP_STYLE.DA_FARE.backgroundColor
    )
    assert.equal(
      getChipStyleForSubject(item, assignee).backgroundColor,
      PED_LABEL_CHIP_STYLE.DA_FARE.backgroundColor
    )
  })

  it('solo delegato completato → verde per delegato, giallo per owner', () => {
    const item = { ...delegatedBase(), assigneeCompleted: true }
    assert.equal(
      getChipStyleForSubject(item, assignee).backgroundColor,
      PED_LABEL_CHIP_STYLE.FATTO.backgroundColor
    )
    assert.equal(
      getChipStyleForSubject(item, owner).backgroundColor,
      PED_LABEL_CHIP_STYLE.DA_FARE.backgroundColor
    )
  })

  it('solo owner completato → verde per owner, giallo per delegato', () => {
    const item = { ...delegatedBase(), ownerCompleted: true }
    assert.equal(
      getChipStyleForSubject(item, owner).backgroundColor,
      PED_LABEL_CHIP_STYLE.FATTO.backgroundColor
    )
    assert.equal(
      getChipStyleForSubject(item, assignee).backgroundColor,
      PED_LABEL_CHIP_STYLE.DA_FARE.backgroundColor
    )
  })

  it('entrambi completati → verde per entrambi', () => {
    const item = {
      ...delegatedBase(),
      ownerCompleted: true,
      assigneeCompleted: true,
      status: 'DONE',
      label: 'FATTO',
    }
    assert.equal(
      getChipStyleForSubject(item, owner).backgroundColor,
      PED_LABEL_CHIP_STYLE.FATTO.backgroundColor
    )
    assert.equal(
      getChipStyleForSubject(item, assignee).backgroundColor,
      PED_LABEL_CHIP_STYLE.FATTO.backgroundColor
    )
  })

  it('riapertura di una sola parte: colori divergono di nuovo', () => {
    const both = {
      ...delegatedBase(),
      ownerCompleted: true,
      assigneeCompleted: true,
      status: 'DONE',
      label: 'FATTO',
    }
    const after = applyPersonalCompletionChange(both, assignee, false)
    const item = { ...delegatedBase(), ...after }
    assert.equal(
      getChipStyleForSubject(item, owner).backgroundColor,
      PED_LABEL_CHIP_STYLE.FATTO.backgroundColor
    )
    assert.equal(
      getChipStyleForSubject(item, assignee).backgroundColor,
      PED_LABEL_CHIP_STYLE.DA_FARE.backgroundColor
    )
  })

  it('label rosse/blu aperte preservate se soggetto non ha completato', () => {
    const red = { ...delegatedBase(), label: 'IN_APPROVAZIONE' }
    assert.equal(
      getChipStyleForSubject(red, owner).backgroundColor,
      PED_LABEL_CHIP_STYLE.IN_APPROVAZIONE.backgroundColor
    )
    const blue = { ...delegatedBase(), label: 'PRONTO_NON_PUBBLICATO' }
    assert.equal(
      getChipStyleForSubject(blue, assignee).backgroundColor,
      PED_LABEL_CHIP_STYLE.PRONTO_NON_PUBBLICATO.backgroundColor
    )
  })

  it('non-delegato: verde solo se fatto, altrimenti etichetta', () => {
    const open = {
      kind: 'CONTENT',
      ownerId: owner,
      assignedToUserId: null,
      status: 'TODO',
      label: 'DA_FARE',
      ownerCompleted: false,
      assigneeCompleted: false,
    }
    assert.equal(
      getChipStyleForSubject(open, owner).backgroundColor,
      PED_LABEL_CHIP_STYLE.DA_FARE.backgroundColor
    )
    const done = { ...open, ownerCompleted: true, status: 'DONE', label: 'FATTO' }
    assert.equal(
      getChipStyleForSubject(done, owner).backgroundColor,
      PED_LABEL_CHIP_STYLE.FATTO.backgroundColor
    )
  })

  it('vista globale (subject null) usa label condivisa', () => {
    const item = {
      ...delegatedBase(),
      ownerCompleted: true,
      assigneeCompleted: false,
      status: 'TODO',
      label: 'DA_FARE',
    }
    assert.equal(
      getChipStyleForSubject(item, null).backgroundColor,
      PED_LABEL_CHIP_STYLE.DA_FARE.backgroundColor
    )
  })
})

describe('display names', () => {
  it('usa nome completo in caso di omonimia sul primo token', () => {
    assert.equal(displayNameForDualCheck('Davide Piccolo', 'Davide Rossi'), 'Davide Piccolo')
    assert.equal(displayNameForDualCheck('Daniele Mirante', 'Davide Piccolo'), 'Daniele')
  })
})

describe('deriveAggregateStatusLabel', () => {
  it('non eleva a FATTO con un solo check', () => {
    const agg = deriveAggregateStatusLabel({
      ...delegatedBase(),
      ownerCompleted: true,
      assigneeCompleted: false,
      status: 'TODO',
      label: 'PRONTO_NON_PUBBLICATO',
    })
    assert.equal(agg.status, 'TODO')
    assert.equal(agg.label, 'PRONTO_NON_PUBBLICATO')
  })
})
