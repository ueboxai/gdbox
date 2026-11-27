import type { CatalogEntry } from '../../shared/aiProvider'
import { GENERATED_CATALOG } from './catalog.generated'

export type { CatalogEntry }

/**
 * 内置 Provider 精选目录。
 *
 * 纯静态数据，**不联网**。社区版承诺离线可用，打开「添加 Provider」不该是
 * 一次对外请求 —— 目录由 `scripts/sync-provider-catalog.mjs` 从 models.dev
 * 生成快照后提交进仓库，发版前跑一次即可。
 *
 * 要增删厂商或改 Base URL，改那个脚本里的 CURATED 清单再重新生成，
 * 不要手改 catalog.generated.ts。
 *
 * 这里给的模型清单只是「开箱可用的常见项」（每家最多 12 个），不追求穷举 ——
 * 用户可以在 Provider 详情里用「导入模型」从厂商的 /models 接口拉全量，
 * 也可以手填。所以清单过期不会让功能不可用，只是少了点默认值。
 */
export const PROVIDER_CATALOG: readonly CatalogEntry[] = GENERATED_CATALOG

export function findCatalogEntry(id: string): CatalogEntry | undefined {
  return PROVIDER_CATALOG.find((entry) => entry.id === id)
}

/**
 * 只凭模型 id 在整份目录里找它的窗口，不看是哪家的。
 *
 * 给目录里对不上服务商的来源用：中转站、自建网关、加第二个同类渠道时自动起名的
 * `anthropic-7`。它们卖的还是同一个模型，窗口是模型的事。
 *
 * 同名模型在几家的窗口不一样时取最大的那条：小的是那个渠道自己的上限
 * （ChatGPT 订阅给 gpt-6.2-sol 的是 272k，OpenAI API 是 1050k），不是模型的。
 * 一样大就取目录里靠前的。
 */
export function findCatalogModelById(modelId: string): CatalogEntry['models'][number] | undefined {
  let best: CatalogEntry['models'][number] | undefined
  for (const entry of PROVIDER_CATALOG) {
    for (const model of entry.models) {
      if (model.id !== modelId || model.contextWindow === undefined) continue
      if (!best || model.contextWindow > (best.contextWindow ?? 0)) best = model
    }
  }
  return best
}
