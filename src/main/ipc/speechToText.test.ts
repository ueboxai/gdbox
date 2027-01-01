/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown) => Promise<unknown>>(),
  binding: vi.fn(),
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
vi.mock('./realtimeVoice', () => ({ isRealtimeVoiceBusy: () => false }))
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

import { registerSpeechToTextIPC } from './speechToText'

describe('stt:start', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    registerSpeechToTextIPC()
  })
  const start = (): Promise<unknown> | undefined =>
    mocks.handlers.get('stt:start')?.({ sender: { id: 1 } })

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
