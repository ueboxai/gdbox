import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProviderConfig } from './types'

const settings = vi.hoisted(() => ({
  value: {
    providers: [] as ProviderConfig[],
    roles: {} as Record<string, { providerId: string; modelId: string }>
  }
}))

vi.mock('./store', () => ({ readSettings: async () => settings.value }))
vi.mock('./credentials', () => ({ resolveApiKey: async () => 'sk-test' }))

const { requestRerank, rerankDocuments } = await import('./rerank')

const PROVIDER: ProviderConfig = {
  id: 'sf-rerank',
  displayName: '硅基流动（重排）',
  kind: 'rerank',
  protocol: 'openai-completions',
  baseUrl: 'https://api.siliconflow.cn/v1/',
  apiKey: { kind: 'none' },
  models: [{ id: 'BAAI/bge-reranker-v2-m3' }]
} as ProviderConfig

let sent: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }>

function stubFetch(status: number, body: unknown): void {
  vi.stubGlobal('fetch', async (input: unknown, init: RequestInit = {}) => {
    sent.push({
      url: String(input),
      body: JSON.parse(String(init.body)),
      headers: init.headers as Record<string, string>
    })
    return new Response(JSON.stringify(body), { status })
  })
}

beforeEach(() => {
  sent = []
  settings.value = { providers: [PROVIDER], roles: {} }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('requestRerank', () => {
  it('打 {base}/rerank，按分数从高到低排，丢掉越界和重复的下标', async () => {
    stubFetch(200, {
      results: [
        { index: 0, relevance_score: 0.1 },
        { index: 2, relevance_score: 0.9 },
        { index: 1, relevance_score: 0.5 },
        { index: 2, relevance_score: 0.3 },
        { index: 7, relevance_score: 1 }
      ]
    })

    const hits = await requestRerank(PROVIDER, 'BAAI/bge-reranker-v2-m3', 'q', ['a', 'b', 'c'])

    expect(hits).toEqual([
      { index: 2, score: 0.9 },
      { index: 1, score: 0.5 },
      { index: 0, score: 0.1 }
    ])
    expect(sent[0].url).toBe('https://api.siliconflow.cn/v1/rerank')
    expect(sent[0].headers.Authorization).toBe('Bearer sk-test')
    expect(sent[0].body).toEqual({
      model: 'BAAI/bge-reranker-v2-m3',
      query: 'q',
      documents: ['a', 'b', 'c'],
      top_n: 3
    })
  })

  it('非 2xx 时抛出厂商给的原因', async () => {
    stubFetch(401, { message: 'Invalid token' })
    await expect(requestRerank(PROVIDER, 'm', 'q', ['a', 'b'])).rejects.toThrow('Invalid token')
  })
})

describe('rerankDocuments', () => {
  it('没绑重排角色时不发请求，回 null', async () => {
    stubFetch(200, { results: [] })
    expect(await rerankDocuments('q', ['a', 'b'])).toBeNull()
    expect(sent).toHaveLength(0)
  })

  it('按重排结果给下标，厂商漏回的接在末尾', async () => {
    settings.value.roles = { rerank: { providerId: 'sf-rerank', modelId: 'm' } }
    stubFetch(200, { results: [{ index: 2, relevance_score: 0.8 }] })
    expect(await rerankDocuments('q', ['a', 'b', 'c'])).toEqual([2, 0, 1])
  })

  it('请求失败回 null，不抛', async () => {
    settings.value.roles = { rerank: { providerId: 'sf-rerank', modelId: 'm' } }
    stubFetch(500, { error: { message: 'boom' } })
    expect(await rerankDocuments('q', ['a', 'b'])).toBeNull()
  })
})
