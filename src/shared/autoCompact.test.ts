import { describe, expect, it } from 'vitest'

import {
  AUTO_COMPACT_AUTO,
  AUTO_COMPACT_OPTIONS,
  autoCompactThreshold,
  normalizeAutoCompactTokens
} from './autoCompact'

describe('自动压缩阈值', () => {
  it('选项原样保留，其他值按「自动」', () => {
    for (const option of AUTO_COMPACT_OPTIONS) {
      expect(normalizeAutoCompactTokens(option)).toBe(option)
    }
    for (const value of [undefined, null, '500000', Number.NaN, -1, 1, 600_000]) {
      expect(normalizeAutoCompactTokens(value), String(value)).toBe(AUTO_COMPACT_AUTO)
    }
  })

  it('1M 窗口按所选阈值压，但不晚于窗口的八成五', () => {
    expect(autoCompactThreshold(1_000_000, 0)).toBe(400_000)
    expect(autoCompactThreshold(1_000_000, 300_000)).toBe(300_000)
    expect(autoCompactThreshold(1_000_000, 500_000)).toBe(500_000)
    expect(autoCompactThreshold(1_000_000, 1_000_000)).toBe(850_000)
  })

  it('窗口比所选阈值小时按窗口算', () => {
    expect(autoCompactThreshold(200_000, 1_000_000)).toBe(170_000)
    expect(autoCompactThreshold(32_000, 300_000)).toBe(32_000 - 16_384)
  })
})
