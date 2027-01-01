/**
 * 精简配置里的「中转站」：用户只给地址和密钥，这里把一个中转站拆成几个来源并配好角色。
 *
 * 中转站同一把密钥下常常同时有对话、生图、嵌入模型，各走各的接口。new-api 系的中转站
 * 在 `/v1/models` 每一项上标了 `supported_endpoint_types`，据此逐个模型分组（和
 * `providerLink.ts` 对本应用中转站做的是同一件事，这里不限地址）：
 *   - `anthropic` → 对话，`anthropic-messages`（经 OpenAI 兼容格式转一道会丢提示缓存和签名思考块）
 *   - `openai` → 对话，`openai-completions`
 *   - 只有 `openai-response` → 对话，`openai-responses`
 *   - `image-generation` → 生图；`embeddings` → 嵌入
 *   - 视频按 /videos/generations 协议和已支持的型号识别，不能只看 openai-video
 *   - 其余（重排、只有 gemini 原生的）不收：没有通用的调用形状
 * 没标端点类型的中转站，按内置目录认模型 ID 的用途，认不出的当对话模型。
 *
 * 这几个来源共用一把密钥（`relay:<slug>`），id 都以 `relay-<slug>` 开头，精简界面按地址合成一张卡片。
 */

import {
  isKnownMediaRelay,
  mergeListedModel,
  type ModelConfig,
  type ModelRole,
  type ProbeFailure,
  type ProviderKind,
  type ProviderProtocol
} from '../../shared/aiProvider'
import { PROVIDER_CATALOG } from './catalog'
import { relayImageModel, relayImageSpec } from '../../shared/relayImageModels'
import { relayVideoSpec } from './relayVideoModels'
import { saveLiteralKey } from './credentials'
import { describeProbeError, modelFromListItem } from './probe'
import type { AiProviderSettings, ProviderConfig } from './types'

export type RelayBucket =
  | 'anthropic'
  | 'completions'
  | 'responses'
  | 'image'
  | 'embedding'
  | 'video'

interface BucketSpec {
  suffix: string
  label: string
  kind: ProviderKind
  protocol: ProviderProtocol
  /** 用 OpenAI 兼容地址原样；false 是 Anthropic 那一路（见 `anthropicBaseOf`） */
  openAiBase: boolean
}

const BUCKETS: Record<RelayBucket, BucketSpec> = {
  completions: {
    suffix: '',
    label: '',
    kind: 'chat',
    protocol: 'openai-completions',
    openAiBase: true
  },
  anthropic: {
    suffix: '-claude',
    label: ' · Anthropic',
    kind: 'chat',
    protocol: 'anthropic-messages',
    openAiBase: false
  },
  responses: {
    suffix: '-responses',
    label: ' · Responses',
    kind: 'chat',
    protocol: 'openai-responses',
    openAiBase: true
  },
  image: {
    suffix: '-image',
    label: ' · Image',
    kind: 'image',
    protocol: 'openai-completions',
    openAiBase: true
  },
  embedding: {
    suffix: '-embedding',
    label: ' · Embedding',
    kind: 'embedding',
    protocol: 'openai-completions',
    openAiBase: true
  },
  video: {
    suffix: '-video',
    label: ' · Video',
    kind: 'video',
    protocol: 'openai-completions',
    openAiBase: true
  }
}

const BUCKET_ORDER: RelayBucket[] = [
  'anthropic',
  'completions',
  'responses',
  'image',
  'embedding',
  'video'
]

// 仅匹配用户中转站实际提供的型号，不把这些型号或地址注册成内置服务商。
export function relayVideoModel(id: string): ModelConfig | undefined {
  const spec = relayVideoSpec(id)
  if (!spec) return undefined
  const label =
    spec.id === 'muse-video-2'
      ? 'Muse Video 2'
      : spec.family === 'kling45'
        ? 'Kling 4.5 Preview'
        : spec.id
  const seconds = spec.min === spec.max ? String(spec.min) : `${spec.min}–${spec.max}`
  return { id, displayName: `${label} (${spec.resolutions.join(' / ')}, ${seconds} s)` }
}

/**
 * 每种用途自动挑模型的顺序。中转站上有哪个先用哪个；对话模型要过体检（能调工具），
 * 不过就顺延。这是产品维护的清单，换代时跟着内置目录一起改。
 */
export const RELAY_PREFERRED: Record<'chat' | 'image' | 'embedding', readonly string[]> = {
  chat: [
    'claude-opus-5-5',
    'gpt-6.2-sol',
    'claude-sonnet-5-5',
    'deepseek-v4-pro',
    'glm-5.4',
    'kimi-k3.1-pro',
    'qwen-4-max',
    'doubao-seed-2.1-pro'
  ],
  image: [
    'gpt-image-2',
    'doubao-seedream-5-5-261028',
    'doubao-seedream-5-0-pro-260628',
    'gemini-3-pro-image',
    'gemini-3.1-flash-image'
  ],
  embedding: ['text-embedding-3-large', 'text-embedding-3-small']
}

/** 用户粘过来的地址 → 去掉末尾的具体端点（`/chat/completions`、`/models`…），版本段原样保留 */
export function stripRelayEndpoint(input: string): string {
  const url = input.trim().replace(/\/+$/, '')
  return url
    .replace(
      /\/(chat\/completions|completions|messages|responses|models|embeddings|(?:videos|images)\/generations)$/i,
      ''
    )
    .replace(/\/+$/, '')
}

/** 内置目录里走 OpenAI 兼容协议的对话服务商地址：用户只填了主机名时拿来当候选 */
function catalogChatBases(): string[] {
  return PROVIDER_CATALOG.filter(
    (entry) => entry.kind === 'chat' && entry.protocol.startsWith('openai') && !!entry.baseUrl
  ).map((entry) => entry.baseUrl as string)
}

/**
 * 地址要不要带 `/v1`、要带别的版本段（火山 `/api/v3`、智谱 `/api/paas/v4`），各家不一样，
 * 用户也说不清。不猜：按顺序列出几个候选，调用方逐个拿 `/models`（只给模型 ID 时发真实请求）去试，
 * 哪个通用哪个。
 * 1. 用户给的路径原样；只填了主机名时先补 `/v1`（绝大多数中转站是这样）
 * 2. 带 `/v1` 的再试去掉，不带的再试补上
 * 3. 内置目录里同一个主机的官方地址（用户只填了 `https://open.bigmodel.cn` 这种）
 */
export function relayBaseCandidates(
  input: string,
  catalogBases: readonly string[] = catalogChatBases()
): string[] {
  const entered = stripRelayEndpoint(input)
  let url: URL
  try {
    url = new URL(entered)
  } catch {
    return [entered]
  }
  const path = url.pathname.replace(/\/+$/, '')
  const list =
    path === ''
      ? [`${entered}/v1`, entered]
      : /\/v1$/i.test(path)
        ? [entered, entered.replace(/\/v1$/i, '')]
        : [entered, `${entered}/v1`]
  for (const base of catalogBases) {
    try {
      if (new URL(base).host === url.host) list.push(base.replace(/\/+$/, ''))
    } catch {
      /* 目录里的地址都是合法的，这里只是防御 */
    }
  }
  return [...new Set(list)]
}

/** OpenAI 兼容地址 → Anthropic 那一路的地址：Anthropic SDK 自己拼 `/v1/messages` */
function anthropicBaseOf(base: string): string {
  return base.replace(/\/v1$/i, '')
}

/** 根地址 → 来源 id 用的短名 */
export function relaySlug(root: string): string {
  let host = root
  try {
    host = new URL(root).host
  } catch {
    /* 下面按原文处理 */
  }
  return host
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function relayHost(root: string): string {
  try {
    return new URL(root).host
  } catch {
    return root
  }
}

/** 内置目录里认得的模型：id → 用途和那条模型配置（生图要它的 imageApi） */
function catalogModelIndex(): Map<string, { kind: ProviderKind; model: ModelConfig }> {
  const index = new Map<string, { kind: ProviderKind; model: ModelConfig }>()
  for (const entry of PROVIDER_CATALOG) {
    for (const model of entry.models) {
      if (!index.has(model.id)) index.set(model.id, { kind: entry.kind, model })
    }
  }
  return index
}

/** 一个模型归哪一组；收不了的回 null */
export function classifyRelayModel(
  id: string,
  endpoints: unknown,
  catalogKind: (id: string) => ProviderKind | undefined
): RelayBucket | null {
  const types = Array.isArray(endpoints) ? endpoints.map(String) : []
  if (types.length > 0) {
    if (types.includes('image-generation')) return 'image'
    if (types.includes('embeddings')) return 'embedding'
    if (types.includes('anthropic')) return 'anthropic'
    if (types.includes('openai')) return 'completions'
    if (types.includes('openai-response')) return 'responses'
    return null
  }
  const kind = catalogKind(id)
  if (kind === 'image') return 'image'
  if (kind === 'embedding') return 'embedding'
  if (kind === undefined || kind === 'chat') return 'completions'
  return null
}

export interface RelayListItem {
  id?: unknown
  supported_endpoint_types?: unknown
  box_spec?: unknown
}

/**
 * 按列表算出这几个来源（不带密钥，纯函数）。已有同 id 的来源保留它的显示名和模型上的改动，
 * 只补新模型。
 */
export function planRelayProviders(
  base: string,
  items: readonly RelayListItem[],
  existing: readonly ProviderConfig[],
  explicitVideoEndpoint = false,
  explicitImageEndpoint = false
): Array<Omit<ProviderConfig, 'apiKey'>> {
  const index = catalogModelIndex()
  const slug = relaySlug(base)
  const supportsVideo =
    explicitVideoEndpoint ||
    isKnownMediaRelay(base) ||
    existing.some(
      (provider) =>
        provider.id === `relay-${slug}-video` &&
        provider.videoApi === 'relay-video' &&
        provider.baseUrl === base
    )
  const supportsImages =
    explicitImageEndpoint ||
    isKnownMediaRelay(base) ||
    existing.some(
      (provider) =>
        provider.id === `relay-${slug}-image` &&
        provider.baseUrl === base &&
        provider.models.some((model) => model.imageApi === 'relay-images')
    )
  const buckets = new Map<RelayBucket, ModelConfig[]>()
  const seen = new Set<string>()
  for (const item of items) {
    const listed = modelFromListItem(item)
    if (!listed || seen.has(listed.id)) continue
    const video = relayVideoModel(listed.id)
    const image = supportsImages ? relayImageModel(listed.id) : undefined
    if (explicitImageEndpoint && !image) continue
    if (explicitVideoEndpoint && !video) continue
    // 同名型号在另一条路由上可能用完全不同的协议，也不能当作对话模型试调。
    if (video && !supportsVideo) continue
    const bucket = video
      ? 'video'
      : relayImageSpec(listed.id)
        ? 'image'
        : classifyRelayModel(listed.id, item.supported_endpoint_types, (id) => index.get(id)?.kind)
    if (!bucket) continue
    seen.add(listed.id)
    const known = video ?? image ?? index.get(listed.id)?.model
    let model: ModelConfig = listed
    if (bucket === 'image' || bucket === 'embedding' || bucket === 'video') {
      // 对话以外的用不上能力位；目录认得的照目录（生图的 imageApi、嵌入的 embeddingApi）
      model = known ? { ...known } : { id: listed.id }
    } else if (known && !item.box_spec) {
      // 中转站没给规格的，目录认得就照目录：上下文、思考档位、能不能看图
      model = { ...known }
    }
    buckets.set(bucket, [...(buckets.get(bucket) ?? []), model])
  }

  const host = relayHost(base)
  const plans: Array<Omit<ProviderConfig, 'apiKey'>> = []
  for (const bucket of BUCKET_ORDER) {
    const listed = (buckets.get(bucket) ?? []).sort((a, b) => a.id.localeCompare(b.id))
    if (listed.length === 0) continue
    const spec = BUCKETS[bucket]
    const id = `relay-${slug}${spec.suffix}`
    const previous = existing.find((item) => item.id === id)
    const models: ModelConfig[] = [...(previous?.models ?? [])]
    for (const model of listed) {
      const at = models.findIndex((item) => item.id === model.id)
      if (at < 0) models.push(model)
      else if (model.imageApi === 'relay-images') models[at] = { ...models[at], ...model }
      else models[at] = mergeListedModel(models[at], model)
    }
    plans.push({
      id,
      displayName: previous?.displayName ?? `${host}${spec.label}`,
      kind: spec.kind,
      ...(bucket === 'video' ? { videoApi: 'relay-video' } : {}),
      ...(bucket === 'image' && previous?.imageUploadUrl
        ? { imageUploadUrl: previous.imageUploadUrl }
        : {}),
      ...(bucket === 'image' && previous?.imageResolutionTiers
        ? { imageResolutionTiers: true }
        : {}),
      protocol: spec.protocol,
      baseUrl: spec.openAiBase ? base : anthropicBaseOf(base),
      ...(previous?.headers ? { headers: previous.headers } : {}),
      models
    })
  }
  return plans
}

/** 只用一个模型 ID 配（中转站拉不到列表时） */
export function planSingleModel(
  base: string,
  modelId: string,
  existing: readonly ProviderConfig[]
): Array<Omit<ProviderConfig, 'apiKey'>> {
  return planRelayProviders(base, [{ id: modelId }], existing)
}

export type RelayListResult =
  | { ok: true; items: RelayListItem[] }
  | { ok: false; error: ProbeFailure }

export async function fetchRelayModels(base: string, apiKey: string): Promise<RelayListResult> {
  try {
    const response = await fetch(`${base}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(20_000)
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      // 404 多半是这个网关没有 /models：交给界面改问模型 ID，而不是说「模型不存在」
      if (response.status === 404) {
        return { ok: false, error: { code: 'listHttpError', raw: '404' } }
      }
      return { ok: false, error: describeProbeError(new Error(`${response.status} ${body}`)) }
    }
    // 地址不对时不少网关回 200 加一个网页（new-api 根路径就是后台首页）：不是模型列表，按「这个地址没有」算
    let payload: { data?: unknown }
    try {
      payload = JSON.parse(await response.text()) as { data?: unknown }
    } catch {
      return { ok: false, error: { code: 'listHttpError', raw: 'not a model list' } }
    }
    if (!Array.isArray(payload?.data)) {
      return { ok: false, error: { code: 'listHttpError', raw: 'not a model list' } }
    }
    const items = payload.data as RelayListItem[]
    if (items.length === 0) return { ok: false, error: { code: 'listEmpty' } }
    return { ok: true, items }
  } catch (error) {
    return { ok: false, error: describeProbeError(error) }
  }
}

/** 把算好的来源和密钥写进配置。密钥存一份，几个来源共用 */
export async function materializeRelay(
  root: string,
  apiKey: string,
  plans: Array<Omit<ProviderConfig, 'apiKey'>>
): Promise<ProviderConfig[]> {
  const keyRef = apiKey
    ? await saveLiteralKey(`relay:${relaySlug(root)}`, apiKey)
    : ({ kind: 'none' } as const)
  return plans.map((plan) => ({ ...plan, apiKey: keyRef }))
}

export function withRelayProviders(
  settings: AiProviderSettings,
  configs: readonly ProviderConfig[]
): AiProviderSettings {
  let providers = settings.providers
  for (const config of configs) {
    providers = providers.some((item) => item.id === config.id)
      ? providers.map((item) => (item.id === config.id ? config : item))
      : [...providers, config]
  }
  return { ...settings, providers }
}

/** 某种用途按推荐顺序排出来的候选（只含这几个来源里真有的） */
export function preferredCandidates(
  configs: readonly ProviderConfig[],
  use: 'chat' | 'image' | 'embedding'
): Array<{ providerId: string; modelId: string }> {
  const all = configs
    .filter((config) => config.kind === use)
    .flatMap((config) =>
      config.models.map((model) => ({ providerId: config.id, modelId: model.id }))
    )
  return RELAY_PREFERRED[use].flatMap((id) => all.filter((item) => item.modelId === id))
}

export const RELAY_ROLE_OF: Record<'chat' | 'image' | 'embedding', ModelRole> = {
  chat: 'chat',
  image: 'image',
  embedding: 'embedding'
}
