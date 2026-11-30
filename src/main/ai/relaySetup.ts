/**
 * 精简配置「连接中转站」的整条流程：拉列表 → 拆来源 → 存盘 → 给空着的角色自动挑模型。
 *
 * 角色只在**还空着**时才绑：用户自己选过的不动。对话模型要过体检（能调工具）才绑，
 * 不过就按推荐顺序顺延，最多试三个；生图没有不花钱的测试请求，直接绑；嵌入有便宜的
 * 请求，测通才绑。
 */

import type { ModelRole, ProbeFailure, RelayConnectTried } from '../../shared/aiProvider'
import { deleteLiteralKey, saveLiteralKey } from './credentials'
import { ensureModelCheckup } from './modelCheckup'
import { openModelLearned } from './modelLearned'
import { testProvider } from './probe'
import {
  fetchRelayModels,
  materializeRelay,
  normalizeRelayRoot,
  planRelayProviders,
  preferredCandidates,
  relaySlug,
  withRelayProviders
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

async function connectSingleModel(
  root: string,
  apiKey: string,
  modelId: string
): Promise<RelayConnectResult> {
  // 试的时候密钥先存在一个临时位置：这个中转站原来有能用的密钥的话，没测通之前不能把它盖掉
  const trialKeyId = `relay:${relaySlug(root)}:trial`
  const trialKey = apiKey ? await saveLiteralKey(trialKeyId, apiKey) : ({ kind: 'none' } as const)
  let firstFailure: ProbeFailure | undefined
  try {
    for (const endpoints of MANUAL_ENDPOINT_TRIES) {
      const before = await readSettings()
      const plans = planRelayProviders(
        root,
        [{ id: modelId, supported_endpoint_types: endpoints }],
        before.providers
      )
      const trial: ProviderConfig[] = plans.map((plan) => ({ ...plan, apiKey: trialKey }))
      // 强制重测：同一个模型几分钟前没通的结论不能挡住这一次（用户多半刚改了什么）
      const checkup = await ensureModelCheckup(trial[0], modelId, true)
      if (checkup.reachable) {
        const configs = await materializeRelay(root, apiKey, plans)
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
      firstFailure ??= checkup.failure ?? { code: 'unknown' }
      if (checkup.failure && SAME_ON_ANY_PROTOCOL.has(checkup.failure.code)) break
    }
    return { ok: false, error: firstFailure ?? { code: 'unknown' } }
  } finally {
    if (apiKey) await deleteLiteralKey(trialKeyId).catch(() => {})
  }
}

export async function connectRelay(input: RelayConnectInput): Promise<RelayConnectResult> {
  const root = normalizeRelayRoot(String(input.baseUrl ?? ''))
  const apiKey = String(input.apiKey ?? '').trim()
  const manualId = String(input.modelId ?? '').trim()
  try {
    const url = new URL(root)
    if (!/^https?:$/.test(url.protocol)) throw new Error('protocol')
  } catch {
    return { ok: false, error: { code: 'unreachable' } }
  }

  if (manualId) return connectSingleModel(root, apiKey, manualId)

  const current = await readSettings()
  const listed = await fetchRelayModels(root, apiKey)
  if (!listed.ok) {
    const code = listed.error.code
    return {
      ok: false,
      error: listed.error,
      needsModelId: code === 'listHttpError' || code === 'listEmpty'
    }
  }
  const plans = planRelayProviders(root, listed.items, current.providers)
  if (plans.length === 0) return { ok: false, error: { code: 'listEmpty' }, needsModelId: true }

  const configs = await materializeRelay(root, apiKey, plans)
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

  if (!settings.roles.image) {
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

  return { ok: true, settings, providerIds: configs.map((config) => config.id), bound, tried }
}
