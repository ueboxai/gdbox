/** @vitest-environment node */
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { SttEvent, SttSessionHandle } from '../types'
import { BuiltinSttEngine, type EngineChild } from './engine'
import type { ReadyModels } from './modelStore'
import type { EngineRequest, EngineResponse } from './protocol'

class FakeChild extends EventEmitter implements EngineChild {
  sent: EngineRequest[] = []
  killed = false
  postMessage = (message: EngineRequest): void => void this.sent.push(message)
  kill = (): boolean => {
    this.killed = true
    return true
  }
  say(message: EngineResponse): void {
    this.emit('message', message)
  }
  types(): string[] {
    return this.sent.map((message) => message.type)
  }
}

const models = (name: string): ReadyModels => ({
  streaming: { kind: 'ctc', model: name, tokens: 't' },
  final: { model: name, tokens: 't' }
})

function setup(): {
  engine: BuiltinSttEngine
  children: FakeChild[]
  state: { models: ReadyModels | null }
  onLoadResult: Mock
  open: () => { handle: SttSessionHandle; events: SttEvent[] }
} {
  const children: FakeChild[] = []
  const state: { models: ReadyModels | null } = { models: models('a') }
  const onLoadResult = vi.fn()
  const engine = new BuiltinSttEngine({
    spawn: () => {
      const child = new FakeChild()
      children.push(child)
      return child
    },
    models: async () => state.models,
    onLoadResult,
    idleMs: 1000
  })
  const open = (): { handle: SttSessionHandle; events: SttEvent[] } => {
    const events: SttEvent[] = []
    return { handle: engine.open((event) => events.push(event)), events }
  }
  return { engine, children, state, onLoadResult, open }
}

const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)
const AUDIO = Buffer.from([1, 0]).toString('base64')

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('BuiltinSttEngine', () => {
  it('加载好才说就绪；松手后等到终稿再结束', async () => {
    const { children, open } = setup()
    const { handle, events } = open()
    await settle()
    expect(events).toEqual([])
    const [child] = children
    child.say({ type: 'loaded' })
    await settle()
    expect(events).toEqual([{ type: 'ready' }])

    handle.appendAudio(AUDIO)
    child.say({ type: 'event', id: 1, event: { type: 'partial', text: '打' } })
    handle.flush()
    handle.appendAudio(AUDIO)
    expect(child.types()).toEqual(['load', 'start', 'audio', 'finish'])
    child.say({ type: 'event', id: 1, event: { type: 'final', text: '打开。', tags: ['zh'] } })
    child.say({ type: 'finished', id: 1 })
    expect(events.slice(1)).toEqual([
      { type: 'user-text', text: '打', final: false },
      { type: 'user-text', text: '打开。', final: true, asrTags: ['zh'] },
      { type: 'closed' }
    ])
  })

  it('连着用不重新加载，闲够时间才关', async () => {
    const { children, open } = setup()
    const first = open()
    await settle()
    children[0].say({ type: 'loaded' })
    await settle()
    await vi.advanceTimersByTimeAsync(5000)
    expect(children[0].killed).toBe(false)
    first.handle.close()
    const second = open()
    await settle()
    expect(second.events).toEqual([{ type: 'ready' }])
    expect(children).toHaveLength(1)
    second.handle.close()
    await vi.advanceTimersByTimeAsync(1000)
    expect(children[0].killed).toBe(true)
  })

  it('用着用着崩了：告诉用户，下一次重新启动', async () => {
    const { children, open } = setup()
    const { events } = open()
    await settle()
    children[0].say({ type: 'loaded' })
    await settle()
    children[0].emit('exit', 1)
    expect(events.map((event) => event.type)).toEqual(['ready', 'error', 'closed'])
    open()
    await settle()
    expect(children).toHaveLength(2)
  })

  it('模型加载不了：报出来并记进状态，不留着那个进程', async () => {
    const { children, onLoadResult, open } = setup()
    const { events } = open()
    await settle()
    children[0].say({ type: 'load-failed', message: 'bad model' })
    await settle()
    expect(events.map((event) => event.type)).toEqual(['error', 'closed'])
    expect(onLoadResult).toHaveBeenCalledWith(true)
    expect(children[0].killed).toBe(true)
  })

  it('换了模型就用新的重新启动，新的这一路不会被旧进程的关闭牵连', async () => {
    const { children, state, open } = setup()
    open()
    await settle()
    children[0].say({ type: 'loaded' })
    await settle()
    state.models = models('b')
    const next = open()
    await settle()
    expect(children[0].killed).toBe(true)
    children[0].emit('exit', 0)
    children[1].say({ type: 'loaded' })
    await settle()
    expect(next.events).toEqual([{ type: 'ready' }])
  })

  it('还在加载时就取消了，不再开始识别', async () => {
    const { children, open } = setup()
    const { handle, events } = open()
    await settle()
    handle.close()
    children[0].say({ type: 'loaded' })
    await settle()
    expect(events).toEqual([{ type: 'closed' }])
    expect(children[0].types()).toEqual(['load'])
  })
})
