import { describe, expect, it } from 'vitest'

import { SubtaskTrace } from './subtaskTrace'

const result = (text: string): unknown => ({ content: [{ type: 'text', text }] })

describe('SubtaskTrace', () => {
  it('小的参数原样留，大的按字段裁，字段名还在', () => {
    const trace = new SubtaskTrace()
    expect(trace.call('a', 'read', { path: 'x.txt' })).toMatchObject({ args: { path: 'x.txt' } })
    const big = trace.call('b', 'write', { path: 'x.txt', content: 'y'.repeat(50_000) })
    expect(big).toMatchObject({ args: { path: 'x.txt' } })
    expect(JSON.stringify(big).length).toBeLessThan(1000)
  })

  it('一路跑上几千步，总量也有上限', () => {
    const trace = new SubtaskTrace()
    let total = 0
    for (let i = 0; i < 1000; i++) {
      total += JSON.stringify(trace.result(`${i}`, 'read', false, result('z'.repeat(9000)))).length
    }
    expect(total).toBeLessThan(600_000)
  })

  it('只调工具没说话的消息不算一步', () => {
    const trace = new SubtaskTrace()
    expect(trace.say({ content: [{ type: 'toolCall', id: 'a' }] })).toBeUndefined()
    expect(trace.say({ content: [{ type: 'text', text: ' 看完了 ' }] })).toMatchObject({
      text: '看完了'
    })
  })
})
