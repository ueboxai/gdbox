import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetRetitleStateForTest, type ExcerptMessage } from './sessionRetitle'
import {
  isRuleEchoTitle,
  repairRuleEchoTitles,
  TITLE_REPAIR_DONE_KEY,
  type TitleRepairDeps
} from './sessionTitleRepair'

const generateSessionTitleFromExcerpt = vi.hoisted(() => vi.fn())
vi.mock('../api/ai', () => ({ aiAPI: { generateSessionTitleFromExcerpt } }))

describe('isRuleEchoTitle', () => {
  it.each([
    '对话标题生成规则',
    '对话标题生成规范',
    '生成对话标题',
    'Chat Title Generation Rules',
    'Title generator'
  ])('认出「%s」', (title) => {
    expect(isRuleEchoTitle(title)).toBe(true)
  })

  it.each(['Skill', '资产命名规范检查', '标题栏颜色', '导入 FBX', 'Title screen UI', ''])(
    '不认「%s」',
    (title) => {
      expect(isRuleEchoTitle(title)).toBe(false)
    }
  )
})

describe('repairRuleEchoTitles', () => {
  const messages: Record<string, ExcerptMessage[]> = {
    a: [{ role: 'user', content: '帮我写一个打开背包的 Skill，按 I 键触发' }],
    b: [{ role: 'user', content: '材质球怎么是白的' }],
    c: [{ role: 'user', content: '导入 FBX' }]
  }

  function setup(titles: Record<string, string>): {
    store: Record<string, string>
    storage: Map<string, string>
    deps: TitleRepairDeps
  } {
    const store = { ...titles }
    const storage = new Map<string, string>()
    const deps: TitleRepairDeps = {
      sessions: () => Object.entries(store).map(([id, title]) => ({ id, title })),
      getMessages: (id: string) => messages[id] ?? [],
      getTitle: (id: string) => store[id],
      applyTitle: (id: string, title: string) => {
        store[id] = title
      },
      storage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value)
      }
    }
    return { store, storage, deps }
  }

  beforeEach(() => {
    resetRetitleStateForTest()
    generateSessionTitleFromExcerpt.mockReset()
  })

  it('只重起错标题那几条，正常标题不碰', async () => {
    generateSessionTitleFromExcerpt.mockResolvedValue('背包 Skill')
    const { store, deps } = setup({ a: '对话标题生成规则', c: '导入 FBX' })

    await expect(repairRuleEchoTitles(deps)).resolves.toBe(1)
    expect(store).toEqual({ a: '背包 Skill', c: '导入 FBX' })
    expect(generateSessionTitleFromExcerpt).toHaveBeenCalledTimes(1)
  })

  it('模型起不了名时退回截断的第一个提问', async () => {
    generateSessionTitleFromExcerpt.mockRejectedValue(new Error('没配模型'))
    const { store, deps } = setup({ b: '对话标题生成规范' })

    await repairRuleEchoTitles(deps)
    expect(store.b).toBe('材质球怎么是白的')
  })

  it('扫过一次就不再扫', async () => {
    generateSessionTitleFromExcerpt.mockResolvedValue('背包 Skill')
    const { storage, deps } = setup({ a: '对话标题生成规则' })

    await repairRuleEchoTitles(deps)
    expect(storage.has(TITLE_REPAIR_DONE_KEY)).toBe(true)
    generateSessionTitleFromExcerpt.mockClear()
    await expect(repairRuleEchoTitles(deps)).resolves.toBe(0)
    expect(generateSessionTitleFromExcerpt).not.toHaveBeenCalled()
  })
})
