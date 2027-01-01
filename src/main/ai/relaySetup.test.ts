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
import { RELAY_IMAGE_MODELS } from '../../shared/relayImageModels'
import { RELAY_VIDEO_MODELS } from './relayVideoModels'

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
  it('同一个账号返回完整图片和视频目录时分别导入，不试调、不自动选付费型号', async () => {
    const ids = RELAY_IMAGE_MODELS.map((s) => s.id)
    const all = ids.concat(RELAY_VIDEO_MODELS.map((s) => s.id))
    listResult.mockResolvedValue({
      ok: true,
      items: all.map((id) => ({ id, supported_endpoint_types: ['openai'] }))
    })
    const result = await connectRelay({ baseUrl: 'https://api.toapis.cn', apiKey: 'fake' })
    expect(result).toMatchObject({ ok: true, bound: [], tried: [] })
    expect(settings.providers).toHaveLength(2)
    const image = settings.providers.find((p) => p.kind === 'image')!
    expect(image.models.map((m) => m.id)).toEqual([...ids].sort((a, b) => a.localeCompare(b)))
    expect(image.models.every((m) => m.imageApi === 'relay-images')).toBe(true)
    expect(settings.providers.find((p) => p.kind === 'video')?.models).toHaveLength(
      RELAY_VIDEO_MODELS.length
    )
    expect(settings.roles).toEqual({})
    expect(savedKeys).toHaveBeenCalledOnce()
    expect(testProvider).not.toHaveBeenCalled()
    expect(ensureCheckup).not.toHaveBeenCalled()
  })

  it('手填图片中转端点时不向聊天发请求，重新导入后保留默认选择、别名和上传配置', async () => {
    const baseUrl = 'https://relay.example.org/v1/images/generations/'
    const modelId = 'gemini-nano-banana-3-official'
    const input = { baseUrl, modelId, apiKey: 'fake' }
    expect(await connectRelay(input)).toMatchObject({ ok: true, bound: ['image'] })
    expect(listResult).not.toHaveBeenCalled()
    expect(ensureCheckup).not.toHaveBeenCalled()
    const image = settings.providers[0]
    expect(image).toMatchObject({
      kind: 'image',
      baseUrl: 'https://relay.example.org/v1',
      models: [{ id: modelId, imageApi: 'relay-images', imageSizes: ['1K', '2K', '4K', '8K'] }]
    })
    image.imageUploadUrl = 'https://relay.example.org/upload'
    image.models[0].displayName = 'Pinned'
    image.models[0].imageApi = 'openai-images'
    listResult.mockResolvedValue({
      ok: true,
      items: [{ id: modelId }, { id: 'muse-video-2' }, { id: 'muse-image-2' }, { id: 'gpt-chat' }]
    })
    expect(await connectRelay({ baseUrl, apiKey: 'fake' })).toMatchObject({ ok: true, bound: [] })
    expect(settings.providers).toHaveLength(1)
    expect(settings.providers[0].models).toHaveLength(2)
    expect(settings.providers[0].models[0]).toMatchObject({
      displayName: 'Pinned',
      imageApi: 'relay-images'
    })
    expect(settings.providers[0].imageUploadUrl).toBe(image.imageUploadUrl)
    expect(settings.roles.image).toEqual({ providerId: image.id, modelId })
  })

  it('拒绝在手填图片端点混入视频 ID，手填已知图片 ID 不影响同名直连接口', async () => {
    const baseUrl = 'https://relay.example.org/v1'
    expect(
      await connectRelay({
        baseUrl: baseUrl + '/images/generations',
        modelId: 'muse-video-2',
        apiKey: 'test'
      })
    ).toMatchObject({ ok: false, error: { code: 'modelNotFound' } })
    expect(await connectRelay({ baseUrl, modelId: 'gpt-image-2', apiKey: 'test' })).toMatchObject({
      ok: true,
      bound: ['image']
    })
    expect(settings.providers[0].models[0].imageApi).not.toBe('relay-images')
    expect(ensureCheckup).not.toHaveBeenCalled()
  })
  it('完整中转目录只建一个视频来源，不探测、不自动选择型号、不向对话来源泄漏', async () => {
    const ids = RELAY_VIDEO_MODELS.map((spec) => spec.id)
    listResult.mockResolvedValue({
      ok: true,
      items: [
        ...ids.map((id) => ({ id })),
        { id: 'unrecognized', supported_endpoint_types: ['openai-video'] }
      ]
    })
    const result = await connectRelay({ baseUrl: 'https://api.toapis.cn', apiKey: 'fake' })
    expect(result).toMatchObject({ ok: true, bound: [] })
    expect(settings.providers).toHaveLength(1)
    expect(settings.providers[0].models.map((m) => m.id)).toEqual(
      [...ids].sort((a, b) => a.localeCompare(b))
    )
    expect(settings.providers[0].videoApi).toBe('relay-video')
    expect(settings.roles).toEqual({})
    expect(ensureCheckup).not.toHaveBeenCalled()
    expect(testProvider).not.toHaveBeenCalled()
  })

  it('兼容视频端点只导入该账号返回的型号，保留型号大小写', async () => {
    const ids = ['MiniMax-H3-Max-Turbo', 'veo3.1-lite-official', 'viduq3-mix', 'seedance-2-6-flash']
    listResult.mockResolvedValue({ ok: true, items: [...ids.map((id) => ({ id })), ...ITEMS] })
    await connectRelay({ baseUrl: 'https://relay.example/v1/videos/generations', apiKey: 'fake' })
    expect(settings.providers).toHaveLength(1)
    expect(settings.providers[0].models.map((m) => m.id)).toEqual([
      'MiniMax-H3-Max-Turbo',
      'seedance-2-6-flash',
      'veo3.1-lite-official',
      'viduq3-mix'
    ])
    expect(settings.roles.video).toBeUndefined()
    expect(savedKeys).toHaveBeenCalledOnce()
  })

  it.each([
    ['muse-video-2', true],
    ['muse-video-2', false],
    ['kling-4.5-preview', true],
    ['kling-4.5-preview', false]
  ] as const)(
    'ToAPIs 仅导入已适配的视频型号 %s，不发付费探测（手填 %s）',
    async (modelId, manual) => {
      listResult.mockResolvedValue({
        ok: true,
        items: [
          { id: modelId, supported_endpoint_types: ['openai-video'] },
          { id: 'sora-2', supported_endpoint_types: ['openai-video'] }
        ]
      })
      const result = await connectRelay({
        baseUrl: 'https://api.toapis.cn',
        apiKey: 'fake',
        ...(manual ? { modelId } : {})
      })
      expect(result).toMatchObject({ ok: true, bound: ['video'] })
      expect(settings.providers).toMatchObject([
        {
          kind: 'video',
          videoApi: 'relay-video',
          baseUrl: 'https://api.toapis.cn/v1',
          models: [{ id: modelId }]
        }
      ])
      expect(settings.roles).toEqual({
        video: { providerId: 'relay-api-toapis-cn-video', modelId }
      })
      expect(ensureCheckup).not.toHaveBeenCalled()
      expect(testProvider).not.toHaveBeenCalled()
    }
  )

  it('用户填中转根地址后自动识别两种视频型号，共用来源和密钥，不替用户选付费型号', async () => {
    listResult.mockResolvedValue({
      ok: true,
      items: [{ id: 'kling-4.5-preview' }, { id: 'muse-video-2' }]
    })
    await connectRelay({ baseUrl: 'https://api.toapis.com/v1', apiKey: 'fake' })
    expect(settings.providers).toHaveLength(1)
    expect(settings.providers[0].models.map((model) => model.id)).toEqual([
      'kling-4.5-preview',
      'muse-video-2'
    ])
    expect(settings.roles.video).toBeUndefined()
    expect(savedKeys).toHaveBeenCalledOnce()
  })

  it('其他兼容中转站可显式指定视频端点，重新连接也保留协议和绑定', async () => {
    const baseUrl = 'https://relay.example/gateway/v1'
    const modelId = 'kling-4.5-preview'
    listResult.mockResolvedValueOnce({ ok: true, items: [{ id: modelId }, { id: 'gpt-6.2-sol' }] })
    const result = await connectRelay({ baseUrl: baseUrl + '/videos/generations/', apiKey: 'fake' })
    expect(result).toMatchObject({ ok: true, bound: ['video'] })
    expect(settings.providers).toMatchObject([
      {
        id: 'relay-relay-example-video',
        kind: 'video',
        videoApi: 'relay-video',
        baseUrl,
        models: [{ id: modelId }]
      }
    ])
    expect(ensureCheckup).not.toHaveBeenCalled()
    listResult.mockResolvedValueOnce({ ok: true, items: [{ id: modelId }, { id: 'muse-video-2' }] })
    await connectRelay({ baseUrl, apiKey: 'updated' })
    expect(settings.providers).toHaveLength(1)
    expect(settings.providers[0].models).toHaveLength(2)
    expect(settings.roles.video?.modelId).toBe(modelId)
  })

  it('手动填写的视频型号不向未知网关发送聊天探测，给出完整端点即可连接', async () => {
    const input = { baseUrl: 'https://relay.example/v1', apiKey: 'fake', modelId: 'muse-video-2' }
    expect(await connectRelay(input)).toMatchObject({
      ok: false,
      error: { code: 'relayVideoEndpoint' }
    })
    expect(savedKeys).not.toHaveBeenCalled()
    const result = await connectRelay({ ...input, baseUrl: input.baseUrl + '/videos/generations' })
    expect(result).toMatchObject({ ok: true, bound: ['video'] })
    expect(listResult).not.toHaveBeenCalled()
    expect(ensureCheckup).not.toHaveBeenCalled()
    expect(testProvider).not.toHaveBeenCalled()
  })

  it('其他网关出现相同可灵型号时不擅自套用视频中转协议', async () => {
    listResult.mockResolvedValue({
      ok: true,
      items: [{ id: 'kling-4.5-preview', supported_endpoint_types: ['openai-video'] }]
    })
    const result = await connectRelay({ baseUrl: 'https://api.other.example/v1', apiKey: 'fake' })
    expect(result.ok).toBe(false)
    expect(settings.providers).toHaveLength(0)
    expect(savedKeys).not.toHaveBeenCalled()
  })

  it('同一 ToAPIs 地址的对话和视频共用密钥，保留用户已选的视频模型', async () => {
    const original = { providerId: 'existing', modelId: 'other' }
    settings.roles.video = original
    listResult.mockResolvedValue({
      ok: true,
      items: [{ id: 'gpt-6.2-sol' }, { id: 'muse-video-2' }]
    })
    ensureCheckup.mockResolvedValue(passed)
    await connectRelay({ baseUrl: 'https://api.toapis.com/v1', apiKey: 'fake' })
    expect(settings.providers.map((p) => p.kind)).toEqual(['chat', 'video'])
    expect(settings.providers[0].apiKey).toEqual(settings.providers[1].apiKey)
    expect(settings.roles.video).toEqual(original)
    expect(ensureCheckup).toHaveBeenCalledOnce()
  })

  it('手填 Muse 时，未经验证的凭据不会覆盖其他模型正在用的中转密钥', async () => {
    const baseUrl = 'https://api.toapis.cn'
    listResult.mockResolvedValueOnce({ ok: true, items: [{ id: 'gpt-6.2-sol' }] })
    ensureCheckup.mockResolvedValue(passed)
    await connectRelay({ baseUrl, apiKey: 'working' })
    savedKeys.mockClear()
    listResult.mockResolvedValueOnce({ ok: false, error: { code: 'unauthorized' } })
    const result = await connectRelay({ baseUrl, apiKey: 'invalid', modelId: 'muse-video-2' })
    expect(result).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    expect(savedKeys).not.toHaveBeenCalled()
    expect(settings.roles.video).toBeUndefined()
  })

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
