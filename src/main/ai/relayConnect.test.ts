import { describe, expect, it, vi } from 'vitest'

vi.mock('./credentials', () => ({
  saveLiteralKey: vi.fn(async (id: string) => ({ kind: 'literal', id }))
}))
vi.mock('./catalog', () => ({
  PROVIDER_CATALOG: [
    {
      id: 'anthropic',
      kind: 'chat',
      models: [
        { id: 'claude-opus-5-5', contextWindow: 1000000, supportsVision: true, supportsTools: true }
      ]
    },
    { id: 'openai-image', kind: 'image', models: [{ id: 'gpt-image-2', imageApi: 'gpt-images' }] },
    { id: 'openai-embedding', kind: 'embedding', models: [{ id: 'text-embedding-3-large' }] }
  ]
}))
vi.mock('./probe', () => ({
  describeProbeError: (error: unknown) => ({
    code: /401/.test(String(error)) ? 'unauthorized' : 'unknown'
  }),
  modelFromListItem: (item: { id?: unknown }) =>
    item?.id ? { id: String(item.id), supportsTools: true, supportsVision: true } : null
}))

import {
  classifyRelayModel,
  materializeRelay,
  relayBaseCandidates,
  stripRelayEndpoint,
  planRelayProviders,
  preferredCandidates,
  relaySlug
} from './relayConnect'
import type { ProviderConfig } from './types'

describe('stripRelayEndpoint', () => {
  it.each([
    ['https://api.relay.cn/', 'https://api.relay.cn'],
    ['https://api.relay.cn/v1/', 'https://api.relay.cn/v1'],
    ['https://api.relay.cn/v1/chat/completions', 'https://api.relay.cn/v1'],
    ['https://api.relay.cn/v1/messages', 'https://api.relay.cn/v1'],
    ['https://ark.cn-beijing.volces.com/api/v3/models', 'https://ark.cn-beijing.volces.com/api/v3'],
    ['  https://api.relay.cn/proxy/v1  ', 'https://api.relay.cn/proxy/v1']
  ])('%s → %s', (input, expected) => {
    expect(stripRelayEndpoint(input)).toBe(expected)
  })
})

describe('relayBaseCandidates', () => {
  const catalog = [
    'https://open.bigmodel.cn/api/paas/v4',
    'https://ark.cn-beijing.volces.com/api/v3',
    'http://localhost:11434/v1'
  ]
  it.each([
    // 只填主机名：先补 /v1，再试原样
    ['https://api.relay.cn', ['https://api.relay.cn/v1', 'https://api.relay.cn']],
    // 带了 /v1：先原样，再试去掉
    ['https://api.relay.cn/v1', ['https://api.relay.cn/v1', 'https://api.relay.cn']],
    // 粘成完整端点的：先去掉端点
    [
      'https://api.relay.cn/v1/chat/completions',
      ['https://api.relay.cn/v1', 'https://api.relay.cn']
    ],
    // 别的路径或版本段：先原样，再试补 /v1
    [
      'https://ark.cn-beijing.volces.com/api/v3',
      ['https://ark.cn-beijing.volces.com/api/v3', 'https://ark.cn-beijing.volces.com/api/v3/v1']
    ],
    ['https://relay.cn/openai', ['https://relay.cn/openai', 'https://relay.cn/openai/v1']],
    // 只填了官方主机名：目录里同一主机的地址排在后面
    [
      'https://open.bigmodel.cn',
      [
        'https://open.bigmodel.cn/v1',
        'https://open.bigmodel.cn',
        'https://open.bigmodel.cn/api/paas/v4'
      ]
    ],
    // 目录地址和用户给的一样时不重复
    ['http://localhost:11434/v1/', ['http://localhost:11434/v1', 'http://localhost:11434']]
  ])('%s', (input, expected) => {
    expect(relayBaseCandidates(input, catalog)).toEqual(expected)
  })
})

describe('relaySlug', () => {
  it('按主机名生成，端口也算进去', () => {
    expect(relaySlug('https://api.relay.cn')).toBe('api-relay-cn')
    expect(relaySlug('http://localhost:3000')).toBe('localhost-3000')
  })
})

describe('classifyRelayModel', () => {
  const none = (): undefined => undefined

  it('按中转站标的端点类型分组', () => {
    expect(classifyRelayModel('claude', ['anthropic', 'openai'], none)).toBe('anthropic')
    expect(classifyRelayModel('gpt', ['openai-response', 'openai'], none)).toBe('completions')
    expect(classifyRelayModel('codex', ['openai-response'], none)).toBe('responses')
    expect(classifyRelayModel('img', ['image-generation'], none)).toBe('image')
    expect(classifyRelayModel('emb', ['embeddings'], none)).toBe('embedding')
  })

  it('视频、重排、只有 gemini 原生的不收', () => {
    expect(classifyRelayModel('sora', ['openai-video'], none)).toBeNull()
    expect(classifyRelayModel('rr', ['jina-rerank'], none)).toBeNull()
    expect(classifyRelayModel('gem', ['gemini'], none)).toBeNull()
  })

  it('没标端点类型：按目录认用途，认不出当对话', () => {
    const kinds: Record<string, 'image' | 'embedding' | 'video'> = {
      'gpt-image-2': 'image',
      'text-embedding-3-large': 'embedding',
      'sora-2': 'video'
    }
    const lookup = (id: string): 'image' | 'embedding' | 'video' | undefined => kinds[id]
    expect(classifyRelayModel('gpt-image-2', undefined, lookup)).toBe('image')
    expect(classifyRelayModel('text-embedding-3-large', [], lookup)).toBe('embedding')
    expect(classifyRelayModel('sora-2', [], lookup)).toBeNull()
    expect(classifyRelayModel('my-private-model', [], lookup)).toBe('completions')
  })
})

describe('planRelayProviders', () => {
  const items = [
    { id: 'claude-opus-5-5', supported_endpoint_types: ['anthropic', 'openai'] },
    { id: 'gpt-6.2-sol', supported_endpoint_types: ['openai-response', 'openai'] },
    { id: 'gpt-6.2-codex', supported_endpoint_types: ['openai-response'] },
    { id: 'gpt-image-2', supported_endpoint_types: ['image-generation'] },
    { id: 'text-embedding-3-large', supported_endpoint_types: ['embeddings'] },
    { id: 'sora-2', supported_endpoint_types: ['openai-video'] },
    { id: 'claude-opus-5-5', supported_endpoint_types: ['anthropic'] }
  ]

  it('同一把密钥下的模型按用途和协议拆成几个来源', () => {
    const plans = planRelayProviders('https://api.relay.cn/v1', items, [])
    expect(plans.map((p) => [p.id, p.kind, p.protocol, p.baseUrl])).toEqual([
      ['relay-api-relay-cn-claude', 'chat', 'anthropic-messages', 'https://api.relay.cn'],
      ['relay-api-relay-cn', 'chat', 'openai-completions', 'https://api.relay.cn/v1'],
      ['relay-api-relay-cn-responses', 'chat', 'openai-responses', 'https://api.relay.cn/v1'],
      ['relay-api-relay-cn-image', 'image', 'openai-completions', 'https://api.relay.cn/v1'],
      ['relay-api-relay-cn-embedding', 'embedding', 'openai-completions', 'https://api.relay.cn/v1']
    ])
    // 重复的 id 只收一次，视频不收
    expect(plans.flatMap((p) => p.models.map((m) => m.id))).toEqual([
      'claude-opus-5-5',
      'gpt-6.2-sol',
      'gpt-6.2-codex',
      'gpt-image-2',
      'text-embedding-3-large'
    ])
  })

  it('地址不带 /v1 的网关：OpenAI 兼容各路用原地址，Anthropic 那一路也用原地址', () => {
    const plans = planRelayProviders('https://ark.cn-beijing.volces.com/api/v3', items, [])
    expect(new Set(plans.map((p) => p.baseUrl))).toEqual(
      new Set(['https://ark.cn-beijing.volces.com/api/v3'])
    )
  })

  it('目录认得的模型照目录补规格（生图的 imageApi、对话的上下文）', () => {
    const plans = planRelayProviders('https://api.relay.cn/v1', items, [])
    const image = plans.find((p) => p.kind === 'image')?.models[0]
    expect(image).toEqual({ id: 'gpt-image-2', imageApi: 'gpt-images' })
    const claude = plans.find((p) => p.protocol === 'anthropic-messages')?.models[0]
    expect(claude?.contextWindow).toBe(1000000)
  })

  it('已有同 id 的来源：保留显示名和用户改过的模型，只补新模型', () => {
    const existing = [
      {
        id: 'relay-api-relay-cn',
        displayName: '公司中转',
        kind: 'chat',
        protocol: 'openai-completions',
        baseUrl: 'https://api.relay.cn/v1',
        apiKey: { kind: 'none' },
        models: [{ id: 'old-model' }, { id: 'gpt-6.2-sol', displayName: '我的 GPT' }]
      }
    ] as ProviderConfig[]
    const plan = planRelayProviders('https://api.relay.cn/v1', items, existing).find(
      (p) => p.id === 'relay-api-relay-cn'
    )
    expect(plan?.displayName).toBe('公司中转')
    expect(plan?.models.map((m) => m.id)).toEqual(['old-model', 'gpt-6.2-sol'])
    expect(plan?.models[1].displayName).toBe('我的 GPT')
  })
})

describe('materializeRelay', () => {
  it('几个来源共用一把密钥；没填密钥的不存', async () => {
    const plans = planRelayProviders(
      'https://api.relay.cn/v1',
      [
        { id: 'claude-opus-5-5', supported_endpoint_types: ['anthropic'] },
        { id: 'gpt-image-2', supported_endpoint_types: ['image-generation'] }
      ],
      []
    )
    const configs = await materializeRelay('https://api.relay.cn', 'sk-test', plans)
    expect(configs.map((c) => c.apiKey)).toEqual([
      { kind: 'literal', id: 'relay:api-relay-cn' },
      { kind: 'literal', id: 'relay:api-relay-cn' }
    ])
    const local = await materializeRelay('http://localhost:11434', '', plans)
    expect(local[0].apiKey).toEqual({ kind: 'none' })
  })
})

describe('preferredCandidates', () => {
  it('按推荐顺序排，只含中转站上真有的', () => {
    const configs = [
      { id: 'a', kind: 'chat', models: [{ id: 'kimi-k3.1-pro' }, { id: 'random-model' }] },
      { id: 'b', kind: 'chat', models: [{ id: 'claude-opus-5-5' }] },
      { id: 'c', kind: 'image', models: [{ id: 'gpt-image-2' }] }
    ] as ProviderConfig[]
    expect(preferredCandidates(configs, 'chat')).toEqual([
      { providerId: 'b', modelId: 'claude-opus-5-5' },
      { providerId: 'a', modelId: 'kimi-k3.1-pro' }
    ])
    expect(preferredCandidates(configs, 'image')).toEqual([
      { providerId: 'c', modelId: 'gpt-image-2' }
    ])
  })
})
