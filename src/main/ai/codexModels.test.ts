/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiProviderSettings, ProviderConfig } from './types'

let settings: AiProviderSettings
const resolveApiKey = vi.fn()

vi.mock('./credentials', () => ({ resolveApiKey }))
vi.mock('./store', () => ({
  readSettings: async () => settings,
  updateSettings: async (change: (current: AiProviderSettings) => AiProviderSettings) =>
    (settings = change(settings))
}))

const { codexModelFromListItem, fetchCodexModels, mergeCodexModels, refreshCodexModels } =
  await import('./codexModels')

/** 账号 id 在 JWT 的 claim 里；签名部分不校验 */
const token = (accountId = 'acc-1'): string =>
  [
    'h',
    Buffer.from(
      JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: accountId } })
    ).toString('base64url'),
    's'
  ].join('.')

const levels = (...efforts: string[]): Array<{ effort: string }> =>
  efforts.map((effort) => ({ effort }))

const codex: ProviderConfig = {
  id: 'chatgpt',
  displayName: 'Codex',
  kind: 'chat',
  protocol: 'openai-codex-responses',
  baseUrl: 'https://chatgpt.com/backend-api/codex',
  apiKey: { kind: 'oauth', provider: 'chatgpt', id: 'provider:chatgpt' },
  models: [{ id: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', contextWindow: 272_000 }]
}

const payload = {
  models: [
    {
      slug: 'gpt-6.2-sol',
      display_name: 'GPT-6.2-Sol',
      visibility: 'list',
      priority: 2,
      context_window: 500_000,
      input_modalities: ['text', 'image'],
      supported_reasoning_levels: levels('low', 'medium', 'high', 'xhigh', 'max', 'ultra')
    },
    { slug: 'codex-auto-review', visibility: 'hide', priority: 13 },
    {
      slug: 'gpt-6.3-astra',
      display_name: 'GPT-6.3-Astra',
      visibility: 'list',
      priority: 1,
      context_window: 272_000,
      input_modalities: ['text', 'image', 'audio'],
      supported_reasoning_levels: levels('low', 'medium', 'high', 'xhigh', 'max')
    }
  ]
}

const okFetch = (body: unknown = payload): typeof fetch =>
  vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch

beforeEach(() => {
  settings = { version: 3, providers: [structuredClone(codex)], roles: {} }
  resolveApiKey.mockReset()
  resolveApiKey.mockResolvedValue(token())
})

describe('codexModelFromListItem', () => {
  it('思考档位照接口列的写，没列的和 off 写成不存在', () => {
    const model = codexModelFromListItem(payload.models[0])
    expect(model?.thinkingLevelMap).toEqual({
      off: null,
      minimal: null,
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: 'xhigh',
      max: 'max'
    })
    expect(model).toMatchObject({
      id: 'gpt-6.2-sol',
      displayName: 'GPT-6.2-Sol',
      contextWindow: 500_000,
      supportsVision: true,
      supportsTools: true,
      supportsReasoning: true
    })
  })

  it('不在选择器里列出的模型不要', () => {
    expect(codexModelFromListItem(payload.models[1])).toBeNull()
  })

  it('不收图片的不标看图', () => {
    expect(
      codexModelFromListItem({ slug: 'x', visibility: 'list', input_modalities: ['text'] })
        ?.supportsVision
    ).toBe(false)
  })
})

describe('fetchCodexModels', () => {
  it('带令牌、账号 id 和足够大的客户端版本，按官方顺序回列出的模型', async () => {
    const fetchImpl = okFetch()
    const models = await fetchCodexModels(codex, fetchImpl)
    expect(models.map((model) => model.id)).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol'])

    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(url).toBe('https://chatgpt.com/backend-api/codex/models?client_version=999.0.0')
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${token()}`,
      'chatgpt-account-id': 'acc-1'
    })
  })

  it('HTTP 失败抛出带状态码的错误', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('', { status: 401 })
    ) as unknown as typeof fetch
    await expect(fetchCodexModels(codex, fetchImpl)).rejects.toMatchObject({ status: 401 })
  })

  it('令牌里没有账号 id 时不发请求', async () => {
    resolveApiKey.mockResolvedValue('not-a-jwt')
    const fetchImpl = okFetch()
    await expect(fetchCodexModels(codex, fetchImpl)).rejects.toThrow()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('mergeCodexModels', () => {
  it('列出的排前面并更新能力，显示名留已有的；没列出的留在后面', () => {
    const merged = mergeCodexModels(
      [{ id: 'gpt-6.2-sol', displayName: '我的 Sol', contextWindow: 272_000 }, { id: 'my-model' }],
      [
        { id: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra' },
        { id: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', contextWindow: 500_000 }
      ]
    )
    expect(merged).toEqual([
      { id: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra' },
      { id: 'gpt-6.2-sol', displayName: '我的 Sol', contextWindow: 500_000 },
      { id: 'my-model' }
    ])
  })
})

describe('refreshCodexModels', () => {
  it('把官方清单并进 Codex 来源', async () => {
    await refreshCodexModels(okFetch())
    const models = settings.providers[0].models
    expect(models.map((model) => model.id)).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol'])
    expect(models[1]).toMatchObject({ displayName: 'GPT-6.2 Sol', contextWindow: 500_000 })
  })

  it('没有 Codex 来源时不发请求', async () => {
    settings.providers = [{ ...codex, protocol: 'openai-completions', id: 'openai' }]
    const fetchImpl = okFetch()
    await refreshCodexModels(fetchImpl)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('拉不到就保留现有清单', async () => {
    const before = structuredClone(settings)
    const fetchImpl = vi.fn(async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await refreshCodexModels(fetchImpl)
    expect(settings).toEqual(before)
  })

  it('清单没变化时不写盘', async () => {
    await refreshCodexModels(okFetch())
    const after = settings
    await refreshCodexModels(okFetch())
    expect(settings).toBe(after)
  })
})
