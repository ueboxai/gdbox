import { describe, expect, it } from 'vitest'
import { mergeChatSearch, splitAtMatch } from './chatSearchResults'
import type { ChatSearchSessionResult } from '../../../../shared/chatSearch'

const sessions = [
  { id: 'old', title: '角色跳跃', updatedAt: 1 },
  { id: 'new', title: '材质整理', updatedAt: 3 },
  { id: 'mid', title: '关卡', updatedAt: 2 }
]

const hit = (messageId: string): ChatSearchSessionResult['hits'][number] => ({
  messageId,
  role: 'user' as const,
  snippet: '跳跃',
  matchStart: 0,
  matchLength: 2
})

describe('mergeChatSearch', () => {
  it('正文命中和标题命中合并，按最近活动排，侧边栏没有的对话丢掉', () => {
    const groups = mergeChatSearch('跳跃', sessions, [
      { sid: 'new', hitCount: 1, hits: [hit('n1')] },
      { sid: 'gone', hitCount: 2, hits: [hit('g1')] }
    ])
    expect(groups.map((g) => [g.sid, g.titleMatch, g.hitCount])).toEqual([
      ['new', -1, 1],
      ['old', 2, 0]
    ])
  })

  it('标题匹配不分大小写，空关键词不出结果', () => {
    expect(mergeChatSearch('ab', [{ id: 'x', title: 'xAB', updatedAt: 0 }], [])[0].titleMatch).toBe(
      1
    )
    expect(mergeChatSearch('  ', sessions, [])).toEqual([])
  })
})

describe('splitAtMatch', () => {
  it('按命中位置切三截，没命中整段放前面', () => {
    expect(splitAtMatch('abcdef', 2, 2)).toEqual(['ab', 'cd', 'ef'])
    expect(splitAtMatch('abc', -1, 2)).toEqual(['abc', '', ''])
  })
})
