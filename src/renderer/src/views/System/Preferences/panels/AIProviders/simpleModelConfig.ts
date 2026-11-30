/**
 * 精简配置界面用的几个纯函数：来源怎么合成卡片、粘贴怎么拆、体检结论怎么读。
 *
 * 规则：
 * - 同一个中转站连一次会拆成好几个来源（对话 / Anthropic / 生图 / 嵌入，id 都以 `relay-<slug>` 开头，
 *   见主进程 relayConnect.ts）。对用户它是一个服务商：按地址的主机名合成一张卡片。
 * - 其余来源一个一张卡片。盒子订阅的来源不进卡片：页顶有它自己的卡片。
 */
import type { ModelCheckupView, ProviderView } from '@core/shared/aiProvider'

export interface SourceGroup {
  /** 卡片的稳定键：中转站按主机名，其余按来源 id */
  key: string
  name: string
  providers: ProviderView[]
  /** 中转站：改密钥时按地址重新连接一次 */
  relayRoot: string | null
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** 中转站来源的根地址：去掉末尾的 `/v1`（Anthropic 那一路本来就不带） */
export function relayRootOf(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '').replace(/\/v1$/i, '')
}

export function isRelayProvider(provider: Pick<ProviderView, 'id'>): boolean {
  return provider.id.startsWith('relay-')
}

export function groupSources(
  providers: readonly ProviderView[],
  isPlan: (id: string) => boolean
): SourceGroup[] {
  const groups: SourceGroup[] = []
  for (const provider of providers) {
    if (isPlan(provider.id)) continue
    if (!isRelayProvider(provider)) {
      groups.push({
        key: provider.id,
        name: provider.displayName,
        providers: [provider],
        relayRoot: null
      })
      continue
    }
    const host = hostOf(provider.baseUrl)
    const key = `relay:${host}`
    const existing = groups.find((group) => group.key === key)
    if (existing) existing.providers.push(provider)
    else
      groups.push({
        key,
        name: host,
        providers: [provider],
        relayRoot: relayRootOf(provider.baseUrl)
      })
  }
  return groups
}

/**
 * 粘贴的一段文字里同时有地址和 `sk-` 开头的密钥：拆开分别填。只有一样时不拦，照常粘贴。
 * 中转站后台常把这两样放在一起复制。
 */
export function splitRelayPaste(text: string): { baseUrl: string; apiKey: string } | null {
  const url = text.match(/https?:\/\/[^\s"'`<>，。]+/)?.[0]
  const key = text.match(/\bsk-[A-Za-z0-9_-]{8,}/)?.[0]
  if (!url || !key) return null
  return { baseUrl: url.replace(/[，。,.;；]+$/, ''), apiKey: key }
}

export type CheckupState = 'ok' | 'notools' | 'fail'

/** 体检结论 → 列表上那一个词。没测过回 null（不显示，免得几百行都写着「未检测」） */
export function checkupState(
  checkup: Pick<ModelCheckupView, 'reachable' | 'tools'> | undefined
): CheckupState | null {
  if (!checkup) return null
  if (!checkup.reachable) return 'fail'
  return checkup.tools === 'ok' ? 'ok' : 'notools'
}

export function findCheckup(
  checkups: readonly ModelCheckupView[],
  providerId: string,
  modelId: string
): ModelCheckupView | undefined {
  return checkups.find((item) => item.providerId === providerId && item.modelId === modelId)
}
