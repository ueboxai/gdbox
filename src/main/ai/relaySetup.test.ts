import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AiProviderSettings, ProviderConfig } from './types'

let settings: AiProviderSettings
const listResult = vi.fn()
const ensureCheckup = vi.fn()
const testProvider = vi.fn()

vi.mock('./store', () => ({
  readSettings: async () => settings,
  updateSettings: async (fn: (s: AiProviderSettings) => AiProviderSettings) => {
    settings = fn(settings)
    return settings
  }
}))
vi.mock('./modelCheckup', () => ({
  ensureModelCheckup: (...args: unknown[]) => ensureCheckup(...args)
}))
vi.mock('./probe', () => ({
  testProvider: (...args: unknown[]) => testProvider(...args),
  describeProbeError: () => ({ code: 'unknown' }),
  modelFromListItem: (item: { id?: unknown }) =>
    item?.id ? { id: String(item.id), supportsTools: true, supportsVision: true } : null
}))
const savedKeys = vi.fn()
const deletedKeys = vi.fn()
const forgotten = vi.fn()
vi.mock('./credentials', () => ({
  saveLiteralKey: async (id: string, key: string) => {
    savedKeys(id, key)
    return { kind: 'literal', id }
  },
  deleteLiteralKey: async (id: string) => deletedKeys(id)
}))
vi.mock('./modelLearned', () => ({
  openModelLearned: async () => ({ forgetProviders: async (ids: string[]) => forgotten(ids) })
}))
vi.mock('./catalog', () => ({ PROVIDER_CATALOG: [] }))
vi.mock('./relayConnect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./relayConnect')>()
  return { ...actual, fetchRelayModels: (...args: unknown[]) => listResult(...args) }
})

import { connectRelay } from './relaySetup'

const ITEMS = [
  { id: 'claude-opus-5-5', supported_endpoint_types: ['anthropic'] },
  { id: 'gpt-6.2-sol', supported_endpoint_types: ['openai'] },
  { id: 'gpt-image-2', supported_endpoint_types: ['image-generation'] },
  { id: 'text-embedding-3-large', supported_endpoint_types: ['embeddings'] }
]

const passed = { at: 1, reachable: true, tools: 'ok' }

beforeEach(() => {
  settings = { version: 1, providers: [], roles: {} }
  listResult.mockReset()
  ensureCheckup.mockReset()
  testProvider.mockReset()
  testProvider.mockResolvedValue({ ok: true })
  savedKeys.mockClear()
  deletedKeys.mockClear()
  forgotten.mockClear()
})

describe('connectRelay', () => {
  it('连一次：拆来源，主模型、生图、嵌入都配好', async () => {
    listResult.mockResolvedValue({ ok: true, items: ITEMS })
    ensureCheckup.mockResolvedValue(passed)

    const result = await connectRelay({ baseUrl: 'https://api.relay.cn/v1', apiKey: 'sk-x' })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.bound).toEqual(['chat', 'image', 'embedding'])
    expect(settings.roles.chat).toEqual({
      providerId: 'relay-api-relay-cn-claude',
      modelId: 'claude-opus-5-5'
    })
    expect(settings.roles.image?.modelId).toBe('gpt-image-2')
    expect(settings.roles.embedding?.modelId).toBe('text-embedding-3-large')
    expect(settings.providers).toHaveLength(4)
  })

  it('首选模型不会调工具：顺延到下一个', async () => {
    listResult.mockResolvedValue({ ok: true, items: ITEMS })
    ensureCheckup
      .mockResolvedValueOnce({ at: 1, reachable: true, tools: 'fail' })
      .mockResolvedValueOnce(passed)

    const result = await connectRelay({ baseUrl: 'https://api.relay.cn', apiKey: 'sk-x' })

    expect(result.ok && result.tried.map((t) => [t.modelId, t.passed])).toEqual([
      ['claude-opus-5-5', false],
      ['gpt-6.2-sol', true]
    ])
    expect(settings.roles.chat?.modelId).toBe('gpt-6.2-sol')
  })

  it('用户已经绑过的角色不动', async () => {
    settings.roles = { chat: { providerId: 'mine', modelId: 'mine' } }
    listResult.mockResolvedValue({ ok: true, items: ITEMS })

    await connectRelay({ baseUrl: 'https://api.relay.cn', apiKey: 'sk-x' })

    expect(ensureCheckup).not.toHaveBeenCalled()
    expect(settings.roles.chat).toEqual({ providerId: 'mine', modelId: 'mine' })
  })

  it('嵌入测不通就不绑', async () => {
    listResult.mockResolvedValue({ ok: true, items: ITEMS })
    ensureCheckup.mockResolvedValue(passed)
    testProvider.mockResolvedValue({ ok: false, error: { code: 'unauthorized' } })

    const result = await connectRelay({ baseUrl: 'https://api.relay.cn', apiKey: 'sk-x' })

    expect(result.ok && result.bound).toEqual(['chat', 'image'])
    expect(settings.roles.embedding).toBeUndefined()
  })

  it('密钥错：什么都不存', async () => {
    listResult.mockResolvedValue({ ok: false, error: { code: 'unauthorized' } })

    const result = await connectRelay({ baseUrl: 'https://api.relay.cn', apiKey: 'bad' })

    expect(result).toEqual({ ok: false, error: { code: 'unauthorized' }, needsModelId: false })
    expect(settings.providers).toEqual([])
  })

  it('地址上拉不到列表就换下一个候选：火山这种不带 /v1 的地址原样能用', async () => {
    listResult.mockImplementation(async (base: string) =>
      base === 'https://ark.cn-beijing.volces.com/api/v3'
        ? { ok: true, items: ITEMS }
        : { ok: false, error: { code: 'listHttpError', raw: '404' } }
    )
    ensureCheckup.mockResolvedValue(passed)

    const result = await connectRelay({
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
      apiKey: 'sk-x'
    })

    expect(result.ok).toBe(true)
    expect(listResult.mock.calls[0][0]).toBe('https://ark.cn-beijing.volces.com/api/v3')
    expect(
      settings.providers
        .filter((p) => p.protocol !== 'anthropic-messages')
        .every((p) => p.baseUrl === 'https://ark.cn-beijing.volces.com/api/v3')
    ).toBe(true)
  })

  it('只填主机名、/v1 上没有列表：去掉 /v1 再试，用拉到的那个地址', async () => {
    listResult.mockImplementation(async (base: string) =>
      base === 'https://api.relay.cn'
        ? { ok: true, items: ITEMS }
        : { ok: false, error: { code: 'listHttpError', raw: 'not a model list' } }
    )
    ensureCheckup.mockResolvedValue(passed)

    await connectRelay({ baseUrl: 'https://api.relay.cn', apiKey: 'sk-x' })

    expect(listResult.mock.calls.map((call) => call[0])).toEqual([
      'https://api.relay.cn/v1',
      'https://api.relay.cn'
    ])
    expect(settings.providers.find((p) => p.id === 'relay-api-relay-cn')?.baseUrl).toBe(
      'https://api.relay.cn'
    )
  })

  it('密钥错：换地址也一样，不再试下一个', async () => {
    listResult.mockResolvedValue({ ok: false, error: { code: 'unauthorized' } })

    await connectRelay({ baseUrl: 'https://api.relay.cn', apiKey: 'bad' })

    expect(listResult).toHaveBeenCalledTimes(1)
  })

  it('拉不到模型列表：改问模型 ID', async () => {
    listResult.mockResolvedValue({ ok: false, error: { code: 'listHttpError', raw: '404' } })

    const result = await connectRelay({ baseUrl: 'https://api.relay.cn', apiKey: 'sk-x' })

    expect(result.ok === false && result.needsModelId).toBe(true)
  })

  it('只填一个模型 ID：测通了就绑主模型', async () => {
    ensureCheckup.mockResolvedValue(passed)

    const result = await connectRelay({
      baseUrl: 'https://api.relay.cn',
      apiKey: 'sk-x',
      modelId: 'my-model'
    })

    expect(listResult).not.toHaveBeenCalled()
    expect(result.ok && result.bound).toEqual(['chat'])
    expect(settings.roles.chat).toEqual({ providerId: 'relay-api-relay-cn', modelId: 'my-model' })
  })

  const unreachable = (code: string): unknown => ({
    at: 1,
    reachable: false,
    tools: 'fail',
    failure: { code }
  })

  it('只填一个模型 ID：三种协议都不通，什么都不存，原来的密钥也不动', async () => {
    ensureCheckup.mockResolvedValue(unreachable('modelNotFound'))

    const result = await connectRelay({
      baseUrl: 'https://api.relay.cn',
      apiKey: 'sk-x',
      modelId: 'typo'
    })

    expect(result).toEqual({ ok: false, error: { code: 'modelNotFound' } })
    // 两个候选地址 × 三种协议，Anthropic 那一路两个地址落到同一处，只试一次
    expect(
      ensureCheckup.mock.calls.map(([provider]) => [
        (provider as ProviderConfig).protocol,
        (provider as ProviderConfig).baseUrl
      ])
    ).toEqual([
      ['openai-completions', 'https://api.relay.cn/v1'],
      ['anthropic-messages', 'https://api.relay.cn'],
      ['openai-responses', 'https://api.relay.cn/v1'],
      ['openai-completions', 'https://api.relay.cn'],
      ['openai-responses', 'https://api.relay.cn']
    ])
    expect(settings.providers).toEqual([])
    // 只写过临时位置，而且用完删了
    expect(savedKeys.mock.calls.map((call) => call[0])).toEqual(['relay:api-relay-cn:trial'])
    expect(deletedKeys).toHaveBeenCalledWith('relay:api-relay-cn:trial')
  })

  it('只填一个模型 ID：OpenAI 兼容不通，换 Anthropic 协议通了就用它', async () => {
    ensureCheckup.mockResolvedValueOnce(unreachable('modelNotFound')).mockResolvedValueOnce(passed)

    const result = await connectRelay({
      baseUrl: 'https://api.relay.cn',
      apiKey: 'sk-x',
      modelId: 'claude-private'
    })

    expect(result.ok).toBe(true)
    expect(settings.providers.map((p) => [p.id, p.protocol])).toEqual([
      ['relay-api-relay-cn-claude', 'anthropic-messages']
    ])
    expect(settings.roles.chat?.providerId).toBe('relay-api-relay-cn-claude')
  })

  it('只填一个模型 ID：密钥错换协议也没用，试一次就停', async () => {
    ensureCheckup.mockResolvedValue(unreachable('unauthorized'))

    const result = await connectRelay({
      baseUrl: 'https://api.relay.cn',
      apiKey: 'bad',
      modelId: 'my-model'
    })

    expect(result).toEqual({ ok: false, error: { code: 'unauthorized' } })
    expect(ensureCheckup).toHaveBeenCalledTimes(1)
  })

  it('只填一个模型 ID：主模型已经绑过也照样验证，但不改绑定', async () => {
    settings.roles = { chat: { providerId: 'mine', modelId: 'mine' } }
    ensureCheckup.mockResolvedValue(passed)

    const result = await connectRelay({
      baseUrl: 'https://api.relay.cn',
      apiKey: 'sk-x',
      modelId: 'my-model'
    })

    expect(ensureCheckup).toHaveBeenCalledTimes(1)
    expect(result.ok && result.bound).toEqual([])
    expect(settings.roles.chat).toEqual({ providerId: 'mine', modelId: 'mine' })
  })

  it('重新连接后，以前试出来的发法作废', async () => {
    listResult.mockResolvedValue({ ok: true, items: ITEMS })
    ensureCheckup.mockResolvedValue(passed)

    await connectRelay({ baseUrl: 'https://api.relay.cn', apiKey: 'sk-new' })

    expect(forgotten).toHaveBeenCalledWith(expect.arrayContaining(['relay-api-relay-cn-claude']))
  })

  it('地址不是 http(s)', async () => {
    const result = await connectRelay({ baseUrl: 'api.relay.cn', apiKey: 'sk-x' })
    expect(result.ok).toBe(false)
    expect(listResult).not.toHaveBeenCalled()
  })
})
