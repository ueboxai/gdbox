import { describe, expect, it } from 'vitest'
import { dedupeToolCallIds } from './toolCallIds'

const call = (...ids: string[]): unknown => ({
  role: 'assistant',
  content: [
    { type: 'text', text: '看一下' },
    ...ids.map((id) => ({ type: 'toolCall', id, name: 'read', arguments: {} }))
  ]
})
const reply = (toolCallId: string, text = ''): unknown => ({
  role: 'toolResult',
  toolCallId,
  content: [{ type: 'text', text }]
})

/** 按顺序列出调用和结果的 ID */
function idsOf(messages: unknown[]): string[] {
  return messages.flatMap((message) => {
    const m = message as { role: string; toolCallId?: string; content: { id?: string }[] }
    if (m.role === 'toolResult') return [`result:${m.toolCallId}`]
    return m.content.flatMap((block) => (block.id ? [`call:${block.id}`] : []))
  })
}

describe('dedupeToolCallIds', () => {
  it('没有重复时返回原数组', () => {
    const messages = [call('a', 'b'), reply('a'), reply('b'), call('c'), reply('c')]
    expect(dedupeToolCallIds(messages)).toBe(messages)
  })

  it('后面的步骤重复用了旧 ID：调用和它的结果一起换', () => {
    const messages = [call('a'), reply('a'), call('a'), reply('a'), call('a'), reply('a')]
    expect(idsOf(dedupeToolCallIds(messages))).toEqual([
      'call:a',
      'result:a',
      'call:a_dup2',
      'result:a_dup2',
      'call:a_dup3',
      'result:a_dup3'
    ])
  })

  it('同一条消息里重复：结果按调用顺序对上', () => {
    const out = dedupeToolCallIds([call('a', 'a'), reply('a', '一'), reply('a', '二')])
    expect(idsOf(out)).toEqual(['call:a', 'call:a_dup2', 'result:a', 'result:a_dup2'])
    expect(out[2]).toMatchObject({ content: [{ text: '二' }] })
  })

  it('同一批共用 ID 的不同工具按名称配对，结果逆序或缺失都不会串位', () => {
    const batch = {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'a', name: 'read' },
        { type: 'toolCall', id: 'a', name: 'ask_user' }
      ]
    }
    const question = { role: 'toolResult', toolCallId: 'a', toolName: 'ask_user' }
    const read = { ...question, toolName: 'read' }
    for (const history of [
      [batch, question],
      [batch, question, read]
    ]) {
      const out = dedupeToolCallIds(history)
      expect(out[1]).toMatchObject({ toolName: 'ask_user', toolCallId: 'a_dup2' })
      if (out.length > 2) expect(out[2]).toBe(read)
      expect(dedupeToolCallIds(out)).toBe(out)
    }
  })

  it('一次对话里反复碰到相同编号，跳过原文中已经用掉的后缀', () => {
    const history = Array.from({ length: 1000 }, () => [call('a'), reply('a')]).flat()
    const out = dedupeToolCallIds([call('a_dup2'), reply('a_dup2'), ...history])
    expect(idsOf(out).slice(-2)).toEqual(['call:a_dup1001', 'result:a_dup1001'])
    expect(dedupeToolCallIds(out)).toBe(out)
  })

  it('新 ID 撞上已有的 ID 时继续往后取', () => {
    const out = dedupeToolCallIds([call('a', 'a_dup2'), reply('a'), reply('a_dup2'), call('a')])
    expect(idsOf(out).at(-1)).toBe('call:a_dup3')
  })

  it('Responses 的 call_id 相同、item_id 不同也算重复，新 ID 不带 item_id', () => {
    const out = dedupeToolCallIds([
      call('call_1|fc_a', 'call_1|fc_b'),
      reply('call_1|fc_a', '一'),
      reply('call_1|fc_b', '二')
    ])
    expect(idsOf(out)).toEqual([
      'call:call_1|fc_a',
      'call:call_1_dup2',
      'result:call_1|fc_a',
      'result:call_1_dup2'
    ])
  })

  it('长 ID 换新后不超上限', () => {
    const id = `call_${'x'.repeat(60)}`
    const [, second] = idsOf(dedupeToolCallIds([call(id), call(id)]))
    expect(second).toMatch(/^call:call_x+_dup2$/)
    expect(second.length - 'call:'.length).toBe(40)
  })

  it('对话变长后，前面已发过的部分不变', () => {
    const history = [call('a'), reply('a'), call('a'), reply('a')]
    const longer = dedupeToolCallIds([...history, call('a_dup2'), reply('a_dup2')])
    expect(longer.slice(0, history.length)).toEqual(dedupeToolCallIds(history))
    expect(new Set(idsOf(longer)).size).toBe(6)
  })

  it('不改动原消息', () => {
    const messages = [call('a'), reply('a'), call('a'), reply('a')]
    const before = structuredClone(messages)
    dedupeToolCallIds(messages)
    expect(messages).toEqual(before)
  })
})
