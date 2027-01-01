/**
 * 云端工作台的 runner：GDBox 在服务器上隐藏运行时，替工作台服务器干活的那一层。
 *
 * 设计见 `docs/云端工作台设计-2026-12-08.md` 第 6.5、7 节，服务器协议见
 * `apps/cloud-bot/README.md`「runner 接口」。
 *
 * ## 为什么不自己起 agent
 *
 * 手机远程控制已经有一条「不经界面驱动对话」的路：主进程给渲染层发 `RemoteCommand`
 * （new / send / stop / approval），再从 `observeAgentRuns` 收运行信号。runner 走同一条路，
 * 所以工作台里的 agent 和桌面上的是同一个：同样的工具、技能、审批档位、运行中插话。
 *
 * ## 一个工作台一条对话
 *
 * 对话 id 记在 userData 里。服务器每派一个任务，就往这条对话里发一句；任务在这条对话
 * 跑完（没有在跑的一轮、没有还没发完的消息）时才算结束。
 *
 * ## 规矩
 *
 * - 服务器回 401：凭据已被换掉，另一个 runner 接手了。立刻停下这一轮并退出，不再做任何事。
 * - 服务器连不上：重试，不丢任务。agent 那一轮照常跑。
 * - 批准等多久由服务器定（`setApprovalTimeoutMs` 把本地超时调长），服务器判过期后这里回拒绝。
 * - 反问（ask_user）服务器还不支持：这里回「你自己定」并把问题作为进度报上去，agent 按自己的判断继续。
 *   回「取消」的话它会停下来等人，任务就断在那儿了。
 */

import { randomUUID } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import type {
  RemoteCommand,
  RemoteCommandResult,
  RemoteProjectRef
} from '../../shared/remoteAccess'
import type { AgentRunObserver, AgentRunSignal } from '../agent-v3/host/runObserver'

export const RUNNER_TOKEN_ENV = 'GDBOX_RUNNER_TOKEN'
export const RUNNER_PROVIDER_ID = 'gdbox-workstation-server'

/** 运行中发的消息可能要等这一轮收尾才发得出去，给足时间 */
const SEND_TIMEOUT_MS = 10 * 60_000
const LONG_POLL_S = 25
const RETRY_MS = 3_000
/** 批准的过期由服务器判，本地只兜一个很长的底 */
const LOCAL_APPROVAL_TIMEOUT_MS = 24 * 60 * 60_000
/** 服务器收的回复上限（`store.py` 的 finish）。超了整次结束会被拒收 */
const REPLY_LIMIT = 50_000
/** 进度事件的上限（服务器是 64000 字节的 JSON）。中文一个字三字节，留足余量 */
const PROGRESS_TEXT_LIMIT = 8_000
/**
 * 能在工作台外面留下结果的工具（推送、发请求、改别处的东西）。runner 看不到它们具体做了什么，
 * 只能如实说用过：停止撤不回这些，回执里得让用户知道
 */
const OUTWARD_TOOLS = new Set(['run_shell_command', 'browser_interact'])
const isOutward = (tool: string): boolean => OUTWARD_TOOLS.has(tool) || tool.startsWith('mcp_')
const RESUME_PREFIX =
  '上一次执行被中断了（服务器重启或执行进程退出）。先检查项目当前的状态，再继续完成这件事：\n\n'

export interface RunnerTask {
  id: string
  text: string
  permission: 'ask' | 'auto-edit' | 'yolo'
  resumed: boolean
  checkpoint: { chatId?: string } | null
  /** 项目有没有本地副本。没有时，完成的结果由 runner 直接快进到主分支 */
  localCopy?: boolean
}

/** 项目仓库：任务前对齐、任务后提交推送（见 workstation/runnerRepo.ts） */
export interface RunnerRepoLike {
  prepare(): Promise<string>
  complete(
    taskText: string,
    status: FinishStatus,
    localCopy: boolean
  ): Promise<{ kept: string[]; note: string; delivered: boolean }>
}

export interface RunnerControl {
  stop: boolean
  steers: Array<{ id: string; text: string }>
}

export type FinishStatus = 'done' | 'failed' | 'stopped'

/** 服务器的 runner 接口。401 抛 `RunnerRevoked`，任务已不在执行中抛 `TaskGone` */
export interface RunnerServer {
  claim(waitSeconds: number): Promise<RunnerTask | null>
  control(task: string, waitSeconds: number): Promise<RunnerControl>
  takeSteer(task: string, steer: string): Promise<void>
  progress(task: string, data: unknown): Promise<void>
  checkpoint(task: string, data: unknown): Promise<void>
  requestApproval(
    task: string,
    request: {
      tool: string
      summary: string
      detail: unknown
      allowAlways: boolean
      /** 工具调用编号：创建的回复丢了重发时，服务器认出是同一张审批卡 */
      call: string
    }
  ): Promise<{ id: string }>
  approvalStatus(approval: string, waitSeconds: number): Promise<string>
  finish(
    task: string,
    body: { status: FinishStatus; reply: string; kept: string[]; external: string[] }
  ): Promise<void>
}

export class RunnerRevoked extends Error {
  constructor() {
    super('runner 凭据已失效')
  }
}

export class TaskGone extends Error {}

/**
 * 服务器明确拒收（400、403、413 这类）：同样的内容重发多少次都是同一个结果。
 * 和网络错分开，不然 runner 会对着同一份内容无限重试，卡在这个任务上
 */
export class RequestRejected extends Error {}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…（太长，后面截掉了）` : text
}

export interface RunnerDeps {
  server: RunnerServer
  command: (command: RemoteCommand, timeoutMs?: number) => Promise<RemoteCommandResult>
  observe: (observer: AgentRunObserver) => () => void
  /** 内核 session id → 对话 id；不是这台机器上的对话回空串 */
  chatIdOf: (sessionId: string) => Promise<string>
  loadChatId: () => Promise<string | null>
  saveChatId: (chatId: string) => Promise<void>
  project?: RemoteProjectRef
  repo?: RunnerRepoLike
  newId?: () => string
  sleep?: (ms: number) => Promise<void>
  log?: (message: string) => void
}

const VERDICT: Record<string, 'approve' | 'always' | 'reject'> = {
  approved: 'approve',
  always: 'always'
}

function preview(value: unknown, limit = 2000): string {
  let text: string
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value)
  } catch {
    text = String(value)
  }
  return text && text.length > limit ? `${text.slice(0, limit)}…` : (text ?? '')
}

/**
 * 一个任务在对话里的一次执行。
 *
 * 结束的条件是三件事同时成立：没有在跑的一轮、没有还没发完的消息、跑过至少一轮
 * （或者开头那句就没发出去）。插话插不进当前这一轮时，渲染层会等这一轮收尾后
 * 另起一轮，这一轮也算在同一个任务里。
 */
class TaskRun {
  failedToStart = ''
  /** 仓库没准备好就没开工，也就没有改动可提交 */
  skipRepo = false
  private active = false
  private started = false
  /** 开头那句已经交给渲染层了。之后这一轮随时可能开始，停止要等 agent 确认停下 */
  dispatched = false
  private inflight = 0
  private stopRequested = false
  private ended: AgentRunSignal | null = null
  private finished = false
  private reply: string[] = []
  /** 这次任务里用过的 OUTWARD_TOOLS */
  private outward = new Set<string>()
  private sessions = new Map<string, boolean>()
  /** 信号按到达顺序一条条处理：「开始」还在查归属时，「结束」不能先被处理 */
  private queue: Promise<void> = Promise.resolve()
  private settledApprovals = new Set<string>()
  private resolveDone!: () => void
  readonly done = new Promise<void>((resolve) => (this.resolveDone = resolve))

  constructor(
    private readonly deps: RunnerDeps,
    private readonly task: RunnerTask,
    private readonly chatId: string
  ) {}

  private sleep(ms: number): Promise<void> {
    return (this.deps.sleep ?? ((t) => new Promise((r) => setTimeout(r, t))))(ms)
  }

  private log(message: string): void {
    this.deps.log?.(`[工作台 runner] ${message}`)
  }

  /** 发到服务器，网络错就重试；401、任务已结束、服务器拒收原样抛出 */
  async reliably<T>(call: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await call()
      } catch (error) {
        if (
          error instanceof RunnerRevoked ||
          error instanceof TaskGone ||
          error instanceof RequestRejected
        ) {
          throw error
        }
        this.log(`服务器请求失败，稍后重试：${(error as Error).message}`)
        await this.sleep(RETRY_MS)
      }
    }
  }

  /**
   * 这个内核 session 是不是本任务那条对话的。
   *
   * 新对话的第一轮刚开始时，渲染层可能还没把 session 记进对话文件，查不到不等于不是：
   * 多查几次再下结论。
   */
  private async ours(sessionId: string): Promise<boolean> {
    const known = this.sessions.get(sessionId)
    if (known !== undefined) return known
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if ((await this.deps.chatIdOf(sessionId)) === this.chatId) {
        this.sessions.set(sessionId, true)
        return true
      }
      await this.sleep(300)
    }
    this.sessions.set(sessionId, false)
    return false
  }

  onSignal = (signal: AgentRunSignal): void => {
    this.queue = this.queue
      .then(() => this.handle(signal))
      .catch((error) => {
        if (error instanceof RunnerRevoked) this.revoked = true
        this.log(`处理运行信号失败：${(error as Error).message}`)
      })
  }

  revoked = false

  private async handle(signal: AgentRunSignal): Promise<void> {
    if (this.finished || !('sessionId' in signal) || !(await this.ours(signal.sessionId))) return
    const id = this.task.id
    switch (signal.type) {
      case 'started':
        this.active = true
        this.started = true
        this.ended = null
        return
      case 'text':
        this.reply.push(signal.text)
        return
      case 'tool':
        if (isOutward(signal.toolName)) this.outward.add(signal.toolName)
        await this.reliably(() =>
          this.deps.server.progress(id, { kind: 'tool', tool: signal.toolName })
        )
        return
      case 'progress':
        await this.reliably(() =>
          this.deps.server.progress(id, {
            kind: 'progress',
            tool: signal.toolName,
            text: clip(signal.text, PROGRESS_TEXT_LIMIT)
          })
        )
        return
      case 'report':
        await this.reliably(() =>
          this.deps.server.progress(id, {
            kind: 'report',
            status: signal.status,
            message: clip(signal.message, PROGRESS_TEXT_LIMIT)
          })
        )
        return
      case 'question':
        await this.deps.command({
          type: 'question',
          chatId: this.chatId,
          toolCallId: signal.toolCallId,
          action: 'decline'
        })
        await this.reliably(() =>
          this.deps.server.progress(id, {
            kind: 'question',
            questions: signal.questions,
            answered: false
          })
        )
        return
      case 'approval':
        // 不在队列里等：等批准的这段时间，「批准已作废」「这一轮停了」这些信号还得能进来
        void this.approve(signal).catch((error) => {
          if (error instanceof RunnerRevoked) this.revoked = true
          this.log(`转发批准失败：${(error as Error).message}`)
        })
        return
      case 'approval-settled':
        this.settledApprovals.add(signal.toolCallId)
        return
      case 'done':
      case 'stopped':
      case 'error':
        this.active = false
        this.started = true
        this.ended = signal
        this.reply.push('\n\n')
        await this.settle()
        return
      default:
        return
    }
  }

  private async approve(signal: Extract<AgentRunSignal, { type: 'approval' }>): Promise<void> {
    const request = await this.reliably(() =>
      this.deps.server.requestApproval(this.task.id, {
        tool: signal.toolName,
        summary: signal.toolName,
        detail: { risk: signal.risk, args: preview(signal.args) },
        allowAlways: signal.allowAlways,
        call: signal.toolCallId
      })
    )
    let status = 'pending'
    while (
      status === 'pending' &&
      !this.settledApprovals.has(signal.toolCallId) &&
      !this.finished
    ) {
      status = await this.reliably(() => this.deps.server.approvalStatus(request.id, LONG_POLL_S))
    }
    if (this.settledApprovals.has(signal.toolCallId) || this.finished) return
    // 拒绝、过期、因停止而作废，在 agent 这边都是拒绝
    await this.deps.command({
      type: 'approval',
      chatId: this.chatId,
      toolCallId: signal.toolCallId,
      verdict: VERDICT[status] ?? 'reject'
    })
  }

  /** 发一句话进对话。`first` 是任务的开头那句，其余是插话 */
  async send(text: string, first: boolean): Promise<RemoteCommandResult> {
    this.inflight += 1
    try {
      if (!first)
        return await this.deps.command({ type: 'send', chatId: this.chatId, text }, SEND_TIMEOUT_MS)
      const settings = { approvalMode: this.task.permission }
      const created = await this.deps.command(
        {
          type: 'new',
          chatId: this.chatId,
          text,
          settings,
          ...(this.deps.project ? { project: this.deps.project } : {})
        },
        SEND_TIMEOUT_MS
      )
      if (created.ok || created.error !== 'exists') return created
      // 对话已经在了：档位可能被改过，先对齐再发
      const applied = await this.deps.command({
        type: 'setSettings',
        chatId: this.chatId,
        settings
      })
      if (!applied.ok) return applied
      return await this.deps.command({ type: 'send', chatId: this.chatId, text }, SEND_TIMEOUT_MS)
    } finally {
      this.inflight -= 1
    }
  }

  async steer(steer: { id: string; text: string }): Promise<void> {
    this.inflight += 1
    try {
      const sent = await this.send(steer.text, false)
      // 没发出去就不认领：这句话留在服务器的队列里，等这个任务结束后作为下一个任务
      if (sent.ok) {
        await this.reliably(() => this.deps.server.takeSteer(this.task.id, steer.id)).catch(
          (error) => {
            if (!(error instanceof TaskGone)) throw error
          }
        )
      }
    } finally {
      this.inflight -= 1
    }
    await this.settle()
  }

  /**
   * 停下这个任务。开头那句发出去之后，「开始」信号可能还在查归属、还没处理：这时 active
   * 还是 false，但 agent 已经在跑了。所以只要发出去过就发停止，并且等 agent 那边确认
   * 停下（结束信号到了）才向服务器报「已停止」。渲染层说这条对话根本没在跑，才直接结束
   */
  async stop(): Promise<void> {
    if (this.stopRequested) return
    this.stopRequested = true
    if (this.active || this.dispatched) {
      const result = await this.deps.command({ type: 'stop', chatId: this.chatId })
      if (!this.active && !result.ok && result.error === 'notRunning') this.notRunning = true
    }
    await this.settle()
  }

  /** 停止时渲染层说这条对话没在跑：不用再等结束信号 */
  private notRunning = false

  /** 该结束了就向服务器报结束，只报一次 */
  async settle(): Promise<void> {
    if (this.finished || this.active || this.inflight > 0) return
    if (!this.started && !this.stopRequested && !this.failedToStart) return
    // 发出去了、还没收到开始，又要停：等 agent 确认停下，不能先报「已停止」
    if (!this.started && this.dispatched && !this.notRunning && !this.failedToStart) return
    this.finished = true
    const reply = this.reply.join('').trim()
    let status: FinishStatus = 'done'
    let text = reply
    if (this.failedToStart) {
      status = 'failed'
      text = this.failedToStart
    } else if (this.stopRequested || this.ended?.type === 'stopped') {
      status = 'stopped'
    } else if (this.ended?.type === 'error') {
      status = 'failed'
      text = [reply, `出错：${this.ended.message}`].filter(Boolean).join('\n\n')
    }
    let kept: string[] = []
    if (this.deps.repo && !this.skipRepo) {
      try {
        const outcome = await this.deps.repo.complete(
          this.task.text,
          status,
          this.task.localCopy === true
        )
        kept = outcome.kept
        if (outcome.note) text = [text, outcome.note].filter(Boolean).join('\n\n')
        // 改动没推上服务器：用户下载、合并都拿不到，不能报完成。提交留在 runner 这边，下次再推
        if (!outcome.delivered && status === 'done') status = 'failed'
      } catch (error) {
        text = [text, `改动没能提交到服务器：${(error as Error).message}`]
          .filter(Boolean)
          .join('\n\n')
        if (status === 'done') status = 'failed'
      }
    }
    try {
      try {
        await this.reliably(() =>
          this.deps.server.finish(this.task.id, {
            status,
            reply: clip(text, REPLY_LIMIT - 100),
            kept,
            external: [...this.outward]
          })
        )
      } catch (error) {
        if (!(error instanceof RequestRejected)) throw error
        // 拒收了就换一份最简的再报一次。任务不结束的话，下次领任务服务器还会把它发回来重跑
        this.log(`服务器拒收结束报告：${error.message}`)
        await this.reliably(() =>
          this.deps.server.finish(this.task.id, {
            status: 'failed',
            reply: `结束报告被服务器拒收：${clip(error.message, 500)}`,
            kept: [],
            external: [...this.outward]
          })
        )
      }
    } catch (error) {
      if (error instanceof RequestRejected) this.log(`服务器拒收结束报告：${error.message}`)
      else if (!(error instanceof TaskGone)) throw error
    } finally {
      this.resolveDone()
    }
  }
}

export class WorkstationRunner {
  private stopped = false

  constructor(private readonly deps: RunnerDeps) {}

  private sleep(ms: number): Promise<void> {
    return (this.deps.sleep ?? ((t) => new Promise((r) => setTimeout(r, t))))(ms)
  }

  /** 领任务、跑完、再领。空闲超过 `idleSeconds` 返回，让调度器回收这个进程 */
  async loop(idleSeconds: number): Promise<void> {
    let idleSince = Date.now()
    while (!this.stopped) {
      let task: RunnerTask | null
      try {
        task = await this.deps.server.claim(LONG_POLL_S)
      } catch (error) {
        if (error instanceof RunnerRevoked) throw error
        this.deps.log?.(`[工作台 runner] 领任务失败，稍后重试：${(error as Error).message}`)
        await this.sleep(RETRY_MS)
        continue
      }
      if (!task) {
        if (Date.now() - idleSince > idleSeconds * 1000) return
        continue
      }
      await this.run(task)
      idleSince = Date.now()
    }
  }

  async run(task: RunnerTask): Promise<void> {
    const saved = await this.deps.loadChatId()
    const chatId =
      (task.resumed && task.checkpoint?.chatId) || saved || (this.deps.newId ?? randomUUID)()
    if (chatId !== saved) await this.deps.saveChatId(chatId)
    const run = new TaskRun(this.deps, task, chatId)
    await run.reliably(() => this.deps.server.checkpoint(task.id, { chatId }))
    if (this.deps.repo) {
      let problem: string
      try {
        problem = await this.deps.repo.prepare()
      } catch (error) {
        problem = `项目仓库没准备好：${(error as Error).message}`
      }
      if (problem) {
        run.failedToStart = problem
        run.skipRepo = true
        await run.settle()
        return
      }
    }
    const unsubscribe = this.deps.observe(run.onSignal)
    try {
      const sent = await run.send(task.resumed ? RESUME_PREFIX + task.text : task.text, true)
      if (sent.ok) run.dispatched = true
      else run.failedToStart = `无法在 GDBox 里开始这一轮：${sent.error ?? '未知原因'}`
      await run.settle()
      await Promise.race([run.done, this.watch(run, task)])
      await run.done
    } catch (error) {
      // 别的 runner 接手了：这边立刻停手，不能两边同时改同一个项目
      if (error instanceof RunnerRevoked) await this.deps.command({ type: 'stop', chatId })
      throw error
    } finally {
      unsubscribe()
    }
  }

  /** 任务执行期间盯着服务器：要不要停、有没有插话 */
  private async watch(run: TaskRun, task: RunnerTask): Promise<void> {
    let finished = false
    void run.done.then(() => (finished = true))
    /** 发过但没发出去的插话：服务器还会一直列出它，别反复发 */
    const tried = new Set<string>()
    while (!finished) {
      if (run.revoked) throw new RunnerRevoked()
      let control: RunnerControl
      try {
        control = await run.reliably(() => this.deps.server.control(task.id, LONG_POLL_S))
      } catch (error) {
        if (error instanceof TaskGone || error instanceof RequestRejected) return
        throw error
      }
      if (finished) return
      if (control.stop) {
        // 停止之后不再看插话：没接的留在队列里，作为之后的任务
        await run.stop()
        return
      }
      const fresh = control.steers.filter((steer) => !tried.has(steer.id))
      for (const steer of fresh) {
        tried.add(steer.id)
        await run.steer(steer)
      }
      // 只剩发不出去的插话时，服务器会立刻返回同一份列表，歇一下再问
      if (!fresh.length && control.steers.length) await this.sleep(RETRY_MS)
    }
  }

  stop(): void {
    this.stopped = true
  }
}

// -- 服务器 HTTP 客户端 ---------------------------------------------------------------

export function httpRunnerServer(
  baseUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch
): RunnerServer {
  const base = baseUrl.replace(/\/+$/, '')
  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    waitSeconds = 0
  ): Promise<T> {
    const response = await fetchImpl(`${base}/runner${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout((waitSeconds + 30) * 1000)
    })
    if (response.status === 401) throw new RunnerRevoked()
    if (response.status === 404 || response.status === 409) {
      const detail = (await response.json().catch(() => ({}))) as { error?: string }
      throw new TaskGone(detail.error ?? `HTTP ${response.status}`)
    }
    if (!response.ok) {
      const detail = (await response.json().catch(() => ({}))) as { error?: string }
      const reason = detail.error ?? `HTTP ${response.status}`
      // 4xx 里只有超时和限流值得重试，其余是内容本身不对
      if (response.status < 500 && response.status !== 408 && response.status !== 429) {
        throw new RequestRejected(reason)
      }
      throw new Error(reason)
    }
    return (response.status === 204 ? undefined : await response.json()) as T
  }
  return {
    claim: async (wait) =>
      (await call<{ task: RunnerTask | null }>('POST', `/claim?wait=${wait}`, undefined, wait))
        .task,
    control: (task, wait) => call('GET', `/tasks/${task}/control?wait=${wait}`, undefined, wait),
    takeSteer: (task, steer) => call('POST', `/tasks/${task}/steers/${steer}`),
    progress: (task, data) => call('POST', `/tasks/${task}/progress`, { data }),
    checkpoint: (task, data) => call('PUT', `/tasks/${task}/checkpoint`, { data }),
    requestApproval: (task, request) => call('POST', `/tasks/${task}/approvals`, request),
    approvalStatus: async (approval, wait) =>
      (
        await call<{ status: string }>(
          'GET',
          `/approvals/${approval}?wait=${wait}`,
          undefined,
          wait
        )
      ).status,
    finish: (task, body) => call('POST', `/tasks/${task}/finish`, body)
  }
}

// -- 模型：指向服务器的模型代理 ---------------------------------------------------------

/**
 * 把服务器的模型代理配成一个服务商，对话和 agent 两个角色都绑上去。
 *
 * 密钥按环境变量引用（`GDBOX_RUNNER_TOKEN`），不落盘：模型代理认的就是 runner 凭据，
 * 真正的模型密钥只在代理那边。
 */
export async function useServerModels(
  modelUrl: string,
  token: string,
  preferred: string | undefined,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const base = modelUrl.replace(/\/+$/, '')
  const response = await fetchImpl(`${base}/models`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000)
  })
  if (!response.ok) throw new Error(`模型代理返回 HTTP ${response.status}`)
  const listed = ((await response.json()) as { data?: Array<{ id?: unknown }> }).data ?? []
  const ids = listed.map((m) => String(m.id ?? '')).filter(Boolean)
  if (!ids.length) throw new Error('服务器没有配置任何模型')
  const model = preferred && ids.includes(preferred) ? preferred : ids[0]
  const { updateSettings } = await import('../ai/store')
  await updateSettings((current) => ({
    ...current,
    providers: [
      ...current.providers.filter((p) => p.id !== RUNNER_PROVIDER_ID),
      {
        id: RUNNER_PROVIDER_ID,
        displayName: '工作台服务器',
        kind: 'chat',
        protocol: 'openai-completions',
        baseUrl: base,
        apiKey: { kind: 'env', name: RUNNER_TOKEN_ENV },
        models: ids.map((id) => ({ id, supportsTools: true }))
      }
    ],
    roles: {
      ...current.roles,
      chat: { providerId: RUNNER_PROVIDER_ID, modelId: model },
      agent: { providerId: RUNNER_PROVIDER_ID, modelId: model }
    }
  }))
  return model
}

// -- 启动 ------------------------------------------------------------------------------

/** 环境里有 runner 凭据就是 runner 模式：隐藏启动，只替服务器干活 */
export function isRunnerMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env[RUNNER_TOKEN_ENV] && env.GDBOX_SERVER_URL && env.GDBOX_MODEL_URL)
}

async function waitForRenderer(
  command: RunnerDeps['command'],
  sleep: (ms: number) => Promise<void>
): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if ((await command({ type: 'options' })).ok) return
    await sleep(1000)
  }
  throw new Error('GDBox 界面层两分钟内没有就绪')
}

export async function startWorkstationRunner(
  userData: string,
  exit: (code: number) => void
): Promise<void> {
  const env = process.env
  const token = env[RUNNER_TOKEN_ENV]!
  const log = (message: string): void => console.warn(message)
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const [
    { setApprovalTimeoutMs },
    { observeAgentRuns },
    { runRendererCommand },
    { chatIdForAgentSession }
  ] = await Promise.all([
    import('../agent-v3/host/approvalChannel'),
    import('../agent-v3/host/runObserver'),
    import('./index'),
    import('./remoteData')
  ])
  setApprovalTimeoutMs(LOCAL_APPROVAL_TIMEOUT_MS)
  const statePath = join(userData, 'workstation-runner.json')
  const projectDir = env.GDBOX_PROJECT_DIR
  const repoUrl = env.GDBOX_REPO_URL
  const repo =
    projectDir && repoUrl
      ? new (await import('../workstation/runnerRepo')).RunnerRepo(projectDir, repoUrl, token)
      : undefined
  const runner = new WorkstationRunner({
    server: httpRunnerServer(env.GDBOX_SERVER_URL!, token),
    command: runRendererCommand,
    observe: observeAgentRuns,
    chatIdOf: (sessionId) => chatIdForAgentSession(userData, sessionId),
    loadChatId: async () => {
      try {
        const saved = JSON.parse(await readFile(statePath, 'utf8')) as { chatId?: unknown }
        return typeof saved.chatId === 'string' ? saved.chatId : null
      } catch {
        return null
      }
    },
    saveChatId: async (chatId) => {
      await mkdir(dirname(statePath), { recursive: true })
      await writeFile(statePath, JSON.stringify({ chatId }))
    },
    ...(projectDir ? { project: { name: basename(projectDir), path: projectDir } } : {}),
    ...(repo ? { repo } : {}),
    sleep,
    log
  })
  try {
    const model = await useServerModels(env.GDBOX_MODEL_URL!, token, env.GDBOX_MODEL)
    log(`[工作台 runner] 模型：${model}`)
    await waitForRenderer(runRendererCommand, sleep)
    await runner.loop(Number(env.GDBOX_RUNNER_IDLE_SECONDS) || 600)
    exit(0)
  } catch (error) {
    if (error instanceof RunnerRevoked) {
      log('[工作台 runner] 凭据已被换掉，另一个 runner 接手了，退出')
      exit(3)
      return
    }
    log(`[工作台 runner] 退出：${(error as Error).message}`)
    exit(1)
  }
}
