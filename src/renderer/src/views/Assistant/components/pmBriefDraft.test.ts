import { afterEach, describe, expect, it } from 'vitest'

import type { PmBrief } from '@core/shared/pmContract'
import {
  allDecided,
  clearPmBriefDraft,
  commitmentEdits,
  draftCommitments,
  editPmBriefDraft,
  moveProjectPath,
  pickedOption,
  readPmBriefDraft
} from './pmBriefDraft'

const brief = (overrides: Partial<PmBrief> = {}): PmBrief => ({
  version: 1,
  createdAt: 1,
  status: 'pending',
  sources: [],
  commitments: ['按钮在画面正中', '点一次分数 +1', '运行不报错'],
  outOfScope: [],
  protectedPaths: [],
  stages: [{ index: 1, title: '交付', deliverable: '能玩', signoff: false }],
  decisions: [
    {
      id: 'd1',
      question: '计时什么时候开始？',
      options: ['进入游戏就开始', '第一次点击时开始'],
      recommended: 0,
      affectsStages: [1]
    }
  ],
  changes: [],
  changeAffectsStages: [],
  ...overrides
})

afterEach(() => {
  clearPmBriefDraft('s', brief())
  clearPmBriefDraft('s', brief({ version: 2 }))
})

describe('确认单草稿', () => {
  it('读不建草稿；改了才有，按会话和版本分开', () => {
    const b = brief()
    expect(readPmBriefDraft('s', b)).toEqual({ answers: {}, custom: {} })
    editPmBriefDraft('s', b).answers.d1 = '第一次点击时开始'
    expect(readPmBriefDraft('s', b).answers.d1).toBe('第一次点击时开始')
    expect(readPmBriefDraft('s', brief({ version: 2 })).answers).toEqual({})
    expect(readPmBriefDraft('other', b).answers).toEqual({})
  })

  it('没选过按推荐项算；没有推荐项就是没选，不能开工', () => {
    const b = brief()
    const draft = readPmBriefDraft('s', b)
    expect(pickedOption(draft, b.decisions[0])).toBe('进入游戏就开始')
    expect(allDecided(draft, b)).toBe(true)

    const open = brief({
      decisions: [
        { id: 'd1', question: '视角', options: ['第一人称', '第三人称'], affectsStages: [1] }
      ]
    })
    expect(allDecided(readPmBriefDraft('s', open), open)).toBe(false)
    editPmBriefDraft('s', open).answers.d1 = '第三人称'
    expect(allDecided(readPmBriefDraft('s', open), open)).toBe(true)
  })

  it('改了几处 = 删掉的 + 新加或改写的；空行不算，顺序变了不算', () => {
    const b = brief()
    const draft = editPmBriefDraft('s', b)
    expect(commitmentEdits(draft, b)).toBe(0)
    draft.commitments = ['点一次分数 +1', '按钮在画面正中', '运行不报错', '  ']
    expect(commitmentEdits(draft, b)).toBe(0)
    draft.commitments = ['按钮在画面正中', '点一次分数 +2', '倒计时可见']
    // 改写一条算删一加一，删掉「运行不报错」、加「倒计时可见」
    expect(commitmentEdits(draft, b)).toBe(4)
    expect(draftCommitments(draft, b)).toEqual(draft.commitments)
  })

  it('改位置保留工程文件夹名，沿用新目录的分隔符', () => {
    expect(moveProjectPath('D:\\GodotProjects\\ClickRush', 'E:\\Games\\')).toBe(
      'E:\\Games\\ClickRush'
    )
    expect(moveProjectPath('/home/a/ClickRush', '/srv/games')).toBe('/srv/games/ClickRush')
  })
})
