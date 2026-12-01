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

export interface RemoteAccessState {
  enabled: boolean
  running: boolean
  port: number
  /** 本机的局域网地址，设置页拼配对链接用 */
  addresses: string[]
  /** 启动失败的原因：`EADDRINUSE` / `EACCES` 或原始报错 */
  error?: string
  devices: RemoteDevice[]
  pairings: RemotePairing[]
}

/** 手机端要渲染层代办的操作。`chatId` 是对话 id（ChatSession.id），不是内核 session id */
export type RemoteCommand =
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
