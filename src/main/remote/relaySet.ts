/**
 * 同时连几台中转（Rebox 协议 6.5）：官方有海外和大陆两台，主机两边都连，手机自己挑通得快的那台。
 * 这里只管把几台的状态合成设置页看的一份，和拼配对链接里的中转列表。
 */

import type { RelayPlan, RelayStatus } from './relayHost'

export interface RelayEntry {
  origin: string
  status: RelayStatus
  plan: RelayPlan | null
}

/** 有一台在线就算在线；都不在线时先报要用户处理的（Key 不认、ID 冲突、电脑数超了、流量用完） */
export function combinedStatus(entries: RelayEntry[]): RelayStatus {
  if (entries.some((entry) => entry.status === 'online')) return 'online'
  const problem = entries.find((entry) =>
    ['unauthorized', 'conflict', 'hostLimit', 'quota'].includes(entry.status)
  )
  if (problem) return problem.status
  return entries.some((entry) => entry.status === 'connecting') ? 'connecting' : 'offline'
}

/** 每台中转各记各的流量；设置页显示快用完的那台 */
export function combinedPlan(entries: RelayEntry[]): RelayPlan | null {
  const ratio = (plan: RelayPlan): number => (plan.limit > 0 ? plan.used / plan.limit : 0)
  return entries.reduce<RelayPlan | null>(
    (worst, entry) =>
      entry.plan && (!worst || ratio(entry.plan) > ratio(worst)) ? entry.plan : worst,
    null
  )
}

/**
 * 配对链接的前半段：第一台在线中转的网页地址，后面 `relays=` 带上其余中转。
 * 都不在线回 undefined。
 */
export function relayLinkBase(
  entries: RelayEntry[],
  hostId: string,
  key: string
): string | undefined {
  const base = entries.find((entry) => entry.status === 'online')
  if (!base) return undefined
  const others = entries.filter((entry) => entry !== base).map((entry) => entry.origin)
  return `${base.origin}/relay/h/${hostId}/#k=${key}${others.length ? `&relays=${others.join(',')}` : ''}`
}
