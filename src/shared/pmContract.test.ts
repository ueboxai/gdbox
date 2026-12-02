import { describe, expect, it } from 'vitest'

import {
  blockedBeforeStart,
  blockedStage,
  deliverySignedOff,
  waitingOnClient,
  type PmBrief,
  type PmContract,
  type PmReport
} from './pmContract'

function brief(overrides: Partial<PmBrief> = {}): PmBrief {
  return {
    version: 1,
    createdAt: 1,
    status: 'confirmed',
    sources: ['用户原话'],
    commitments: ['竞技场波次射击', '回放上一轮的操作'],
    outOfScope: [],
    protectedPaths: ['/Game/Characters'],
    stages: [
      { index: 1, title: '竞技场', deliverable: '能打一轮', signoff: true },
      { index: 2, title: '回放', deliverable: '回放角色出现', signoff: false },
      { index: 3, title: '交付', deliverable: '打包', signoff: false }
    ],
    assumptions: [],
    decisions: [],
    changes: [],
    changeAffectsStages: [],
    ...overrides
  }
}

function report(overrides: Partial<PmReport> = {}): PmReport {
  return {
    id: 'r1',
    stage: 1,
    final: false,
    createdAt: 2,
    status: 'open',
    done: ['竞技场'],
    howToCheck: '运行 L_Arena',
    knownIssues: [],
    decisions: [],
    evidence: ['shot.png'],
    checklist: [],
    ...overrides
  }
}

describe('确认单闸门', () => {
  it('没有确认单、或者确认单待确认时，不能招人派活', () => {
    expect(blockedBeforeStart({ briefs: [], reports: [] })).toContain('pm_brief')
    const pending: PmContract = { briefs: [brief({ status: 'pending' })], reports: [] }
    expect(blockedBeforeStart(pending)).toContain('第 1 版还没确认')
    expect(blockedStage(pending, 1)).toContain('第 1 版还没确认')
  })

  it('确认后第一个阶段可以派', () => {
    expect(blockedStage({ briefs: [brief()], reports: [] }, 1)).toBeNull()
  })

  it('确认单上没有的阶段被拒，并列出现有阶段', () => {
    expect(blockedStage({ briefs: [brief()], reports: [] }, 9)).toContain('1「竞技场」')
  })

  it('没回答的决定只卡它影响的阶段', () => {
    const contract: PmContract = {
      briefs: [
        brief({
          decisions: [
            {
              id: 'd1',
              question: '回放角色会被打死吗',
              options: ['会', '不会'],
              affectsStages: [2]
            }
          ]
        })
      ],
      reports: []
    }
    expect(blockedStage(contract, 1)).toBeNull()
    expect(blockedStage(contract, 2)).toContain('回放角色会被打死吗')
  })

  it('签字点没确认，后面的阶段不能开工；确认后放行', () => {
    const waiting: PmContract = { briefs: [brief()], reports: [report()] }
    expect(blockedStage(waiting, 2)).toContain('签字点')
    const confirmed: PmContract = { briefs: [brief()], reports: [report({ status: 'confirmed' })] }
    expect(blockedStage(confirmed, 2)).toBeNull()
  })

  it('待确认的新版只卡它改到的阶段，其余照旧按生效那版走', () => {
    const contract: PmContract = {
      briefs: [
        brief({ stages: brief().stages.map((s) => ({ ...s, signoff: false })) }),
        brief({ version: 2, status: 'pending', changeAffectsStages: [3] })
      ],
      reports: []
    }
    expect(blockedStage(contract, 2)).toBeNull()
    expect(blockedStage(contract, 3)).toContain('第 2 版改到了阶段 3')
  })
})

describe('等甲方的事', () => {
  it('列出待确认的确认单、没答的决定、签字点和交付', () => {
    const items = waitingOnClient({
      briefs: [
        brief({
          decisions: [
            { id: 'd1', question: '视角', options: ['俯视', '第三人称'], affectsStages: [2] }
          ]
        })
      ],
      reports: [report(), report({ id: 'r2', stage: 3, final: true })]
    })
    expect(items.map((i) => i.kind)).toEqual(['decision', 'signoff', 'delivery'])
    expect(items[1].blockedStages).toEqual([2, 3])
  })

  it('不是签字点的阶段成果不算在等', () => {
    const items = waitingOnClient({
      briefs: [brief()],
      reports: [report({ stage: 2 })]
    })
    expect(items).toEqual([])
  })

  it('签收之后算做完', () => {
    const contract: PmContract = {
      briefs: [brief()],
      reports: [report({ stage: 3, final: true, status: 'signedOff' })]
    }
    expect(deliverySignedOff(contract)).toBe(true)
  })
})
