import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

const mocks = vi.hoisted(() => ({
  setAgentRole: vi.fn(async () => ({})),
  codexModels: vi.fn(),
  prepareCodex: vi.fn(async () => undefined)
}))

vi.mock('@renderer/api/aiProvider', () => ({
  aiProviderAPI: {
    setAgentRole: mocks.setAgentRole,
    getSettings: async () => ({
      providers: [
        {
          id: 'openai',
          displayName: 'OpenAI',
          kind: 'chat',
          protocol: 'openai-responses',
          baseUrl: 'https://example.test/v1',
          models: [{ id: 'gpt-5.4' }],
          apiKey: { kind: 'none' }
        }
      ],
      roles: { agent: { providerId: 'openai', modelId: 'gpt-5.4' } }
    })
  }
}))
vi.mock('@renderer/api/agentV3', () => ({
  agentV3API: {
    codexModels: mocks.codexModels,
    prepareCodex: mocks.prepareCodex,
    listSkills: async () => ({ skills: [] }),
    thinkingLevels: async () => ({ levels: ['low'] })
  }
}))
vi.mock('@renderer/composables/deleteChatSession', () => ({ deleteChatSession: vi.fn() }))

import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'

import { createRemoteSettingsPort } from './remoteSettings'

const BOX = { providerId: 'openai', modelId: 'gpt-5.4' }
const CODEX = { providerId: 'codex-cli', modelId: 'gpt-x' }

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  mocks.codexModels.mockResolvedValue([
    { id: 'gpt-x', name: 'GPT X', efforts: ['low'], defaultEffort: 'low' }
  ])
  useChatSessionsStore().ensureSession('c1', '对话')
})

describe('手机上的 Codex 模型', () => {
  it('选项里标明是谁在跑', async () => {
    const { models } = await createRemoteSettingsPort(ref(null)).options()
    expect(models).toEqual([
      { ...BOX, providerName: 'OpenAI', name: 'gpt-5.4' },
      { ...CODEX, providerName: 'Codex CLI', name: 'GPT X', harness: 'codex' }
    ])
  })

  it('Codex 一直起不来也要把盒子的选项给出去', async () => {
    vi.useFakeTimers()
    mocks.codexModels.mockReturnValue(new Promise(() => undefined))
    const options = createRemoteSettingsPort(ref(null)).options()
    await vi.advanceTimersByTimeAsync(8000)
    expect((await options).models[0]).toMatchObject(BOX)
    vi.useRealTimers()
  })

  it('换成 Codex 只改这条对话，不动别处共用的默认模型', async () => {
    const port = createRemoteSettingsPort(ref(null))
    expect(await port.apply('c1', { model: CODEX })).toBeNull()
    expect(useChatSessionsStore().getModel('c1')).toEqual(CODEX)
    expect(mocks.setAgentRole).not.toHaveBeenCalled()
    expect(await port.get('c1')).toMatchObject({ model: CODEX, harness: 'codex' })
  })

  it('上次选了 Codex，新对话就从它起步并提前打开；选回盒子的模型就恢复', async () => {
    const port = createRemoteSettingsPort(ref(null))
    await port.apply('c1', { model: CODEX })
    expect((await port.options()).defaultModel).toEqual(CODEX)
    expect(mocks.prepareCodex).toHaveBeenCalledOnce()

    useChatSessionsStore().ensureSession('c2', '对话')
    await port.apply('c2', { model: BOX })
    expect((await port.options()).defaultModel).toEqual(BOX)
    expect(mocks.prepareCodex).toHaveBeenCalledOnce()
  })

  it('聊过的对话换不到另一边', async () => {
    const port = createRemoteSettingsPort(ref(null))
    await port.apply('c1', { model: CODEX })
    useChatMessagesStore().pushUser('c1', 'hi')
    expect(await port.apply('c1', { model: BOX })).toBe('harnessMismatch')
    expect(await port.apply('c1', { model: { ...CODEX, modelId: 'gone' } })).toBe('unknownModel')
    expect(useChatSessionsStore().getModel('c1')).toEqual(CODEX)
  })
})

it('跑过一轮的对话，设置照样能发给主进程', async () => {
  useChatSessionsStore().setContextUsage('c1', { tokens: 10, contextWindow: 100 })
  const settings = await createRemoteSettingsPort(ref(null)).get('c1')
  expect(structuredClone(settings).contextUsage).toEqual({ tokens: 10, contextWindow: 100 })
})
