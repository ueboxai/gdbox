import { describe, expect, it, vi } from 'vitest'

vi.mock('./piCompletion', () => ({
  assistantMessage: (text: string) => ({ role: 'assistant', content: [{ type: 'text', text }] })
}))

import { convertToPiMessages, extractSystemPrompt } from './messageConverter'

describe('convertToPiMessages', () => {
  it('系统提示词只走 Context.system，不混进消息列表', () => {
    const raw = [
      { role: 'system', content: '你是对话标题生成器' },
      { role: 'user', content: '帮我写个 Skill' }
    ]

    expect(extractSystemPrompt(raw)).toBe('你是对话标题生成器')
    expect(convertToPiMessages(raw)).toEqual([
      { role: 'user', content: '帮我写个 Skill', timestamp: 0 }
    ])
  })
})
