/**
 * 和 `codex app-server` 说话：一行一条 JSON，不带 `jsonrpc` 字段。
 *
 * 一个进程服务所有对话，通知和请求都带 `threadId`，由 `service.ts` 分发。
 */

import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { promisify } from 'node:util'

import type { CodexNotification, CodexServerRequest, CodexTurn, RpcError } from './protocol'

export interface CodexStartObserver {
  onLateStart: (turn?: CodexTurn) => void
  done: Promise<void>
}

export class CodexRpcError extends Error {
  constructor(
    readonly method: string,
    readonly rpc: RpcError
  ) {
    super(rpc.message)
    this.name = 'CodexRpcError'
  }
}

/** 进程没了。跟协议报错分开：这种情况重新拉起来就行 */
export class CodexExitedError extends Error {
  constructor(detail: string) {
    super(detail)
    this.name = 'CodexExitedError'
  }
}

export interface CodexTransport {
  stdin: Writable
  stdout: Readable
  onExit: (listener: (detail: string) => void) => void
  kill: () => void
}

export interface CodexClientHandlers {
  onNotification: (message: CodexNotification) => void
  /** 返回值就是回给 Codex 的 `result`；抛错按协议错误回 */
  onRequest: (message: CodexServerRequest) => Promise<unknown>
  onExit: (error: CodexExitedError) => void
}

const STDERR_TAIL = 2000

const listFeatures = async (executable: string): Promise<string> =>
  (
    await promisify(execFile)(executable, ['features', 'list'], {
      windowsHide: true,
      timeout: 10_000
    })
  ).stdout

/**
 * 启动参数。Windows 上用新沙盒（MXC），和 Codex 桌面版一致。
 *
 * 旧沙盒每次执行前要改 `~/.codex/.sandbox-bin` 的权限，那个目录是提权安装时建的、归管理员，
 * 有的电脑上普通权限改不动，批准过的命令就全部执行失败（`helper_sandbox_lock_failed`）。
 * 不认识这个开关的旧版带上它会直接退出，所以先问一声。
 */
export async function codexArgs(
  executable: string,
  platform: NodeJS.Platform = process.platform,
  features: (executable: string) => Promise<string> = listFeatures
): Promise<string[]> {
  if (platform !== 'win32') return ['app-server']
  const known = await features(executable).catch(() => '')
  return /^prefer_mxc\s+(?!\s|removed)/m.test(known)
    ? ['-c', 'features.prefer_mxc=true', 'app-server']
    : ['app-server']
}

export function spawnCodex(executable: string, args: string[]): CodexTransport {
  const child = spawn(executable, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  })
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_TAIL)
  })
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    onExit: (listener) => {
      child.once('error', (error) => listener(error.message))
      child.once('exit', (code, signal) =>
        listener(stderr.trim() || `Codex exited (${signal ?? code ?? 'unknown'})`)
      )
    },
    kill: () => {
      child.kill()
    }
  }
}

export class CodexClient {
  private nextId = 0
  private readonly pending = new Map<
    number,
    {
      timer: ReturnType<typeof setTimeout>
      method: string
      resolve: (value: unknown) => void
      reject: (error: Error) => void
    }
  >()
  private exited: CodexExitedError | null = null
  // 超时后仍要把迟到的回执交给原调用，不能按线程号转给后来的任务。
  private readonly starts = new Map<
    number,
    {
      threadId: string
      observed?: string
      superseded?: boolean
      onLateStart?: (turn?: CodexTurn) => void
    }
  >()
  private readonly retired = new Set<string>()
  private readonly interrupts = new Map<string, Promise<unknown>>()

  constructor(
    private readonly transport: CodexTransport,
    private readonly handlers: CodexClientHandlers
  ) {
    createInterface({ input: transport.stdout }).on('line', (line) => this.receive(line))
    // 进程刚退出时往里写会报 EPIPE，没人接就把主进程带崩
    transport.stdin.on('error', () => undefined)
    transport.onExit((detail) => this.close(detail))
  }

  get alive(): boolean {
    return this.exited === null
  }

  request<T>(method: string, params: unknown, observer?: CodexStartObserver): Promise<T> {
    if (method === 'turn/interrupt') {
      const { threadId, turnId } = params as { threadId: string; turnId: string }
      const key = threadId + '\0' + turnId
      if (this.retired.has(key)) return Promise.resolve({} as T)
      // 清理旧任务和用户叫停可能同时发生。共享真实回执，发出请求不等于已经停下。
      const pending = this.interrupts.get(key)
      if (pending) return pending as Promise<T>
      // 只在原进程重试，避免进程退出后为了清理旧任务再启动一个 Codex。
      const stopping = this.rpc<T>(method, params)
        .catch(() => (this.retired.has(key) ? ({} as T) : this.rpc<T>(method, params)))
        .then((result) => {
          this.retire(key)
          return result
        })
        .finally(() => this.interrupts.delete(key))
      this.interrupts.set(key, stopping)
      return stopping
    }
    return this.rpc<T>(method, params, observer)
  }

  private retire(id: string): void {
    this.retired.add(id)
    if (this.retired.size > 256) this.retired.delete(this.retired.values().next().value!)
  }

  private rpc<T>(method: string, params: unknown, observer?: CodexStartObserver): Promise<T> {
    if (this.exited) return Promise.reject(this.exited)
    const id = ++this.nextId
    if (method === 'turn/start') {
      const threadId = (params as { threadId?: string }).threadId
      if (threadId) {
        // 已看到启动且确认中断的旧轮次，即使启动回执丢了也不再与新任务竞争。
        // 没认出身份的旧任务仍要等自己的 RPC 回执，不能猜测下一条通知属于谁。
        for (const [previous, earlier] of this.starts) {
          if (earlier.threadId !== threadId) continue
          if (earlier.observed && this.retired.has(threadId + '\0' + earlier.observed)) {
            this.starts.delete(previous)
          } else earlier.superseded = true
        }
        this.starts.set(id, { threadId, onLateStart: observer?.onLateStart })
        // 只有输出和终态、没有 started 时，由确认归属的调用方释放这一条请求。
        // 未确认停止时仍要接收迟到的回执，不能在 RPC 超时或 UI 收尾时清掉。
        if (observer) void observer.done.then(() => this.starts.delete(id))
      }
    }
    return new Promise<T>((resolve, reject) => {
      // 只限制 RPC 回执等待，不限制模型执行一轮的时长。
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return
        const error = new Error(`Codex request timed out: ${method}`)
        error.name = 'TimeoutError'
        reject(error)
      }, 120_000)
      timer.unref?.()
      this.pending.set(id, { method, timer, resolve: resolve as (value: unknown) => void, reject })
      this.write({ id, method, params })
    })
  }

  notify(method: string): void {
    this.write({ method })
  }

  kill(): void {
    this.transport.kill()
    this.close('Codex stopped')
  }

  private write(message: unknown): void {
    if (this.exited) return
    this.transport.stdin.write(`${JSON.stringify(message)}\n`)
  }

  private receive(line: string): void {
    let message: { id?: number | string; method?: string; params?: unknown } & {
      result?: unknown
      error?: RpcError
    }
    try {
      message = JSON.parse(line)
    } catch {
      return
    }

    if (message.method === undefined) {
      const id = message.id as number
      const waiting = this.pending.get(id)
      const start = this.starts.get(id)
      this.starts.delete(id)
      if (!waiting) {
        if (!start) return
        const turn = (message.result as { turn?: CodexTurn } | undefined)?.turn
        if (start.onLateStart && !start.superseded) {
          start.onLateStart(turn)
          return
        }
        if (turn?.id && (!turn.status || turn.status === 'inProgress')) {
          void this.request('turn/interrupt', { threadId: start.threadId, turnId: turn.id }).catch(
            (error: unknown) => console.warn('[Codex] 中断迟到的任务失败', error)
          )
        }
        return
      }
      this.pending.delete(id)
      clearTimeout(waiting.timer)
      if (message.error) waiting.reject(new CodexRpcError(waiting.method, message.error))
      else waiting.resolve(message.result)
      return
    }

    const params = (message.params ?? {}) as Record<string, unknown>
    const turn = params.turn as CodexTurn | undefined
    const from = turn?.id ?? params.turnId
    const key = String(params.threadId) + '\0' + String(from)
    const retired = !!from && this.retired.has(key)
    if (message.id === undefined) {
      const notification: CodexNotification = { method: message.method, params }
      if (retired) notification.retiredTurn = true
      if (turn?.id && (message.method === 'turn/started' || message.method === 'turn/completed')) {
        if (message.method === 'turn/started' && (retired || this.interrupts.has(key))) return
        if (message.method === 'turn/completed') this.retire(key)
        const starts = [...this.starts].filter(([, item]) => item.threadId === params.threadId)
        if (starts.some(([, item]) => item.superseded)) notification.ambiguousStart = true
        else if (starts.length === 1) {
          const [id, start] = starts[0]
          if (message.method === 'turn/started') start.observed = turn.id
          else if (start.observed === turn.id) this.starts.delete(id)
        }
      }
      this.handlers.onNotification(notification)
      return
    }

    const id = message.id
    // Codex 在等这条的答复，哪怕处理时出错也得回，否则那一轮就永远停在这里
    Promise.resolve()
      .then(() => {
        if (retired) throw new Error('Inactive Codex turn')
        return this.handlers.onRequest({ id, method: message.method as string, params })
      })
      .then((result) => this.write({ id, result }))
      .catch((error: unknown) =>
        this.write({
          id,
          error: { code: -32601, message: error instanceof Error ? error.message : String(error) }
        })
      )
  }

  private close(detail: string): void {
    if (this.exited) return
    this.exited = new CodexExitedError(detail)
    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timer)
      waiting.reject(this.exited)
    }
    this.pending.clear()
    this.starts.clear()
    this.retired.clear()
    this.interrupts.clear()
    this.handlers.onExit(this.exited)
  }
}
