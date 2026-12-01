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
