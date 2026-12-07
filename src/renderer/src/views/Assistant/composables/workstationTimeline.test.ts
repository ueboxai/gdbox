import { describe, expect, it } from 'vitest'

import type { WorkstationEvent } from '@core/shared/workstation'
import { buildTimeline, mergeEvents, runningTask } from './workstationTimeline'

let seq = 0
function ev(
  kind: string,
  task: string | null,
  data: Record<string, unknown> = {}
): WorkstationEvent {
  seq += 1
  return { seq, workstation: 'w1', task, kind, data, created: seq }
}

describe('buildTimeline', () => {
  it('turns one task into a message with its steps, approval and reply', () => {
    const tasks = buildTimeline([
      ev('workstation.created', null, { name: 'A' }),
      ev('task.queued', 't1', { text: '做一个关卡', steer: false }),
      ev('task.started', 't1'),
      ev('task.progress', 't1', { kind: 'tool', tool: 'godot_check' }),
      ev('task.progress', 't1', { kind: 'progress', tool: 'gen_sprite', text: '50%' }),
      ev('approval.requested', 't1', {
        approval: 'a1',
        tool: 'publish_web',
        summary: 'publish_web',
        detail: { risk: 'external', args: '{"public":true}' },
        allowAlways: false,
        expires: 99
      }),
      ev('approval.decided', 't1', { approval: 'a1', status: 'approved' }),
      ev('task.done', 't1', { reply: '做好了', kept: ['c1'], external: ['试玩'] })
    ])
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({
      text: '做一个关卡',
      status: 'done',
      steps: ['godot_check', 'gen_sprite · 50%'],
      reply: '做好了',
      kept: ['c1'],
      external: ['试玩']
    })
    expect(tasks[0].approvals).toEqual([
      {
        id: 'a1',
        tool: 'publish_web',
        summary: 'publish_web',
        args: '{"public":true}',
        allowAlways: false,
        expires: 99,
        status: 'approved'
      }
    ])
  })

  it('tracks the running task, steers it took, and stopping', () => {
    const events = [
      ev('task.queued', 't1', { text: '做一个关卡' }),
      ev('task.started', 't1'),
      ev('task.queued', 's1', { text: '背景换成夜晚', steer: true }),
      ev('task.steered', 't1', { message: 's1' }),
      ev('task.queued', 't2', { text: '下一件事' }),
      ev('task.stop_requested', 't1')
    ]
    const tasks = buildTimeline(events)
    expect(tasks.map((t) => [t.id, t.status, t.mergedInto])).toEqual([
      ['t1', 'stopping', undefined],
      ['s1', 'done', 't1'],
      ['t2', 'queued', undefined]
    ])
    expect(runningTask(tasks)?.id).toBe('t1')
    const after = buildTimeline([...events, ev('task.stopped', 't1', { reply: '', kept: [] })])
    expect(runningTask(after)).toBeUndefined()
  })

  it('a task whose start is before the first page still shows, without its text', () => {
    const tasks = buildTimeline([ev('task.progress', 'old', { kind: 'tool', tool: 'x' })])
    expect(tasks[0]).toMatchObject({ id: 'old', text: '', status: 'running', steps: ['x'] })
  })

  it('a requeued task after a restart is queued again', () => {
    const tasks = buildTimeline([
      ev('task.queued', 't1', { text: 'x' }),
      ev('task.started', 't1'),
      ev('task.requeued', 't1', { restart: true })
    ])
    expect(tasks[0].status).toBe('queued')
  })
})

describe('mergeEvents', () => {
  it('dedupes by sequence number and keeps order', () => {
    const a = ev('task.queued', 't1')
    const b = ev('task.started', 't1')
    const c = ev('task.done', 't1')
    expect(mergeEvents([a, b], [b, c]).map((e) => e.seq)).toEqual([a.seq, b.seq, c.seq])
    expect(mergeEvents([b], [a]).map((e) => e.seq)).toEqual([a.seq, b.seq])
  })
})
