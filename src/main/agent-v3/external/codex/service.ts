/**
 * 盒子里唯一的那个 `codex app-server` 进程，所有 Codex 对话共用。
 *
 * ## 什么时候关
 *
 * 只问过模型清单、没跑过对话的，闲两分钟就关。跑过对话的留到盒子退出：一条对话同一时刻只有一个
 * Codex 客户端能写，进程一关写锁就放了，而用户开着的 Codex 桌面版会自动把刚放开的对话加载进去，
 * 盒子下一句就续不上（真机实测，见 `openThread` 的退路）。
 */

import { app } from 'electron'

import type { CodexHarnessModel } from '../../../../shared/codexHarness'
import { closeClientLink } from '../../capabilities/mcp/clientLinks'
import { newestCodex } from '../../capabilities/mcp/codexBinary'

import {
  CodexClient,
  codexArgs,
  spawnCodex,
  type CodexExitedError,
  type CodexStartObserver,
  type CodexTransport
} from './client'
import type { CodexNotification, CodexServerRequest } from './protocol'

const MODELS_TTL_MS = 10 * 60_000
const IDLE_EXIT_MS = 2 * 60_000

export interface CodexThreadHandler {
  onNotification: (message: CodexNotification) => void
  onRequest: (message: CodexServerRequest) => Promise<unknown>
  onExit: (error: CodexExitedError) => void
}

/** 已经打开的一条对话，打开时定死的那几项 */
export interface LoadedCodexThread {
  /** 它带给盒子 MCP 的编号（见 `clientLinks.ts`） */
  link: string
  /** 打开时用的盒子 MCP 地址和令牌（`boxMcpKey`）。变了就得重新打开，见 `openThread` */
  boxMcp: string
}

/** 本机没装 Codex，或者装的版本起不来 */
export class CodexNotInstalledError extends Error {
  constructor() {
    super('Codex is not installed')
    this.name = 'CodexNotInstalledError'
  }
}

interface CodexModelEntry {
  id: string
  displayName?: string
  description?: string
  hidden?: boolean
  supportedReasoningEfforts?: Array<{ reasoningEffort: string }>
  defaultReasoningEffort?: string
}

export interface CodexServiceDeps {
  locate: () => Promise<string | null>
  args: (executable: string) => Promise<string[]>
  spawn: (executable: string, args: string[]) => CodexTransport
  version: () => string
}

export class CodexService {
  private client: Promise<CodexClient> | null = null
  private readonly handlers = new Map<string, CodexThreadHandler>()
  /** Codex 自己派的子线程 → 派它的那条。子线程要审批时得有人答，不然整轮挂住 */
  private readonly parents = new Map<string, string>()
  /** 这个进程里已经打开的对话。再说话不用重新加载 */
  private readonly loaded = new Map<string, LoadedCodexThread>()
  private models: { at: number; list: CodexHarnessModel[] } | null = null
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  /** 提前开着、还没人用的那条对话，只留一条 */
  private prepared: { key: string; link: string; threadId: Promise<string | null> } | null = null

  constructor(private readonly deps: CodexServiceDeps) {}

  async request<T>(method: string, params: unknown, observer?: CodexStartObserver): Promise<T> {
    return (await this.connect()).request<T>(method, params, observer)
  }

  /** 接管一条对话的通知和请求。返回取消函数 */
  attach(threadId: string, handler: CodexThreadHandler): () => void {
    this.handlers.set(threadId, handler)
    return () => {
      if (this.handlers.get(threadId) === handler) this.handlers.delete(threadId)
    }
  }

  loadedThread(threadId: string): LoadedCodexThread | undefined {
    return this.loaded.get(threadId)
  }

  markLoaded(threadId: string, thread: LoadedCodexThread): void {
    const previous = this.loaded.get(threadId)
    if (previous && previous.link !== thread.link) closeClientLink(previous.link)
    this.loaded.set(threadId, thread)
    clearTimeout(this.idleTimer)
  }

  /** 先开一条对话放着。`key` 对得上的下一轮直接拿去用 */
  async prepare(key: string, link: string, settings: Record<string, unknown>): Promise<void> {
    if (this.prepared?.key === key) {
      if (this.prepared.link !== link) closeClientLink(link)
      return
    }
    const replaced = this.prepared
    if (replaced) closeClientLink(replaced.link)
    const entry = {
      key,
      link,
      threadId: this.request<{ thread: { id: string } }>('thread/start', settings).then(
        ({ thread }) => thread.id,
        (error: unknown) => {
          // 开不起来不打扰用户，发送时会再开一次，那时才报
          if (!(error instanceof CodexNotInstalledError)) {
            console.warn('[Codex] 提前打开对话失败:', error)
          }
          closeClientLink(link)
          if (this.prepared === entry) this.prepared = null
          return null
        }
      )
    }
    this.prepared = entry
    const unused = await replaced?.threadId
    if (unused) await this.request('thread/unsubscribe', { threadId: unused }).catch(() => null)
    await entry.threadId
    this.exitWhenIdle()
  }

  async takePrepared(key: string): Promise<{ threadId: string; link: string } | null> {
    const entry = this.prepared
    if (entry?.key !== key) return null
    this.prepared = null
    clearTimeout(this.idleTimer)
    const threadId = await entry.threadId
    return threadId ? { threadId, link: entry.link } : null
  }

  /** 能选的模型。没装、没登录就是空的，界面上那一组不出现 */
  async listModels(): Promise<CodexHarnessModel[]> {
    if (this.models && Date.now() - this.models.at < MODELS_TTL_MS) return this.models.list
    try {
      const account = await this.request<{ account?: unknown; requiresOpenaiAuth?: boolean }>(
        'account/read',
        { refreshToken: false }
      )
      if (!account.account && account.requiresOpenaiAuth) return []
      const { data } = await this.request<{ data?: CodexModelEntry[] }>('model/list', {})
      const list = (data ?? []).filter((model) => !model.hidden).map(toHarnessModel)
      this.models = { at: Date.now(), list }
      return list
    } catch (error) {
      if (!(error instanceof CodexNotInstalledError)) {
        console.warn('[Codex] 读取模型清单失败:', error)
      }
      return []
    } finally {
      this.exitWhenIdle()
    }
  }

  private clearLinks(): void {
    if (this.prepared) closeClientLink(this.prepared.link)
    this.prepared = null
    for (const { link } of this.loaded.values()) closeClientLink(link)
    this.loaded.clear()
  }

  async shutdown(): Promise<void> {
    clearTimeout(this.idleTimer)
    const client = this.client
    this.client = null
    this.clearLinks()
    if (client) (await client.catch(() => null))?.kill()
  }

  private exitWhenIdle(): void {
    clearTimeout(this.idleTimer)
    if (this.loaded.size > 0 || !this.client) return
    this.idleTimer = setTimeout(() => {
      if (this.loaded.size === 0 && this.handlers.size === 0) void this.shutdown()
    }, IDLE_EXIT_MS)
    this.idleTimer.unref?.()
  }

  private connect(): Promise<CodexClient> {
    this.client ??= this.start().catch((error: unknown) => {
      this.client = null
      throw error
    })
    return this.client
  }

  private async start(): Promise<CodexClient> {
    const executable = await this.deps.locate()
    if (!executable) throw new CodexNotInstalledError()
    const args = await this.deps.args(executable)
    const client = new CodexClient(this.deps.spawn(executable, args), {
      onNotification: (message) => this.dispatch(message),
      onRequest: (message) => this.answer(message),
      onExit: (error) => this.exited(error)
    })
    try {
      await client.request('initialize', {
        clientInfo: { name: 'gdbox', title: 'GDBox', version: this.deps.version() },
        capabilities: { experimentalApi: true }
      })
    } catch (error) {
      if (client.alive) client.kill()
      throw error
    }
    client.notify('initialized')
    return client
  }

  private dispatch(message: CodexNotification): void {
    if (message.method === 'thread/started') {
      const thread = message.params.thread as { id?: string; parentThreadId?: string | null }
      if (thread?.id && thread.parentThreadId) this.parents.set(thread.id, thread.parentThreadId)
      return
    }
    // 子线程的过程不画：这一版不显示 Codex 的子任务
    const threadId = String(message.params.threadId)
    const owner = this.handlers.get(threadId)
    if (owner) owner.onNotification(message)
    else if (message.method === 'turn/started' && this.loaded.has(threadId)) {
      // 启动和回执都迟于停止宽限期或 RPC 超时。只清理盒子自己打开且已无人接管的线程。
      const turnId = (message.params.turn as { id?: string } | undefined)?.id
      if (turnId) {
        void this.request('turn/interrupt', { threadId, turnId }).catch((error: unknown) => {
          console.warn('[Codex] 中断无人接管的任务失败', error)
        })
      }
    }
  }

  private answer(message: CodexServerRequest): Promise<unknown> {
    let threadId: string | undefined = String(message.params.threadId)
    while (threadId && !this.handlers.has(threadId)) threadId = this.parents.get(threadId)
    const handler = threadId ? this.handlers.get(threadId) : undefined
    if (!handler) return Promise.reject(new Error(`No chat is running for ${message.method}`))
    return handler.onRequest(message)
  }

  private exited(error: CodexExitedError): void {
    this.client = null
    this.clearLinks()
    this.parents.clear()
    const handlers = [...this.handlers.values()]
    this.handlers.clear()
    for (const handler of handlers) handler.onExit(error)
  }
}

function toHarnessModel(model: CodexModelEntry): CodexHarnessModel {
  const efforts = (model.supportedReasoningEfforts ?? []).map((effort) => effort.reasoningEffort)
  return {
    id: model.id,
    name: model.displayName?.trim() || model.id,
    ...(model.description ? { description: model.description } : {}),
    efforts,
    defaultEffort: model.defaultReasoningEffort ?? efforts[0] ?? 'medium'
  }
}

export const codexService = new CodexService({
  locate: () => newestCodex(),
  args: (executable) => codexArgs(executable),
  spawn: spawnCodex,
  version: () => app.getVersion()
})
