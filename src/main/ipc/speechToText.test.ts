/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown) => Promise<unknown>>(),
  binding: vi.fn(),
  busy: vi.fn(() => false),
  open: vi.fn(() => ({ appendAudio: vi.fn(), flush: vi.fn(), close: vi.fn() })),
  up: vi.fn(),
  modelStatus: vi.fn()
}))
vi.mock('electron', () => ({
  ipcMain: {
    on: vi.fn(),
    handle: (channel: string, handler: (event: unknown) => Promise<unknown>) =>
      mocks.handlers.set(channel, handler)
  }
}))
vi.mock('./realtimeVoice', () => ({ isRealtimeVoiceBusy: mocks.busy }))
vi.mock('../ai/stt', () => ({
  STT_INPUT_SAMPLE_RATE: 16_000,
  UNSUPPORTED_STT_MESSAGE: '',
  hasSttAdapter: () => true,
  resolveSttBinding: mocks.binding,
  openSttSession: mocks.open
}))
vi.mock('../ai/localService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai/localService')>()),
  isLocalServiceUp: mocks.up
}))

vi.mock('../ai/stt/builtin', () => ({
  builtinSttModels: { store: { status: mocks.modelStatus } }
}))

import { registerSpeechToTextIPC, yieldDictationToCall } from './speechToText'

describe('stt:start', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.busy.mockReturnValue(false)
    registerSpeechToTextIPC()
  })
  afterEach(async () => {
    await mocks.handlers.get('stt:stop')?.({ sender: { id: 1 } })
    await mocks.handlers.get('stt:stop')?.({ sender: { id: 2 } })
  })
  const start = (
    sender = { id: 1, isDestroyed: () => false, send: vi.fn() }
  ): Promise<unknown> | undefined => mocks.handlers.get('stt:start')?.({ sender })

  it('换窗口时只通知前一个窗口关麦，原窗口收尾不能关掉新会话', async () => {
    const first = { id: 1, isDestroyed: () => false, send: vi.fn() }
    const second = { ...first, id: 2, send: vi.fn() }
    mocks.binding.mockResolvedValue({ baseUrl: 'https://example.test', model: 'm' })
    await start(first)
    const old = mocks.open.mock.results.at(-1)?.value
    await start(second)
    expect(old.close).toHaveBeenCalledOnce()
    expect(first.send).toHaveBeenCalledExactlyOnceWith('stt:event', { type: 'closed' })
    await mocks.handlers.get('stt:stop')?.({ sender: first })
    expect(mocks.open.mock.results.at(-1)?.value.close).not.toHaveBeenCalled()
    await start(second)
    expect(second.send).not.toHaveBeenCalled()
  })

  it.each(['stop', 'call', 'replace'])(
    '识别配置返回前状态变更 %s，旧请求不能开麦',
    async (action) => {
      const delayed = Promise.withResolvers<unknown>()
      const binding = { baseUrl: 'https://a.example/v1', model: 'm' }
      mocks.binding.mockReturnValueOnce(delayed.promise).mockResolvedValue(binding)
      const first = start()
      if (action === 'stop') await mocks.handlers.get('stt:stop')?.({ sender: { id: 1 } })
      if (action === 'call') mocks.busy.mockReturnValue(true)
      if (action === 'replace') expect(await start()).toMatchObject({ ok: true })
      delayed.resolve(binding)
      expect(await first).toMatchObject({ ok: false, reason: 'busy' })
      expect(mocks.open).toHaveBeenCalledTimes(action === 'replace' ? 1 : 0)
    }
  )

  it('助手通话接管时关掉已经打开的独立听写，并通知原窗口', async () => {
    const sender = { id: 2, isDestroyed: () => false, send: vi.fn() }
    mocks.binding.mockResolvedValue({ baseUrl: 'https://example.test', model: 'm' })
    expect(await mocks.handlers.get('stt:start')?.({ sender })).toMatchObject({ ok: true })
    const handle = mocks.open.mock.results.at(-1)?.value
    yieldDictationToCall()
    expect(handle.close).toHaveBeenCalledOnce()
    expect(sender.send).toHaveBeenCalledWith('stt:event', { type: 'closed' })
  })

  it('本机识别服务没启动：当场说清楚，不开会话', async () => {
    mocks.binding.mockResolvedValue({ apiKey: '', baseUrl: 'http://127.0.0.1:7860', model: 'm' })
    mocks.up.mockResolvedValue(false)
    expect(await start()).toEqual({ ok: false, reason: 'service-down', address: '127.0.0.1:7860' })
    expect(mocks.open).not.toHaveBeenCalled()
  })

  it('内置识别的模型还没下好：不开会话，分清没下载和正在下载', async () => {
    mocks.binding.mockResolvedValue({ apiKey: '', baseUrl: 'builtin:stt', model: 'm' })
    mocks.modelStatus.mockResolvedValue({ state: 'missing' })
    expect(await start()).toEqual({ ok: false, reason: 'model-missing' })
    mocks.modelStatus.mockResolvedValue({ state: 'downloading' })
    expect(await start()).toEqual({ ok: false, reason: 'model-downloading' })
    expect(mocks.open).not.toHaveBeenCalled()
    mocks.modelStatus.mockResolvedValue({ state: 'ready' })
    expect(await start()).toMatchObject({ ok: true })
  })

  it('云端服务不查本机端口', async () => {
    mocks.binding.mockResolvedValue({ apiKey: 'k', baseUrl: 'https://a.example/v1', model: 'm' })
    expect(await start()).toMatchObject({ ok: true })
    expect(mocks.up).not.toHaveBeenCalled()
  })
})
