/**
 * Codex app-server 协议里用到的那一小部分。
 *
 * 全量类型可以用 `codex app-server generate-ts --experimental --out <目录>` 生成；这里只抄用到的
 * 字段。版本之间会加字段、加类型，所以读的时候一律按「可能没有」处理。
 */

export interface RpcError {
  code: number
  message: string
  data?: unknown
}

export interface CodexUserInputText {
  type: 'text'
  text: string
  text_elements: never[]
}

export type CodexUserInput = CodexUserInputText | { type: 'localImage'; path: string }

export type CodexApprovalPolicy = 'untrusted' | 'on-request' | 'never'
export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'

export type CodexSandboxPolicy =
  | { type: 'dangerFullAccess' }
  | { type: 'readOnly'; networkAccess: boolean }
  | {
      type: 'workspaceWrite'
      writableRoots: string[]
      networkAccess: boolean
      excludeTmpdirEnvVar: boolean
      excludeSlashTmp: boolean
    }

export interface CodexFileChange {
  path: string
  kind?: { type?: string }
  diff?: string
}

/** 只列了会画到时间线上的类型；别的类型原样忽略 */
export interface CodexItem {
  type: string
  id: string
  clientId?: string | null
  content?: unknown
  text?: string
  command?: string
  cwd?: string
  status?: string
  aggregatedOutput?: string | null
  exitCode?: number | null
  changes?: CodexFileChange[]
  server?: string
  tool?: string
  arguments?: unknown
  result?: { content?: unknown[] } | null
  error?: { message?: string } | null
  query?: string
  path?: string
}

export interface CodexTurn {
  id: string
  status: 'completed' | 'interrupted' | 'failed' | 'inProgress'
  error?: {
    message?: string
    codexErrorInfo?: unknown
    additionalDetails?: string | null
  } | null
}

export interface CodexTokenBreakdown {
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens?: number
  outputTokens: number
}

export interface CodexNotification {
  method: string
  params: Record<string, unknown>
  /** 本地标记。线程内有不止一笔启动尚未拿到回执，通知不能代替回执。 */
  ambiguousStart?: boolean
  /** 收到消息前已知结束或已确认中断。迟到的数据不能参与下一轮的归属判断。 */
  retiredTurn?: boolean
}

export interface CodexServerRequest extends CodexNotification {
  id: number | string
}

/** 这条对话正被别的 Codex 客户端打开着，只有它能往里写 */
export function isActiveWriterError(error: unknown): boolean {
  return /already has an active writer/i.test((error as Error | undefined)?.message ?? '')
}

/** 本机已经没有这条对话的记录（在 Codex 里被删了） */
export function isMissingThreadError(error: unknown): boolean {
  return /no rollout found|thread not found/i.test((error as Error | undefined)?.message ?? '')
}
