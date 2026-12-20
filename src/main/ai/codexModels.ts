/**
 * Codex（ChatGPT 订阅）的模型清单：从 Codex 后端拉，不靠内置目录。
 *
 * 官方 Codex CLI 用的就是这个接口：`GET {baseUrl}/models?client_version=…`，带订阅令牌和
 * `chatgpt-account-id`。回的每一项有 slug、显示名、是否在选择器里列出（`visibility`）、
 * 上下文窗口、看不看图、支持哪几档思考。内置目录（catalog.generated.ts）里那份只在
 * 拉不到时兜底 —— 它跟着发版走，新模型出来到用户能选上要隔一个版本。
 *
 * `client_version` 是过滤条件：每个模型带 `minimal_client_version`，版本低于它的客户端
 * 拿不到这个模型（2026-12-13 实测：填 0.100.0 只剩一个隐藏模型，0.177.4 才有 gpt-6.3-astra）。
 * 请求真正走的是 pi 内核，跟 Codex CLI 的版本号无关，所以填一个足够大的版本，拿全量。
 * 不传这个参数是 400。
 *
 * 接口不认 If-None-Match（同一个 ETag 照样回 200 和全文），正文 br 压缩后几十 KB，
 * 按 6 小时一次拉，不做缓存。
 *
 * 刷新时机：应用启动后一次、之后每 6 小时一次、登录 Codex 之后立刻一次；「导入模型」按钮
 * 也走这里（probe.ts）。**没有 Codex 来源时一个请求都不发**。
 */

import type { ModelConfig } from '../../shared/aiProvider'
import { resolveApiKey } from './credentials'
import { readSettings, updateSettings } from './store'
import type { AiProviderSettings, ProviderConfig } from './types'

const CLIENT_VERSION = '999.0.0'
const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000
const STARTUP_DELAY_MS = 20_000
/** 接口不报输出上限。Codex 订阅模型一律 128K，与内置目录同值 */
const MAX_OUTPUT_TOKENS = 128_000
/** 我们的通用思考档位里，Codex 后端可能列出的那几档。`off` 对应的 `none` 它从来不列 */
const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

interface CodexListedModel {
  slug?: unknown
  display_name?: unknown
  visibility?: unknown
  priority?: unknown
  context_window?: unknown
  input_modalities?: unknown
  supported_reasoning_levels?: unknown
}

export function isCodexChatProvider(provider: ProviderConfig): boolean {
  return provider.protocol === 'openai-codex-responses' && provider.kind === 'chat'
}

/**
 * 接口里的一项 → 模型配置。不在选择器里列出的（`visibility` 不是 `list`：内部审查模型、
 * 保留型号、官方已经藏起来的旧型号）回 null。
 *
 * 思考档位照接口列的写：列了的存在，没列的写 `null`（这一档不存在）。`off` 一律不存在 ——
 * 接口从来不列 `none`，而 6.1 Sol 起发 `effort: "none"` 是一次 400。
 */
export function codexModelFromListItem(item: CodexListedModel): ModelConfig | null {
  const id = typeof item.slug === 'string' ? item.slug.trim() : ''
  if (!id || item.visibility !== 'list') return null

  const efforts = new Set(
    (Array.isArray(item.supported_reasoning_levels) ? item.supported_reasoning_levels : [])
      .map((level: { effort?: unknown }) => level?.effort)
      .filter((effort): effort is string => typeof effort === 'string')
  )
  const thinkingLevelMap: Record<string, string | null> = { off: null }
  for (const level of THINKING_LEVELS) thinkingLevelMap[level] = efforts.has(level) ? level : null

  const modalities = Array.isArray(item.input_modalities) ? item.input_modalities : []
  const contextWindow =
    typeof item.context_window === 'number' && item.context_window > 0
      ? item.context_window
      : undefined
  return {
    id,
    ...(typeof item.display_name === 'string' && item.display_name.trim()
      ? { displayName: item.display_name.trim() }
      : {}),
    supportsVision: modalities.includes('image'),
    supportsTools: true,
    supportsReasoning: true,
    thinkingLevelMap,
    ...(contextWindow ? { contextWindow } : {}),
    maxOutputTokens: MAX_OUTPUT_TOKENS
  }
}

/** 令牌是 JWT，账号 id 在它的 claim 里。取法与 pi 内核发对话请求时一致 */
function accountIdFromToken(token: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString())
    const id = payload?.['https://api.openai.com/auth']?.chatgpt_account_id
    return typeof id === 'string' && id ? id : null
  } catch {
    return null
  }
}

export class CodexModelsError extends Error {
  constructor(
    readonly status: number | null,
    message: string
  ) {
    super(message)
    this.name = 'CodexModelsError'
  }
}

/** 按接口给的顺序（`priority` 小的在前，和官方选择器一致）回列出的模型 */
export async function fetchCodexModels(
  provider: ProviderConfig,
  fetchImpl: typeof fetch = fetch
): Promise<ModelConfig[]> {
  const token = await resolveApiKey(provider.apiKey)
  const accountId = token ? accountIdFromToken(token) : null
  if (!token || !accountId) throw new CodexModelsError(401, '未登录 Codex，或登录信息里没有账号 id')

  const base = provider.baseUrl.replace(/\/+$/, '')
  const response = await fetchImpl(`${base}/models?client_version=${CLIENT_VERSION}`, {
    headers: {
      ...(provider.headers || {}),
      Authorization: `Bearer ${token}`,
      'chatgpt-account-id': accountId,
      originator: 'unreal-box'
    },
    signal: AbortSignal.timeout(20_000)
  })
  if (!response.ok) {
    throw new CodexModelsError(
      response.status,
      `获取 Codex 模型列表失败（HTTP ${response.status}）`
    )
  }
  const payload = (await response.json()) as { models?: CodexListedModel[] }
  const items = Array.isArray(payload?.models) ? payload.models : []
  const rank = (item: CodexListedModel): number =>
    typeof item.priority === 'number' ? item.priority : Number.MAX_SAFE_INTEGER
  return [...items]
    .sort((a, b) => rank(a) - rank(b))
    .map(codexModelFromListItem)
    .filter((model): model is ModelConfig => model !== null)
}

/**
 * 把拉到的清单并进一个来源的模型列表。
 *
 * - 列出的按官方顺序排在前面；同名的已有模型照接口更新能力位，显示名留已有的（用户可能改过）
 * - 已有、但这次没列出的**留着**，排在后面：可能是用户手填的，也可能是官方刚藏起来、
 *   却还绑在某个角色上的。删掉的话那个角色下次开对话才报错，比多留一行更坏
 */
export function mergeCodexModels(current: ModelConfig[], listed: ModelConfig[]): ModelConfig[] {
  const existing = new Map(current.map((model) => [model.id, model]))
  const merged = listed.map((model) => {
    const previous = existing.get(model.id)
    if (!previous) return model
    return { ...previous, ...model, displayName: previous.displayName ?? model.displayName }
  })
  const listedIds = new Set(listed.map((model) => model.id))
  return [...merged, ...current.filter((model) => !listedIds.has(model.id))]
}

/** 只改 `providerId` 那一个来源；清单没变化时原样返回同一个对象，调用方据此不写盘 */
export function applyCodexModels(
  settings: AiProviderSettings,
  providerId: string,
  listed: ModelConfig[]
): AiProviderSettings {
  let changed = false
  const providers = settings.providers.map((provider) => {
    if (provider.id !== providerId || !isCodexChatProvider(provider)) return provider
    const models = mergeCodexModels(provider.models, listed)
    if (JSON.stringify(models) === JSON.stringify(provider.models)) return provider
    changed = true
    return { ...provider, models }
  })
  return changed ? { ...settings, providers } : settings
}

/**
 * 给每个启用中的 Codex 来源拉一遍清单并落盘。没有 Codex 来源时不发请求。
 * 拉不到（没登录、断网、令牌过期）就保留现有清单，不报错 —— 下一轮再试。
 */
export async function refreshCodexModels(
  fetchImpl: typeof fetch = fetch,
  onlyProviderId?: string
): Promise<void> {
  const providers = (await readSettings()).providers.filter(
    (provider) =>
      isCodexChatProvider(provider) &&
      provider.apiKey.kind === 'oauth' &&
      (!onlyProviderId || provider.id === onlyProviderId)
  )
  for (const provider of providers) {
    try {
      const listed = await fetchCodexModels(provider, fetchImpl)
      if (listed.length === 0) continue
      // 和用户改配置排在同一队里读改写，不拿联网前的快照盖掉这期间的改动
      await updateSettings((settings) => applyCodexModels(settings, provider.id, listed))
    } catch (error) {
      console.warn(`[Codex] ${provider.id} 模型清单没拉到，沿用现有的:`, error)
    }
  }
}

let timers: { startup: NodeJS.Timeout; interval: NodeJS.Timeout } | null = null

export function startCodexModelRefresh(): void {
  if (timers) return
  const tick = (): void => void refreshCodexModels().catch(() => undefined)
  const startup = setTimeout(tick, STARTUP_DELAY_MS)
  const interval = setInterval(tick, REFRESH_INTERVAL_MS)
  startup.unref?.()
  interval.unref?.()
  timers = { startup, interval }
}
