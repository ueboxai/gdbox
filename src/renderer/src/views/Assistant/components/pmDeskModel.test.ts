import { describe, expect, it } from 'vitest'

import type { PmBrief, PmContract, PmReport } from '@core/shared/pmContract'
import { orderedOptions, pmDeskCards } from './pmDeskModel'

const brief = (overrides: Partial<PmBrief> = {}): PmBrief => ({
  version: 1,
  createdAt: 1,
  status: 'confirmed',
  sources: [],
  commitments: ['竞技场'],
  outOfScope: [],
  protectedPaths: [],
  stages: [
    { index: 1, title: '竞技场', deliverable: '能打一轮', signoff: true },
    { index: 2, title: '交付', deliverable: '打包', signoff: false }
  ],
  assumptions: [],
  decisions: [],
  changes: [],
  changeAffectsStages: [],
  ...overrides
})

const report = (overrides: Partial<PmReport> = {}): PmReport => ({
  id: 'r1',
  stage: 1,
  final: false,
  createdAt: 2,
  status: 'open',
  done: [],
  howToCheck: '',
  knownIssues: [],
  decisions: [],
  evidence: [],
  checklist: [],
  ...overrides
})

describe('pmDeskCards', () => {
  it('待确认的确认单单独一张，里面的决定不另开卡片', () => {
    const cards = pmDeskCards({
      briefs: [
        brief({
          status: 'pending',
          decisions: [{ id: 'd1', question: '视角', options: ['a', 'b'], affectsStages: [1] }]
        })
      ],
      reports: []
    })
    expect(cards.map((c) => c.kind)).toEqual(['brief'])
  })

  it('生效确认单里没答的决定、没回应的成果、交付各一张；回应过的不画', () => {
    const contract: PmContract = {
      briefs: [
        brief({
          decisions: [
            { id: 'd1', question: '视角', options: ['a', 'b'], affectsStages: [1] },
            { id: 'd2', question: '颜色', options: ['a', 'b'], affectsStages: [1], answer: 'a' }
          ]
        })
      ],
      reports: [
        report(),
        report({ id: 'r2', stage: 2, final: true }),
        report({ id: 'r0', stage: 1, status: 'seen' })
      ]
    }
    const cards = pmDeskCards(contract)
    // 阶段 1 最新的那份已经回应过（r0 在后面），不画
    expect(cards.map((c) => c.kind)).toEqual(['decision', 'delivery'])
  })

  it('签字点的成果标出来', () => {
    const [card] = pmDeskCards({ briefs: [brief()], reports: [report()] })
    expect(card).toMatchObject({ kind: 'report', signoff: true })
  })
})

describe('orderedOptions', () => {
  it('推荐项排第一', () => {
    expect(
      orderedOptions({
        id: 'd1',
        question: 'q',
        options: ['不会', '会'],
        recommended: 1,
        affectsStages: []
      })
    ).toEqual([
      { text: '会', recommended: true },
      { text: '不会', recommended: false }
    ])
  })
})
