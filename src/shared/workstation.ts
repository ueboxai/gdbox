/** 云端工作台：主进程和渲染层共用的类型。设计见 docs/云端工作台设计-2026-12-08.md */

export type WorkstationPermission = 'ask' | 'auto-edit' | 'yolo'
export const WORKSTATION_PERMISSIONS: readonly WorkstationPermission[] = [
  'ask',
  'auto-edit',
  'yolo'
]

export type WorkstationRunState = 'idle' | 'queued' | 'running' | 'awaiting_approval'

export interface WorkstationView {
  id: string
  name: string
  permission: WorkstationPermission
  archived: boolean
  state: WorkstationRunState
  /** 秒 */
  created: number
}

export interface WorkstationDevice {
  id: string
  name: string
  /** 是不是这台电脑自己 */
  current: boolean
  seen: number
}

/**
 * 设置页每个操作都拿回整份状态。`error` 是这次操作失败的原因（给人看的），
 * `offline` 表示连接还在但服务器这会儿连不上。
 */
export interface WorkstationState {
  connected: boolean
  serverUrl: string
  deviceName: string
  workstations: WorkstationView[]
  devices: WorkstationDevice[]
  offline?: boolean
  error?: string
}

/** 服务器事件。界面上的工作台对话完全由它们拼出来，见 `workstationTimeline.ts` */
export interface WorkstationEvent {
  seq: number
  workstation: string
  task: string | null
  kind: string
  data: Record<string, unknown>
  created: number
}

/** 对话里的操作：成功带数据，失败带原因（同 `WorkstationState.error` 的取值） */
export type WorkstationResult<T> = { ok: true; data: T } | { ok: false; error: string }

/**
 * 服务器地址。公网地址必须 HTTPS；本机和局域网私有地址允许 HTTP —— 自建服务器
 * 常在家里或办公室局域网里，没有证书，令牌不出局域网。
 */
export function normalizeServerUrl(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  if (url.username || url.password || url.search || url.hash) return null
  if (url.protocol === 'http:' && !isPrivateHost(url.hostname)) return null
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`
}

function isPrivateHost(host: string): boolean {
  if (host === 'localhost' || host === '[::1]' || host.endsWith('.localhost')) return true
  const parts = host.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return false
  const [a, b] = parts
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}
