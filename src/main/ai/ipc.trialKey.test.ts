/** @vitest-environment node */
/** 测试连接、拉模型列表只是试一试：没保存之前，存着的那把密钥一个字节都不能动 */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiProviderSettings, ProviderConfig } from './types'

const userData = mkdtempSync(join(tmpdir(), 'uebox-trial-key-'))
const handlers = new Map<string, (...args: unknown[]) => unknown>()
let settings: AiProviderSettings
const testProvider = vi.fn()
const listRemoteModels = vi.fn()

vi.mock('electron', () => ({
  app: { getPath: () => userData },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from(text),
    decryptString: (bytes: Buffer) => bytes.toString('utf-8')
  },
  shell: { showItemInFolder: vi.fn() },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn)
  }
}))
vi.mock('./creatorPlan/ipc', () => ({ registerCreatorPlanIPC: () => {} }))
vi.mock('./creatorPlan/refresh', () => ({ startCreatorPlanRefresh: () => {} }))
vi.mock('./codexModels', () => ({ refreshCodexModels: vi.fn(), startCodexModelRefresh: () => {} }))
vi.mock('../ipc/speech', () => ({ registerSpeechIPC: () => {} }))
vi.mock('./probe', () => ({ listRemoteModels, testProvider }))
vi.mock('./resolveModel', () => ({ isLocalModelConfigured: async () => true }))
vi.mock('./store', () => ({
  invalidateSettingsCache: () => {},
  readSettings: async () => settings,
  settingsPath: () => 'models.json',
  updateSettings: async (change: (current: AiProviderSettings) => AiProviderSettings) =>
    (settings = change(settings))
}))

const { resolveApiKey, saveLiteralKey } = await import('./credentials')
const { registerAiProviderIPC } = await import('./ipc')
registerAiProviderIPC()
afterAll(() => rmSync(userData, { recursive: true, force: true }))

const invoke = (channel: string, ...args: unknown[]): Promise<{ ok: boolean }> =>
  handlers.get(channel)!({}, ...args) as Promise<{ ok: boolean }>
const saved = {
  id: 'gateway',
  displayName: 'Gateway',
  kind: 'chat',
  protocol: 'openai-completions',
  baseUrl: 'https://gateway.example.com/v1',
  models: [{ id: 'm' }],
  apiKey: { kind: 'literal', id: 'provider:gateway' }
} as ProviderConfig
const draft = { ...saved, apiKey: undefined, apiKeyInput: 'sk-new' }

beforeEach(async () => {
  settings = { version: 3, providers: [saved], roles: {} }
  await saveLiteralKey('provider:gateway', 'sk-old')
})

describe('试新密钥', () => {
  it.each([
    ['ai-provider:test', testProvider],
    ['ai-provider:list-models', listRemoteModels]
  ])('%s 用的是新密钥，存着的还是旧的，试完就忘', async (channel, probe) => {
    let used: ProviderConfig['apiKey'] | undefined
    probe.mockImplementation(async (provider: ProviderConfig) => {
      used = provider.apiKey
      return { ok: false, error: { code: 'unauthorized', raw: await resolveApiKey(used) } }
    })

    expect(await invoke(channel, draft, 'm')).toEqual({
      ok: false,
      error: { code: 'unauthorized', raw: 'sk-new' }
    })
    expect(await resolveApiKey(saved.apiKey)).toBe('sk-old')
    await expect(resolveApiKey(used!)).rejects.toThrow()
  })

  it('保存才换掉', async () => {
    expect((await invoke('ai-provider:save-provider', draft)).ok).toBe(true)
    expect(settings.providers[0].apiKey).toEqual(saved.apiKey)
    expect(await resolveApiKey(saved.apiKey)).toBe('sk-new')
  })
})
