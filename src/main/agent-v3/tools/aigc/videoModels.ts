import type { AiProviderSettings } from '../../../ai/types'

/**
 * 视频模型的挑选与报错话术。
 *
 * 与 `imageModels.ts` 是同一套形状，单独一份而不是抽公共的：两边的错误文案要
 * 说清「到哪儿配什么」，而那句话各自不一样；抽成一个带参数的模板之后，改一边
 * 的措辞会牵动另一边，收益抵不上。真到第三种模态再说。
 */

export interface VideoModelChoice {
  providerId: string
  modelId: string
  /** 给人看的名字，形如 `火山方舟 Seedance:doubao-seedance-2-5-260628` */
  label: string
}

/** 用途为「视频生成」的 Provider 下的全部模型，按 Provider 顺序排 */
export function listVideoModels(settings: AiProviderSettings): VideoModelChoice[] {
  return settings.providers
    .filter((provider) => provider.kind === 'video')
    .flatMap((provider) =>
      provider.models.map((model) => ({
        providerId: provider.id,
        modelId: model.id,
        label: `${provider.displayName}:${model.id}`
      }))
    )
}

/**
 * 按用户给的字符串挑一个模型。
 *
 * 可以带服务商前缀。同名型号优先采用已绑定的服务商，无法消歧时不发请求。
 * 型号匹配顺序：完全相同 → 忽略大小写相同 → 子串命中。子串这一级对视频尤其有用 ——
 * 用户嘴上说的是「Seedance 2.5」，实际型号是 `doubao-seedance-2-5-260628`，
 * 那串日期后缀谁也记不住。
 */
export function pickVideoModel(
  models: VideoModelChoice[],
  requested: string,
  boundProviderId?: string
): VideoModelChoice | undefined {
  const wanted = requested.trim()
  if (!wanted) return undefined

  const lower = wanted.toLowerCase()
  const explicit = models.find(
    (model) => `${model.providerId}:${model.modelId}`.toLowerCase() === lower
  )
  if (explicit) return explicit
  const named = models.filter((model) => model.label.toLowerCase() === lower)
  if (named.length) return named.length === 1 ? named[0] : undefined
  const exact = models.filter((model) => model.modelId.toLowerCase() === lower)
  const matches = exact.length
    ? exact
    : models.filter((model) => model.modelId.toLowerCase().includes(lower))
  // 多个速度档、版本或官方版可能价格不同，不能按服务商列表的顺序替用户选择。
  if (new Set(matches.map((model) => model.modelId.toLowerCase())).size !== 1) return undefined
  return matches.length === 1
    ? matches[0]
    : matches.find((model) => model.providerId === boundProviderId)
}

/** 挑不到时给模型看的话。带上清单，它下一次才填得对 */
export function describeMissingVideoModel(models: VideoModelChoice[], requested: string): string {
  if (models.length === 0) {
    return (
      `没有找到叫「${requested}」的视频模型，而且当前一个视频模型都没有配置。` +
      '请用户到 设置 → 模型 添加一个用途为「视频生成」的服务商' +
      '（目录里有火山方舟 Seedance、MiniMax 海螺和可灵），' +
      '或通过「中转站」连接用户自己的服务，在「其他用途 → 视频生成」中选择模型。'
    )
  }

  return (
    `无法唯一确定「${requested}」使用的视频服务商和模型。可选的 model 值有 ` +
    `${models.map((model) => `${model.providerId}:${model.modelId}`).join('、')}。` +
    '多家提供相同型号时先请用户选择服务商。省略 model 会使用绑定的型号。'
  )
}
