import { describe, expect, it } from 'vitest'

import { capThinkingLevel, rejectedBetween, thinkingFallbacks } from './thinkingFallback'

const ALL = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

describe('thinkingFallbacks', () => {
  it('先原样再发一次，再换格式，再一档一档往下，最后不思考', () => {
    expect(
      thinkingFallbacks({ level: 'xhigh', supported: ALL, canFlipFormat: true }).map((a) => [
        a.level,
        a.flipFormat
      ])
    ).toEqual([
      ['xhigh', false],
      ['xhigh', true],
      ['high', false],
      ['medium', false],
      ['low', false],
      ['minimal', false],
      ['off', false]
    ])
  })

  it('没有第二种格式的协议不试换格式；只试模型真有的档位', () => {
    expect(
      thinkingFallbacks({
        level: 'max',
        supported: ['off', 'high', 'max'],
        canFlipFormat: false
      }).map((a) => a.level)
    ).toEqual(['max', 'high', 'off'])
  })

  it('记过被拒的档位跳过', () => {
    expect(
      thinkingFallbacks({
        level: 'max',
        supported: ALL,
        canFlipFormat: false,
        rejected: ['xhigh', 'high']
      }).map((a) => a.level)
    ).toEqual(['max', 'medium', 'low', 'minimal', 'off'])
  })

  it('已经是不思考、或者不认识的档位：没得试', () => {
    expect(thinkingFallbacks({ level: 'off', supported: ALL, canFlipFormat: true })).toEqual([])
    expect(thinkingFallbacks({ level: 'auto', supported: ALL, canFlipFormat: true })).toEqual([])
  })
})

describe('capThinkingLevel', () => {
  it('没记过被拒：原样', () => {
    expect(capThinkingLevel('max', ALL, [])).toBe('max')
    expect(capThinkingLevel('high', ALL, ['max'])).toBe('high')
  })

  it('记过被拒：用下面没被拒的最高一档，都被拒就不思考', () => {
    expect(capThinkingLevel('max', ALL, ['max'])).toBe('xhigh')
    expect(capThinkingLevel('max', ALL, ['max', 'xhigh'])).toBe('high')
    expect(capThinkingLevel('max', ['off', 'max'], ['max'])).toBe('off')
  })
})

describe('rejectedBetween', () => {
  it('从 max 一路试到 high 才通：max 和 xhigh 被拒', () => {
    expect(rejectedBetween('max', 'high', ALL)).toEqual(['max', 'xhigh'])
  })

  it('降到不思考才通：中间每一档都被拒', () => {
    expect(rejectedBetween('medium', 'off', ALL)).toEqual(['medium', 'low', 'minimal'])
  })
})
