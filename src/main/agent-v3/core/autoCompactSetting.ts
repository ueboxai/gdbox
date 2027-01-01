/**
 * 当前生效的自动压缩阈值设置。
 *
 * 由 `appSettingsManager` 推过来：压缩这边不能静态引它（见 AGENTS.md 第 7 节）。
 * 压缩线每次请求前现算，所以运行中改了设置，下一次请求就生效。
 */
import { AUTO_COMPACT_AUTO, type AutoCompactTokens } from '../../../shared/autoCompact'

let current: AutoCompactTokens = AUTO_COMPACT_AUTO

export function setAutoCompactSetting(value: AutoCompactTokens): void {
  current = value
}

export function getAutoCompactSetting(): AutoCompactTokens {
  return current
}
