/**
 * 上下文用到多少就自动压缩。用户在活动面板的「上下文」里改。
 *
 * 主进程按它触发压缩，界面按它画压缩线，两边共用这一份算法。
 */

/** 用满窗口的多少就压，理由见 `agent-v3/core/compaction.ts` */
export const COMPACT_AT_RATIO = 0.85

/** 给摘要 prompt 和输出留的余量，小窗口下由它决定压缩线 */
export const COMPACT_RESERVE_TOKENS = 16_384

/** 「自动」存成 0，以后调默认值时没改过设置的人跟着走 */
export const AUTO_COMPACT_AUTO = 0

/** 「自动」对应的上限 */
export const AUTO_COMPACT_DEFAULT_TOKENS = 400_000

/** 下拉里的选项，按显示顺序 */
export const AUTO_COMPACT_OPTIONS = [
  AUTO_COMPACT_AUTO,
  1_000_000,
  500_000,
  400_000,
  300_000
] as const

export type AutoCompactTokens = (typeof AUTO_COMPACT_OPTIONS)[number]

/** 不在选项里的值（旧配置没有这一项、被手改坏）一律按「自动」 */
export function normalizeAutoCompactTokens(value: unknown): AutoCompactTokens {
  return AUTO_COMPACT_OPTIONS.find((option) => option === value) ?? AUTO_COMPACT_AUTO
}

/** 设置对应的 token 上限 */
export function autoCompactLimit(setting: AutoCompactTokens): number {
  return setting === AUTO_COMPACT_AUTO ? AUTO_COMPACT_DEFAULT_TOKENS : setting
}

/**
 * 这个窗口下超过多少 token 就压。
 *
 * 取比例线、用户设的上限和固定余量线里**最早的那个**。选得比窗口还大也不会
 * 撞上厂商的上限；小窗口（8K、32K）下 85% 反而比「窗口 - 16K」更晚，那时
 * 仍该按余量走，否则摘要 prompt 自己就放不下。
 */
export function autoCompactThreshold(contextWindow: number, setting: AutoCompactTokens): number {
  return Math.min(
    contextWindow * COMPACT_AT_RATIO,
    autoCompactLimit(setting),
    Math.max(contextWindow / 3, contextWindow - COMPACT_RESERVE_TOKENS)
  )
}
