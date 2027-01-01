/**
 * 精简配置「连接中转站」的整条流程：拉列表 → 拆来源 → 存盘 → 给空着的角色自动挑模型。
 *
 * 角色只在**还空着**时才绑：用户自己选过的不动。对话模型要过体检（能调工具）才绑，
 * 不过就按推荐顺序顺延，最多试三个。图片和视频中转不发付费探测，有多个型号时留给用户选择。
 * 嵌入有便宜的请求，测通才绑。
 */

import type { ModelRole, ProbeFailure, RelayConnectTried } from '../../shared/aiProvider'
import { relayImageSpec } from '../../shared/relayImageModels'
import { deleteLiteralKey, saveLiteralKey } from './credentials'
import { ensureModelCheckup } from './modelCheckup'
import { openModelLearned } from './modelLearned'
import { testProvider } from './probe'
import {
  fetchRelayModels,
  relayVideoModel,
  materializeRelay,
  planRelayProviders,
  preferredCandidates,
  relayBaseCandidates,
  relaySlug,
  stripRelayEndpoint,
  withRelayProviders,
  type RelayListItem
} from './relayConnect'
import { readSettings, updateSettings } from './store'
import type { AiProviderSettings, ProviderConfig } from './types'

export interface RelayConnectInput {
  baseUrl: string
  apiKey: string
  /** 拉不到模型列表时，用户补填的模型 ID */
  modelId?: string
}

export type RelayConnectResult =
  | {
      ok: true
      settings: AiProviderSettings
      providerIds: string[]
      bound: ModelRole[]
      tried: RelayConnectTried[]
    }
  | { ok: false; error: ProbeFailure; needsModelId?: boolean }

const MAX_CHAT_TRIES = 3

function bindIfEmpty(
  role: ModelRole,
  providerId: string,
  modelId: string
): Promise<AiProviderSettings> {
  return updateSettings((settings) =>
    settings.roles[role]
      ? settings
      : { ...settings, roles: { ...settings.roles, [role]: { providerId, modelId } } }
  )
}

async function forgetLearned(configs: readonly ProviderConfig[]): Promise<void> {
  const learned = await openModelLearned().catch(() => null)
  await learned?.forgetProviders(configs.map((config) => config.id))
}

/**
 * 拉不到模型列表、用户只给了一个模型 ID：不知道它走哪种协议，换着发真实请求试。
 * 顺序按中转站上最常见的排。密钥错、连不上、限流这类换协议也一样的失败，试一次就停。
 */
const MANUAL_ENDPOINT_TRIES: readonly string[][] = [['openai'], ['anthropic'], ['openai-response']]
const SAME_ON_ANY_PROTOCOL = new Set<ProbeFailure['code']>([
  'unauthorized',
  'unreachable',
  'timeout',
  'rateLimited',
  'providerServerError'
])
/** 换个地址也一样的失败：密钥错（地址对不对都是 401）、主机连不上、超时。不再试下一个地址 */
const SAME_ON_ANY_BASE = new Set<ProbeFailure['code']>(['unauthorized', 'unreachable', 'timeout'])
/** 只说明「这个地址上没有模型列表」，不说明别的 */
const NO_LIST_HERE = new Set<ProbeFailure['code']>(['listHttpError', 'listEmpty'])

/**
 * 几个候选地址挨个拉模型列表，第一个拉到的就是。都没拉到时报最有用的那个失败：
 * 密钥错、限流这类比「这里没有列表」更该让用户知道。
 */
async function fetchFirstList(
  bases: readonly string[],
  apiKey: string
): Promise<
  { ok: true; base: string; items: RelayListItem[] } | { ok: false; error: ProbeFailure }
> {
  const failures: ProbeFailure[] = []
  for (const base of bases) {
    const listed = await fetchRelayModels(base, apiKey)
    if (listed.ok) return { ok: true, base, items: listed.items }
    failures.push(listed.error)
    if (SAME_ON_ANY_BASE.has(listed.error.code)) break
  }
  return {
    ok: false,
    error: failures.find((item) => !NO_LIST_HERE.has(item.code)) ??
      failures[0] ?? { code: 'unknown' }
  }
}

async function connectSingleModel(
  bases: readonly string[],
  apiKey: string,
  modelId: string
): Promise<RelayConnectResult> {
  // 试的时候密钥先存在一个临时位置：这个中转站原来有能用的密钥的话，没测通之前不能把它盖掉
  const trialKeyId = `relay:${relaySlug(bases[0])}:trial`
  const trialKey = apiKey ? await saveLiteralKey(trialKeyId, apiKey) : ({ kind: 'none' } as const)
  let firstFailure: ProbeFailure | undefined
  // Anthropic 那一路带不带 /v1 都落到同一个地址，试过的不重试
  const triedUrls = new Set<string>()
  try {
    outer: for (const base of bases) {
      for (const endpoints of MANUAL_ENDPOINT_TRIES) {
        const before = await readSettings()
        const plans = planRelayProviders(
          base,
          [{ id: modelId, supported_endpoint_types: endpoints }],
          before.providers
        )
        const attempt = `${plans[0].protocol} ${plans[0].baseUrl}`
        if (triedUrls.has(attempt)) continue
        triedUrls.add(attempt)
        const trial: ProviderConfig[] = plans.map((plan) => ({ ...plan, apiKey: trialKey }))
        // 强制重测：同一个模型几分钟前没通的结论不能挡住这一次（用户多半刚改了什么）
        const checkup = await ensureModelCheckup(trial[0], modelId, true)
        if (checkup.reachable) {
          const configs = await materializeRelay(base, apiKey, plans)
          let settings = await updateSettings((latest) => withRelayProviders(latest, configs))
          await forgetLearned(configs)
          const passed = checkup.tools === 'ok'
          const bound: ModelRole[] = []
          if (passed && !settings.roles.chat) {
            settings = await bindIfEmpty('chat', configs[0].id, modelId)
            bound.push('chat')
          }
          return {
            ok: true,
            settings,
            providerIds: configs.map((config) => config.id),
            bound,
            tried: [{ modelId, passed, ...(passed ? {} : { toolsRejected: true }) }]
          }
        }
        const failure = checkup.failure ?? { code: 'unknown' as const }
        firstFailure ??= failure
        if (SAME_ON_ANY_BASE.has(failure.code)) break outer
        if (SAME_ON_ANY_PROTOCOL.has(failure.code)) continue outer
      }
    }
    return { ok: false, error: firstFailure ?? { code: 'unknown' } }
  } finally {
    if (apiKey) await deleteLiteralKey(trialKeyId).catch(() => {})
  }
}

export async function connectRelay(input: RelayConnectInput): Promise<RelayConnectResult> {
  const address = String(input.baseUrl ?? '').trim()
  const entered = stripRelayEndpoint(address)
  const explicitVideoEndpoint = /\/videos\/generations\/*$/i.test(address)
  const explicitImageEndpoint = /\/images\/generations\/*$/i.test(address)
  const apiKey = String(input.apiKey ?? '').trim()
  const manualId = String(input.modelId ?? '').trim()
  try {
    const url = new URL(entered)
    if (!/^https?:$/.test(url.protocol)) throw new Error('protocol')
  } catch {
    return { ok: false, error: { code: 'unreachable' } }
  }
  const bases = relayBaseCandidates(entered)

  // 媒体模型不走对话试探，也不能付费生成素材来测试密钥。
  const manualImage = !!relayImageSpec(manualId)
  if (
    manualId &&
    ((explicitImageEndpoint && !manualImage) ||
      (explicitVideoEndpoint && !relayVideoModel(manualId)))
  ) {
    return { ok: false, error: { code: 'modelNotFound' } }
  }
  if (manualId && !manualImage && !relayVideoModel(manualId)) {
    return connectSingleModel(bases, apiKey, manualId)
  }

  const current = await readSettings()
  // 手填媒体模型可以免探测新增，但不能用未验证的密钥覆盖同域名其他来源的共用密钥。
  const keyId = `relay:${relaySlug(entered)}`
  const sharedKey = current.providers.some(
    (provider) =>
      provider.kind !== (manualImage ? 'image' : 'video') &&
      provider.apiKey.kind === 'literal' &&
      provider.apiKey.id === keyId
  )
  if (manualId && !apiKey) return { ok: false, error: { code: 'unauthorized' } }
  const listed =
    manualId && !sharedKey
      ? { ok: true as const, base: bases[0], items: [{ id: manualId }] }
      : await fetchFirstList(bases, apiKey)
  if (!listed.ok) {
    return { ok: false, error: listed.error, needsModelId: NO_LIST_HERE.has(listed.error.code) }
  }
  const plans = planRelayProviders(
    listed.base,
    manualId ? [{ id: manualId }] : listed.items,
    current.providers,
    explicitVideoEndpoint,
    explicitImageEndpoint
  )
  if (!plans.length && manualId) return { ok: false, error: { code: 'relayVideoEndpoint' } }
  if (plans.length === 0) return { ok: false, error: { code: 'listEmpty' }, needsModelId: true }
  // 用户明确给了媒体端点时，列模型用的候选地址不能改写提交路径。
  if (explicitVideoEndpoint || explicitImageEndpoint) {
    for (const plan of plans) plan.baseUrl = entered
  }

  const configs = await materializeRelay(listed.base, apiKey, plans)
  let settings = await updateSettings((latest) => withRelayProviders(latest, configs))
  // 重新连过了（多半是换了密钥）：以前试出来的发法作废，从头试
  await forgetLearned(configs)
  const bound: ModelRole[] = []
  const tried: RelayConnectTried[] = []

  if (!settings.roles.chat) {
    for (const candidate of preferredCandidates(configs, 'chat').slice(0, MAX_CHAT_TRIES)) {
      const provider = configs.find(
        (config) => config.id === candidate.providerId
      ) as ProviderConfig
      const checkup = await ensureModelCheckup(provider, candidate.modelId)
      const passed = checkup.reachable && checkup.tools === 'ok'
      tried.push({
        modelId: candidate.modelId,
        passed,
        ...(checkup.failure ? { failure: checkup.failure } : {}),
        ...(checkup.reachable && checkup.tools !== 'ok' ? { toolsRejected: true } : {})
      })
      if (passed) {
        settings = await bindIfEmpty('chat', candidate.providerId, candidate.modelId)
        bound.push('chat')
        break
      }
    }
  }

  const imageSource = configs.find((config) => config.kind === 'image')
  if (
    !settings.roles.image &&
    imageSource?.models.some((model) => model.imageApi === 'relay-images')
  ) {
    // 只看本次账号实际列出的型号，避免自动选中旧配置或替用户挑选付费档位。
    const available = new Set(listed.items.map((item) => String(item.id ?? '').trim()))
    const candidates = imageSource.models.filter((model) => available.has(model.id))
    const modelId = manualId || (candidates.length === 1 ? candidates[0].id : undefined)
    if (modelId) {
      settings = await bindIfEmpty('image', imageSource.id, modelId)
      bound.push('image')
    }
  } else if (!settings.roles.image) {
    const image =
      preferredCandidates(configs, 'image')[0] ??
      configs
        .filter((config) => config.kind === 'image')
        .flatMap((config) =>
          config.models.map((model) => ({ providerId: config.id, modelId: model.id }))
        )[0]
    if (image) {
      settings = await bindIfEmpty('image', image.providerId, image.modelId)
      bound.push('image')
    }
  }

  if (!settings.roles.embedding) {
    const embedding =
      preferredCandidates(configs, 'embedding')[0] ??
      configs
        .filter((config) => config.kind === 'embedding')
        .flatMap((config) =>
          config.models.map((model) => ({ providerId: config.id, modelId: model.id }))
        )[0]
    if (embedding) {
      const provider = configs.find(
        (config) => config.id === embedding.providerId
      ) as ProviderConfig
      const probe = await testProvider(provider, embedding.modelId)
      if (probe.ok) {
        settings = await bindIfEmpty('embedding', embedding.providerId, embedding.modelId)
        bound.push('embedding')
      }
    }
  }

  const video = configs.find((config) => config.kind === 'video')
  if (video && !settings.roles.video) {
    // 单型号沿用中转站的空位自动绑定。多型号由用户在「视频生成」中选择。
    const available = new Set(listed.items.map((item) => String(item.id ?? '').trim()))
    const candidates = video.models.filter((model) => available.has(model.id))
    const modelId = manualId || (candidates.length === 1 ? candidates[0].id : undefined)
    if (modelId) {
      settings = await bindIfEmpty('video', video.id, modelId)
      bound.push('video')
    }
  }

  return { ok: true, settings, providerIds: configs.map((config) => config.id), bound, tried }
}
