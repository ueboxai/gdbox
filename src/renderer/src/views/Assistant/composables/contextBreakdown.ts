/**
 * 活动面板上下文块要画的东西：一条整窗口的进度条、两组行、压缩缓冲区和可用空间、四个清单。
 *
 * 纯函数，组件只管画。
 *
 * ## 数从哪来
 *
 * - 总数、窗口、压缩线：`contextUsage`（主进程按 `compaction.ts` 那个数报，压缩判断用的也是它）
 * - 各类比例：`contextComposition`（主进程发请求前按字符估的）
 *
 * 行的 token 数 = 比例 × 总数，所以各行加起来正好等于「已使用」。两份数据各自
 * 在不同时刻上报，比例晚到或缺失时只画总数，不拿上一份对话的比例去凑。
 *
 * 设计稿：`docs/上下文构成-2026-12-13.md` 第 4、5 节。
 */

import {
  DIALOG_PARTS,
  FIXED_PARTS,
  type ContextComposition,
  type ContextPartKey,
  type InjectedKey
} from '@core/shared/contextComposition'
import { AUTO_COMPACT_AUTO, autoCompactThreshold } from '@core/shared/autoCompact'

export interface BreakdownRow {
  key: ContextPartKey
  tokens: number
}

export interface BreakdownGroup {
  key: 'dialog' | 'fixed'
  tokens: number
  rows: BreakdownRow[]
}

export interface ContextBreakdown {
  used: number
  window: number
  /** 两组，各自按大小降序；没有比例数据时是空数组 */
  groups: BreakdownGroup[]
  /** 窗口里自动压缩线以上的那一截 */
  buffer: number
  /** 离压缩线还剩多少，不小于 0 */
  free: number
  deferred: { builtin: number; mcp: number }
  lists: {
    builtin: { category: string; tools: number; tokens: number }[]
    mcp: { server: string; tokens: number; tools: { name: string; tokens: number }[] }[]
    skills: { name: string; tokens: number }[]
    injected: { key: InjectedKey; tokens: number }[]
  }
}

interface UsageInput {
  tokens: number
  contextWindow: number
  compactAt?: number
}

const byTokensDesc = <T extends { tokens: number }>(a: T, b: T): number => b.tokens - a.tokens

export function buildContextBreakdown(
  usage: UsageInput,
  composition: ContextComposition | undefined
): ContextBreakdown {
  const window = Math.max(0, usage.contextWindow)
  const used = Math.max(0, usage.tokens)
  const compactAt = Math.min(
    window,
    // 主进程没报压缩线时（老版本主进程、刚压完）按默认算
    usage.compactAt && usage.compactAt > 0
      ? usage.compactAt
      : autoCompactThreshold(window, AUTO_COMPACT_AUTO)
  )
  const buffer = Math.max(0, Math.round(window - compactAt))
  const free = Math.max(0, Math.round(compactAt - used))

  const scale = (share: number): number => Math.round(Math.max(0, share) * used)

  const group = (key: 'dialog' | 'fixed', parts: readonly ContextPartKey[]): BreakdownGroup => {
    const rows = parts
      .map((part) => ({ key: part, tokens: scale(composition?.shares[part] ?? 0) }))
      .filter((row) => row.tokens > 0)
      .sort(byTokensDesc)
    return { key, tokens: rows.reduce((sum, row) => sum + row.tokens, 0), rows }
  }

  const groups = composition
    ? [group('dialog', DIALOG_PARTS), group('fixed', FIXED_PARTS)].filter((g) => g.rows.length)
    : []

  const lists: ContextBreakdown['lists'] = {
    builtin: (composition?.lists.builtin ?? [])
      .map((item) => ({ category: item.category, tools: item.tools, tokens: scale(item.share) }))
      .filter((item) => item.tokens > 0 || item.tools > 0)
      .sort(byTokensDesc),
    mcp: (composition?.lists.mcp ?? [])
      .map((item) => ({
        server: item.server,
        tokens: scale(item.share),
        tools: item.tools
          .map((tool) => ({ name: tool.name, tokens: scale(tool.share) }))
          .sort(byTokensDesc)
      }))
      .sort(byTokensDesc),
    skills: (composition?.lists.skills ?? [])
      .map((item) => ({ name: item.name, tokens: scale(item.share) }))
      .sort(byTokensDesc),
    injected: (composition?.lists.injected ?? [])
      .map((item) => ({ key: item.key, tokens: scale(item.share) }))
      .filter((item) => item.tokens > 0)
      .sort(byTokensDesc)
  }

  return {
    used,
    window,
    groups,
    buffer,
    free,
    deferred: {
      builtin: Math.max(0, Math.round(composition?.deferred.builtin ?? 0)),
      mcp: Math.max(0, Math.round(composition?.deferred.mcp ?? 0))
    },
    lists
  }
}

/** 占窗口的百分比文字。小到 0.1% 以下写「<0.1%」，别显示成 0.0% 让人以为没有 */
export function formatWindowPercent(tokens: number, window: number): string {
  if (window <= 0 || tokens <= 0) return '0%'
  const pct = (tokens / window) * 100
  if (pct < 0.1) return '<0.1%'
  return `${pct.toFixed(1)}%`
}
