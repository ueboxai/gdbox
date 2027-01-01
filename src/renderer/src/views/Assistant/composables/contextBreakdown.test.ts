import { describe, expect, it } from 'vitest'

import type { ContextComposition } from '@core/shared/contextComposition'
import { buildContextBreakdown, formatWindowPercent } from './contextBreakdown'

const composition: ContextComposition = {
  shares: {
    messages: 0.2,
    toolResults: 0.15,
    injected: 0.05,
    builtinTools: 0.5,
    system: 0.1
  },
  deferred: { builtin: 94000.4, mcp: 0 },
  lists: {
    builtin: [
      { category: 'blueprint', tools: 38, share: 0.3 },
      { category: 'material', tools: 27, share: 0.2 }
    ],
    mcp: [],
    skills: [{ name: 'uebox-hooks', share: 0.01 }],
    injected: [
      { key: 'knowledge', share: 0.04 },
      { key: 'hook', share: 0.01 }
    ]
  }
}

describe('buildContextBreakdown', () => {
  it('行的 token 数是比例乘总数，各行加起来等于「已使用」', () => {
    const view = buildContextBreakdown(
      { tokens: 200_000, contextWindow: 1_000_000, compactAt: 850_000 },
      composition
    )
    const sum = view.groups.reduce((total, g) => total + g.tokens, 0)
    expect(sum).toBe(200_000)
    expect(view.groups.map((g) => g.key)).toEqual(['dialog', 'fixed'])
    expect(view.groups[1].rows[0]).toEqual({ key: 'builtinTools', tokens: 100_000 })
  })

  it('组内按大小降序，占 0 的行不出现', () => {
    const view = buildContextBreakdown({ tokens: 100_000, contextWindow: 500_000 }, composition)
    expect(view.groups[0].rows.map((r) => r.key)).toEqual(['messages', 'toolResults', 'injected'])
    expect(view.groups.flatMap((g) => g.rows).some((r) => r.key === 'images')).toBe(false)
  })

  it('压缩缓冲区和可用空间按主进程报的压缩线算', () => {
    const view = buildContextBreakdown(
      { tokens: 100_000, contextWindow: 128_000, compactAt: 108_800 },
      composition
    )
    expect(view.buffer).toBe(19_200)
    expect(view.free).toBe(8_800)
  })

  it('没报压缩线时按 85%、最多 40 万退；超过压缩线时可用空间是 0', () => {
    const view = buildContextBreakdown({ tokens: 900_000, contextWindow: 1_000_000 }, undefined)
    expect(view.buffer).toBe(600_000)
    expect(view.free).toBe(0)
  })

  it('还没有比例数据时只给总数，不凑行', () => {
    const view = buildContextBreakdown({ tokens: 50_000, contextWindow: 1_000_000 }, undefined)
    expect(view.groups).toEqual([])
    expect(view.lists.builtin).toEqual([])
    expect(view.deferred).toEqual({ builtin: 0, mcp: 0 })
  })

  it('清单同样按比例乘总数，按需加载给绝对数', () => {
    const view = buildContextBreakdown({ tokens: 200_000, contextWindow: 1_000_000 }, composition)
    expect(view.lists.builtin[0]).toEqual({ category: 'blueprint', tools: 38, tokens: 60_000 })
    expect(view.lists.injected.map((i) => i.key)).toEqual(['knowledge', 'hook'])
    expect(view.deferred.builtin).toBe(94_000)
  })
})

describe('formatWindowPercent', () => {
  it('一位小数；太小写 <0.1%', () => {
    expect(formatWindowPercent(228_000, 1_000_000)).toBe('22.8%')
    expect(formatWindowPercent(400, 1_000_000)).toBe('<0.1%')
    expect(formatWindowPercent(0, 1_000_000)).toBe('0%')
  })
})
