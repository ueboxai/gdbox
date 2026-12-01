import { resolveApiKey } from './credentials'
import { readSettings } from './store'
import type { ProviderConfig } from './types'

/**
 * 重排：给一句查询和一组文档，按相关度重新排序。
 *
 * 接口是 `POST {baseUrl}/rerank`，请求 `{ model, query, documents, top_n }`，
 * 响应 `{ results: [{ index, relevance_score }] }`。Jina、Cohere、硅基流动、vLLM、
 * LiteLLM 都是这一个形状，所以不分厂商。
 *
 * 只在召回之后用（知识库检索）：没配、超时、出错都回 null，调用方按原顺序走，
 * 检索本身不能因为重排失败而失败。
 */

/** 检索在用户等着的路径上，重排慢了就不等 */
const RERANK_TIMEOUT_MS = 15_000

export interface RerankHit {
  /** 在传入的 documents 里的下标 */
  index: number
  score: number
}

interface RerankResponse {
  results?: Array<{ index?: unknown; relevance_score?: unknown; score?: unknown }>
  error?: { message?: string } | string
  message?: string
}

function rerankUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/rerank`
}

function errorMessage(body: RerankResponse | null, status: number): string {
  if (typeof body?.error === 'string') return body.error
  if (body?.error?.message) return body.error.message
  if (body?.message) return body.message
  return `重排失败：HTTP ${status}`
}

/**
 * 对显式给定的 provider 发一次重排请求，按分数从高到低返回。
 *
 * 不查角色绑定：「测试连接」传的是还没存盘的草稿。
 *
 * @throws 厂商返回非 2xx 或响应里没有结果时
 */
export async function requestRerank(
  provider: ProviderConfig,
  modelId: string,
  query: string,
  documents: string[],
  timeoutMs: number = RERANK_TIMEOUT_MS
): Promise<RerankHit[]> {
  const apiKey = await resolveApiKey(provider.apiKey)
  const response = await fetch(rerankUrl(provider.baseUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...(provider.headers ?? {})
    },
    body: JSON.stringify({ model: modelId, query, documents, top_n: documents.length }),
    signal: AbortSignal.timeout(timeoutMs)
  })

  let body: RerankResponse | null = null
  try {
    body = (await response.json()) as RerankResponse
  } catch {
    body = null
  }
  if (!response.ok) throw new Error(errorMessage(body, response.status))
  if (!Array.isArray(body?.results)) throw new Error('重排失败：响应里没有 results')

  const seen = new Set<number>()
  const hits: RerankHit[] = []
  for (const item of body.results) {
    const index = Number(item?.index)
    const score = Number(item?.relevance_score ?? item?.score)
    if (!Number.isInteger(index) || index < 0 || index >= documents.length) continue
    if (!Number.isFinite(score) || seen.has(index)) continue
    seen.add(index)
    hits.push({ index, score })
  }
  return hits.sort((a, b) => b.score - a.score)
}

/**
 * 用绑定的重排模型给 documents 排序，回排好的下标。
 *
 * 没绑、绑定失效、请求失败都回 null（失败会记日志）。厂商漏回的文档接在末尾、保持原顺序，
 * 一条都不丢。
 */
export async function rerankDocuments(
  query: string,
  documents: string[]
): Promise<number[] | null> {
  if (documents.length < 2) return null
  const settings = await readSettings()
  const binding = settings.roles.rerank
  if (!binding) return null
  const provider = settings.providers.find((item) => item.id === binding.providerId)
  if (!provider) return null

  try {
    const hits = await requestRerank(provider, binding.modelId, query, documents)
    if (hits.length === 0) return null
    const ordered = hits.map((hit) => hit.index)
    const ranked = new Set(ordered)
    documents.forEach((_, index) => {
      if (!ranked.has(index)) ordered.push(index)
    })
    return ordered
  } catch (error) {
    console.warn(
      '[Rerank] 重排不可用，本次按原顺序:',
      error instanceof Error ? error.message : String(error)
    )
    return null
  }
}
