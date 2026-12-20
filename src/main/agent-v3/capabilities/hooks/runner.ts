/**
 * 起一条 hook 命令：JSON 从标准输入进，结果从标准输出、标准错误和退出码出来。
 *
 * 交给系统 shell（Windows 是 `cmd.exe /d /s /c`，其他平台是 `sh -c`），**不依赖 Git Bash**：
 * 纯蓝图工程的机器上可能没装 Git，而 `run_shell_command` 要 bash，这里不能跟着它走。
 *
 * 超时、用户点停都杀**整棵进程树**，并等它真的退出再返回：hook 常常是
 * `python x.py` 再起 `p4`，只杀 shell 会留下孤儿进程继续占着 P4 连接。
 */

import { spawn, type ChildProcess } from 'child_process'

/** 标准输出 / 标准错误各留多少字节。超了截断并标明 */
export const HOOK_OUTPUT_LIMIT = 64 * 1024

/** 全局同时跑的 hook 进程上限。并行工具调用一批十几个，每个再匹配几条 hook */
export const HOOK_CONCURRENCY = 4

export interface HookRunInput {
  command: string
  cwd: string
  env: NodeJS.ProcessEnv
  /** 写进标准输入的内容（UTF-8 JSON） */
  stdin: string
  timeoutMs: number
  signal?: AbortSignal
}

export interface HookRunResult {
  /** 进程退出码。被杀、没起来时为 null */
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  aborted: boolean
  /** 起不来（shell 找不到、cwd 不存在）时的原因 */
  spawnError?: string
  /** 输出超过上限被截断了 */
  truncated: boolean
}

export type HookRunner = (input: HookRunInput) => Promise<HookRunResult>

/** 一个极小的计数信号量。不引新依赖 */
function createLimiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0
  const queue: Array<() => void> = []
  const next = (): void => {
    if (running >= max) return
    const start = queue.shift()
    if (start) start()
  }
  return (task) =>
    new Promise((resolve, reject) => {
      queue.push(() => {
        running++
        task()
          .then(resolve, reject)
          .finally(() => {
            running--
            next()
          })
      })
      next()
    })
}

const limit = createLimiter(HOOK_CONCURRENCY)

/** 杀整棵进程树，等杀完 */
function killTree(child: ChildProcess): Promise<void> {
  const pid = child.pid
  if (pid === undefined) return Promise.resolve()
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      try {
        const killer = spawn('taskkill', ['/F', '/T', '/PID', String(pid)], {
          stdio: 'ignore',
          windowsHide: true
        })
        killer.on('exit', () => resolve())
        killer.on('error', () => resolve())
      } catch {
        resolve()
      }
    })
  }
  try {
    // 非 Windows 上以 detached 起，自成一个进程组，负 pid 杀整组
    process.kill(-pid, 'SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // 已经退了
    }
  }
  return Promise.resolve()
}

/** 按字节收集输出，超过上限就丢掉后面的；最后整体按 UTF-8 解码，不会把一个汉字切成两半 */
function collector(): { push: (chunk: Buffer) => void; text: () => string; over: () => boolean } {
  const chunks: Buffer[] = []
  let size = 0
  let overflow = false
  return {
    push: (chunk) => {
      if (size >= HOOK_OUTPUT_LIMIT) {
        overflow = true
        return
      }
      const room = HOOK_OUTPUT_LIMIT - size
      if (chunk.length > room) overflow = true
      const kept = chunk.length > room ? chunk.subarray(0, room) : chunk
      chunks.push(kept)
      size += kept.length
    },
    text: () => Buffer.concat(chunks).toString('utf-8'),
    over: () => overflow
  }
}

function runOnce(input: HookRunInput): Promise<HookRunResult> {
  return new Promise((resolve) => {
    const out = collector()
    const err = collector()
    let timedOut = false
    let aborted = false
    let killing: Promise<void> | undefined
    let child: ChildProcess

    let settled = false
    // 起不来时 `error` 和 `close` 都会来，只认第一次
    const finish = (exitCode: number | null, spawnError?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      input.signal?.removeEventListener('abort', onAbort)
      const done = (): void =>
        resolve({
          exitCode,
          stdout: out.text(),
          stderr: err.text(),
          timedOut,
          aborted,
          truncated: out.over() || err.over(),
          ...(spawnError ? { spawnError } : {})
        })
      if (killing) void killing.then(done)
      else done()
    }

    const stop = (): void => {
      if (!killing) killing = killTree(child)
    }
    const onAbort = (): void => {
      aborted = true
      stop()
    }

    try {
      child = spawn(input.command, {
        cwd: input.cwd,
        env: input.env,
        shell: true,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } catch (error) {
      resolve({
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: false,
        truncated: false,
        spawnError: error instanceof Error ? error.message : String(error)
      })
      return
    }

    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, input.timeoutMs)
    if (input.signal?.aborted) onAbort()
    else input.signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout?.on('data', (chunk: Buffer) => out.push(chunk))
    child.stderr?.on('data', (chunk: Buffer) => err.push(chunk))
    // 脚本不读标准输入就退出时，写入会报 EPIPE。那不是 hook 的错
    child.stdin?.on('error', () => undefined)
    child.on('error', (error) => finish(null, error.message))
    child.on('close', (code) => finish(timedOut || aborted ? null : code))
    child.stdin?.end(input.stdin, 'utf-8')
  })
}

/** 默认的 runner：排队、起进程、收输出 */
export const runHookCommand: HookRunner = (input) => limit(() => runOnce(input))
