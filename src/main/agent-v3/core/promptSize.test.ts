/**
 * 守的是「一条装不下的消息把整条对话毒死」：它必须在进内核之前被认出来。
 */

import { describe, expect, it } from 'vitest'

import { DEFAULT_CONTEXT_WINDOW } from '../../../shared/tokenBudget'
import { MIN_OUTPUT_TOKENS } from './contextOverflow'
import { describeOversizedPrompt, oversizedPrompt, promptTokenLimit } from './promptSize'

const MILLION = { contextWindow: 1_000_000, maxTokens: 128_000 }

describe('一条消息的上限', () => {
  it('窗口里扣掉回话和一成余量', () => {
    expect(promptTokenLimit(MILLION)).toBe(1_000_000 - MIN_OUTPUT_TOKENS - 100_000)
  })

  it('认不出窗口时按默认窗口算，不按 0 算', () => {
    const fallback = promptTokenLimit({ contextWindow: DEFAULT_CONTEXT_WINDOW, maxTokens: 128_000 })
    expect(promptTokenLimit({})).toBe(fallback)
    expect(promptTokenLimit({ contextWindow: 0 })).toBe(fallback)
  })
})

describe('认出装不下的消息', () => {
  it('真机那次：约 120 万字的中文会话历史，100 万窗口装不下', () => {
    const text = '改进默认界面系统。'.repeat(140_000)

    const result = oversizedPrompt(text, MILLION)

    expect(result).toEqual({ tokens: text.length, limit: promptTokenLimit(MILLION) })
  })

  it('普通消息不拦', () => {
    expect(oversizedPrompt('把这个材质改成金属', MILLION)).toBeUndefined()
    expect(oversizedPrompt('', MILLION)).toBeUndefined()
  })

  it('按 token 判：字符数超过上限的英文，token 没超就放行', () => {
    const limit = promptTokenLimit(MILLION)
    // 3.5 个字符约一个 token，两倍上限的字符数只有上限的六成 token
    const text = 'a'.repeat(limit * 2)

    expect(oversizedPrompt(text, MILLION)).toBeUndefined()
  })

  it('同一条消息，小窗口模型上会被拦', () => {
    const text = '改进默认界面系统。'.repeat(20_000)

    expect(oversizedPrompt(text, MILLION)).toBeUndefined()
    expect(oversizedPrompt(text, { contextWindow: 128_000, maxTokens: 8_192 })).toBeDefined()
  })
})

it('日志那句两个数都带上', () => {
  const text = describeOversizedPrompt({ tokens: 1_260_000, limit: 883_616 })

  expect(text).toContain('1260000')
  expect(text).toContain('883616')
})
