/** 远程控制在主进程和渲染层之间共用的类型（#15） */

export type RemoteScope = 'read' | 'operate'

export interface RemoteDevice {
  id: string
  name: string
  scope: RemoteScope
  createdAt: number
  lastSeenAt: number
}

export interface RemotePairing {
  code: string
  scope: RemoteScope
  expiresAt: number
}

/**
 * 中转连接的状态。`noPlan`：用的是官方中转，但没连 Box Plan；`noSecret`：自建中转没填密钥；
 * `unauthorized`：中转不认这把 Key（套餐过期）；`conflict`：主机 id 被别的 Key 占着。
 */
export type RemoteRelayStatus =
  | 'off'
  | 'noPlan'
  | 'noSecret'
  | 'connecting'
  | 'online'
  | 'offline'
  | 'unauthorized'
  | 'conflict'

export interface RemoteRelayState {
  enabled: boolean
  status: RemoteRelayStatus
  /** 自建中转的地址（`https://…`）；空 = 官方中转 */
  customUrl: string
  hasSecret: boolean
  /** 在线时给：手机打开的链接前半段，后面接 `&code=<配对码>` */
  linkBase?: string
}

export interface RemoteAccessState {
  /** 局域网直连 */
  enabled: boolean
  running: boolean
  port: number
  /** 本机的局域网地址，设置页拼配对链接用 */
  addresses: string[]
  /** 启动失败的原因：`EADDRINUSE` / `EACCES` 或原始报错 */
  error?: string
  devices: RemoteDevice[]
  pairings: RemotePairing[]
  relay: RemoteRelayState
}

/** 手机端要渲染层代办的操作。`chatId` 是对话 id（ChatSession.id），不是内核 session id */
export type RemoteCommand =
  /** 新开一条对话并发出第一句。`chatId` 由主进程生成 */
  | { type: 'new'; chatId: string; text: string }
  | { type: 'send'; chatId: string; text: string }
  | { type: 'stop'; chatId: string }
  | {
      type: 'approval'
      chatId: string
      toolCallId: string
      verdict: 'approve' | 'always' | 'reject'
    }
  | {
      type: 'question'
      chatId: string
      toolCallId: string
      action: 'accept' | 'decline' | 'cancel'
      answers?: string[]
    }

export type RemoteCommandMessage = RemoteCommand & { id: string }

export interface RemoteCommandResult {
  ok: boolean
  error?: string
}

/** Rebox 的项目页，面板上「获取 Rebox」打开它 */
export const REBOX_APP_URL = 'https://github.com/ueboxai/box-remote-app'

function ipv4(address: string): number[] | null {
  const parts = address.split('.').map(Number)
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? parts
    : null
}

/**
 * 局域网地址按「手机最可能连得到」排序，去掉肯定连不到的：链路本地 169.254/16、
 * 代理软件的 TUN 网段 198.18/15。家用和办公网常见的 192.168 在前，其次 10、172.16~31。
 */
export function rankLanAddresses(addresses: string[]): string[] {
  const score = (parts: number[]): number => {
    const [a, b] = parts
    if (a === 192 && b === 168) return 0
    if (a === 10) return 1
    if (a === 172 && b >= 16 && b <= 31) return 2
    return 3
  }
  return addresses
    .map((address) => ({ address, parts: ipv4(address) }))
    .filter(({ parts }) => {
      if (!parts) return false
      const [a, b] = parts
      return a !== 127 && !(a === 169 && b === 254) && !(a === 198 && (b === 18 || b === 19))
    })
    .sort((x, y) => score(x.parts!) - score(y.parts!))
    .map(({ address }) => address)
}

/**
 * 拼配对链接（Rebox 协议第 2 节）。一条链接同时带局域网和中转：
 * - 中转在线：`<中转链接>#k=…&code=…&lan=地址:端口,…`
 * - 只有局域网：`http://第一个地址:端口/?code=…&lan=其余地址:端口,…`
 *
 * 手机先并行试所有局域网地址，都不通再走中转。两条路都没有时回 null。
 */
export function buildPairingLink(state: RemoteAccessState, code: string): string | null {
  const lan = state.running && state.enabled ? state.addresses.map((a) => `${a}:${state.port}`) : []
  if (state.relay.linkBase) {
    return `${state.relay.linkBase}&code=${code}${lan.length ? `&lan=${lan.join(',')}` : ''}`
  }
  if (lan.length === 0) return null
  const [first, ...rest] = lan
  return `http://${first}/?code=${code}${rest.length ? `&lan=${rest.join(',')}` : ''}`
}
