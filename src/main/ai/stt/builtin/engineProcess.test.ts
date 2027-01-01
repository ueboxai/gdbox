/** @vitest-environment node */
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import type { EngineResponse } from './protocol'

vi.mock('sherpa-onnx-node', () => ({
  default: {
    OnlineRecognizer: class {
      createStream(): object {
        return { acceptWaveform: vi.fn() }
      }
      isReady(): boolean {
        return false
      }
      getResult(): object {
        return { text: 'voice' }
      }
      isEndpoint(): boolean {
        return false
      }
    },
    OfflineRecognizer: {
      createAsync: async () => ({
        createStream: () => ({ acceptWaveform: vi.fn() }),
        decode: vi.fn(),
        getResult: () => ({ text: 'final' })
      })
    }
  }
}))

it('两路识别交错启动和收尾，每路各收到一次终稿及结束通知', async () => {
  const replies: EngineResponse[] = []
  const port = Object.assign(new EventEmitter(), {
    postMessage: (msg: EngineResponse) => replies.push(msg)
  })
  const old = Object.getOwnPropertyDescriptor(process, 'parentPort')
  Object.defineProperty(process, 'parentPort', { configurable: true, value: port })
  const send = (data: unknown): void => {
    port.emit('message', { data })
  }
  try {
    await import('./engineProcess')
    send({ type: 'load', models: { streaming: { kind: 'ctc' }, final: {} } })
    await vi.waitFor(() => expect(replies).toContainEqual({ type: 'loaded' }))
    for (const id of [1, 2]) {
      send({ type: 'start', id })
      send({ type: 'audio', id, pcm: new Uint8Array(32) })
    }
    for (const id of [2, 1, 2, 1]) send({ type: 'finish', id })
    expect(replies.filter((m) => m.type === 'finished')).toEqual([
      { type: 'finished', id: 2 },
      { type: 'finished', id: 1 }
    ])
    expect(
      replies.flatMap((m) => (m.type === 'event' && m.event.type === 'final' ? [m.id] : []))
    ).toEqual([2, 1])
  } finally {
    if (old) Object.defineProperty(process, 'parentPort', old)
    else Reflect.deleteProperty(process, 'parentPort')
  }
})
