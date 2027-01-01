/**
 * 把 GDBox 的工具反向暴露成一个 MCP server。
 *
 * 外部的 Claude Code / Cursor / Cline 连上之后，就能检查、试玩 Godot 工程，
 * 操作用户开着的 Godot 编辑器，用盒子的素材库和生成工具。
 *
 * ## 实现选择
 *
 * 用低层 `Server` + `setRequestHandler`，不用高层 `McpServer.tool()`：
 * 后者要 Zod schema，而我们的工具（含适配来的 V2 工具、MCP 转发来的工具）
 * 带的已经是 JSON Schema。低层 API 可以原样返回，不用反向转一次 Zod。
 *
 * ## 安全
 *
 * 这个 server 能删资产、跑 shell 命令、读写本机文件。所以：
 *
 *   - **只监听 127.0.0.1** —— 绑 0.0.0.0 等于把引擎控制权开放给局域网
 *   - **强制 token**，随机生成，握手时校验
 *   - **审批交给客户端**：工具清单带标准注解（只读 / 破坏性），由 Codex、
 *     Claude Code 按各自的审批策略拦。用户可以在设置里整体收窄成只读
 *
 * 社区版不得引入任何远程上报（AGENTS.md §1）—— 这个 server 全程本地回环，
 * 不联网、不上报。
 */

import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse
} from 'http'
import { randomBytes, randomUUID } from 'crypto'
import {
  EDITOR_SCREENSHOT_DEFAULT,
  runWithEditorScreenshotScope
} from '../../core/editorScreenshotScope'

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  CallToolRequestSchema,
  isInitializeRequest,
  ListToolsRequestSchema,
  type ClientCapabilities,
  type ElicitRequestFormParams,
  type ElicitResult,
  type ToolAnnotations
} from '@modelcontextprotocol/sdk/types.js'
import type { AgentToolResult } from '@earendil-works/pi-agent-core'

import {
  createTargetStore,
  disconnectedPinnedProject,
  runWithTargetConnectionId,
  runWithTargetStore,
  type TargetStore
} from '../../core/projectTargetContext'
import { readTeamSeat, runWithTeamSeat } from '../../core/team/teamSeatContext'
import type { UnrealAgentTool } from '../../tools/defineTool'
import { needsEditor } from '../../tools/toolNames'
import { CLIENT_LINK_HEADER, clientLinkState } from './clientLinks'
import {
  EngineNotFoundError,
  EngineTimeoutError,
  ENGINE_NOT_FOUND_CODE,
  ENGINE_TIMEOUT_CODE
} from '../../tools/engineErrors'
import {
  ExternalTargetError,
  pinnedProjectTarget,
  resolveExternalTarget,
  UNREAL_BOX_CAPABILITY
} from './externalTarget'
import { toStructuredContent } from './publicResult'

/** 关闭时最多等多久。踢掉连接之后正常是毫秒级，这只是兜底 */
const CLOSE_TIMEOUT_MS = 3000

/**
 * 一个会话闲置多久之后回收。
 *
 * CLI 是一条命令一个进程：连上、调用、退出。它**应该**在退出前发 DELETE 主动
 * 结束会话，但进程被 kill、网络中途断掉时那条 DELETE 不会发出来。没有这道
 * 兜底的话，每一次异常退出都在盒子里留一个 Server + Transport 直到应用关闭。
 *
 * 挂着 SSE 流的客户端不受影响：那条 GET 请求在流关闭之前一直算「在飞」，
 * 见 `handleWithSession` 的 `inFlight`。
 */
const SESSION_IDLE_TIMEOUT_MS = 5 * 60_000

/** 空闲扫描间隔 */
const SESSION_SWEEP_INTERVAL_MS = 30_000

/**
 * 同时存在的会话数上限。
 *
 * 不设上限的话，一个握手失败就重连的客户端能在几分钟内造出几百个
 * Server + Transport。这是长驻的本机服务，不能被一个写坏的脚本挤住。
 * 正常用法（几个编辑器客户端 + 偶尔一条 CLI 命令）离这个数很远。
 */
const MAX_SESSIONS = 32

/** 只有 initialize 请求的 body 需要我们自己读，那种 body 只有几百字节 */
const MAX_INIT_BODY_BYTES = 1 << 20

/** 一条 MCP 会话：一个 Server 配一个 Transport，互不共用 */
interface Session {
  server: Server
  transport: StreamableHTTPServerTransport
  /** 这条会话能调的工具。按会话装配：浏览器、ask_user 这些工具带着会话自己的状态 */
  tools: UnrealAgentTool<never>[]
  /** 最后一次请求结束的时刻，空闲回收看它 */
  lastActiveAt: number
  /** 正在处理中的请求数。>0 时绝不回收 —— 长请求不是空闲 */
  inFlight: number
  /** 会话结束时要收的尾（见 `McpSessionSetup.dispose`）。只调一次，调完清掉 */
  dispose?: () => void | Promise<void>
  /**
   * 这条会话选定的工程：`open_project` 切过去之后记在这里，之后不带 `_meta` 目标的调用都发往它。
   *
   * 不记的话，第三方客户端（Codex / Claude Code）每次调用都没有目标，两个编辑器同时在线时
   * 一条引擎命令都发不出去，`open_project` 也切不过去（issue #96）。
   * 每次调用都跑在这同一个对象上，切目标当场对整条会话生效。`perCallTarget` 的会话没有它
   */
  target?: TargetStore
  /** 盒子自己拉起的客户端才有：对应聊天窗口里哪条对话（见 `clientLinks.ts`） */
  link?: string
  /** 上一次从那条对话抄过来的工程。对话换了工程才改 `target`，不然会冲掉模型自己 `open_project` 的选择 */
  linkedProject?: string
}

export interface McpServerHostOptions {
  /** 0 表示让系统分配空闲端口 */
  port?: number
  /**
   * 暴露哪些命名空间。
   *
   * 默认只给只读工具 —— 把「删资产」「跑任意 Python」直接开给外部客户端
   * 不该是默认行为，得用户明确选。
   */
  namespaces?: string[]
  /** 是否连非只读工具一起暴露。默认 false */
  includeMutating?: boolean
  /**
   * 固定 token。不传就每次随机生成。
   *
   * 宿主层会传持久化的那把（见 hostStore.ts）—— 外部客户端的配置写在磁盘上，
   * 凭据每次重启都变的话那份配置就废了。
   */
  token?: string
}

/**
 * 一条外部会话的装配结果：它能用哪些工具、握手时下发什么说明。
 *
 * 由宿主层按会话现造（见 `hostSession.ts`）—— 和盒子助手每轮装配工具走的是
 * 同一条路，外部客户端拿到的就是盒子助手手上那一套。
 */
export interface McpSessionSetup {
  tools: UnrealAgentTool<never>[]
  /** MCP `initialize` 结果里的 `instructions`，客户端拿它当系统提示的一部分 */
  instructions?: string
  /**
   * 会话结束（客户端 DELETE、断线、闲置回收）时调一次。
   * 外部团队的队员连接靠它把没交回的活收成「停下」、放掉文件锁
   */
  dispose?: () => void | Promise<void>
  /**
   * 不在会话上记目标，每次调用各管各的。混合团队的制作人用：队员的活从制作人的调用里派出去，
   * 共用一份会话目标的话，制作人开过的工程会顶掉团队的工程，队员切工程也会改到制作人头上
   */
  perCallTarget?: boolean
}

export interface McpSessionRequest {
  /** 这条会话的 id，也是 MCP 的 `Mcp-Session-Id` */
  sessionId: string
  /** 用户把对外服务收窄成了只读（没开 `includeMutating`）。等同盒子里的 Ask 模式 */
  readOnly: boolean
  /** 客户端在 initialize 里声明的能力。预览清单时没有 */
  clientCapabilities?: ClientCapabilities
  /** 向客户端发起一次表单询问（MCP elicitation）。只在客户端声明支持时给 */
  elicit?: (params: ElicitRequestFormParams, signal?: AbortSignal) => Promise<ElicitResult>
  /**
   * 客户端要哪套工具（初始化请求的 `X-GDBox-Profile` 头）。没有 = 完整的那一套。
   * `producer` 是混合团队制作人的精简工具集（`core/team/hybridTeamTools.ts`）
   */
  profile?: string
}

/** 选工具集的请求头。只在初始化请求上读：会话的工具清单握手时就定了 */
export const PROFILE_HEADER = 'x-gdbox-profile'

/**
 * 工具从哪来。
 *
 * 给数组就是所有会话共用一份固定清单（测试、调试入口）；给函数就每条会话现造一份。
 */
export type McpToolSource =
  | UnrealAgentTool<never>[]
  | ((request: McpSessionRequest) => Promise<McpSessionSetup>)

export interface McpServerHostStatus {
  running: boolean
  url?: string
  token?: string
  exposedTools: number
  error?: string
}

export class McpServerHost {
  private http?: HttpServer
  private token?: string
  private port?: number
  private exposed: UnrealAgentTool<never>[] = []
  private source: McpToolSource = []
  private options: McpServerHostOptions = {}
  private lastError?: string
  /** 按 MCP session id 索引。每个 initialize 请求造一条 */
  private sessions = new Map<string, Session>()
  private sweeper?: NodeJS.Timeout

  /**
   * 起服务。
   *
   * @param source 工具从哪来，由调用方提供 —— 这个类不自己去 build，
   *               否则会把工具树的依赖拉进来，也不方便测试。
   */
  async start(
    source: McpToolSource,
    options: McpServerHostOptions = {}
  ): Promise<McpServerHostStatus> {
    await this.stop()

    this.source = source
    this.options = options
    // 状态里那个「暴露了几个工具」要在没人连上之前就能报，所以先按一条
    // 不存在的会话预览一次。按会话现造的工具这里造出来就丢，不留状态
    this.exposed = selectExposedTools(
      Array.isArray(source)
        ? source
        : (
            await source({
              sessionId: `mcp-preview-${randomUUID()}`,
              readOnly: !options.includeMutating
            })
          ).tools,
      options
    )
    this.token = options.token || randomBytes(24).toString('hex')

    this.http = createServer((req, res) => {
      void this.route(req, res)
    })

    const wanted = options.port ?? 0

    return new Promise<McpServerHostStatus>((resolve) => {
      this.http!.on('error', (error) => {
        this.lastError = describeListenError(error, wanted)
        // 起失败就把这个半死的 server 丢掉。留着的话 `status().running`
        // 靠 `listening` 判断虽然仍是 false，但下一次 start 会先 stop 它，
        // 在一个从未 listen 过的 server 上 close 只是徒增噪音。
        this.http = undefined
        this.port = undefined
        this.token = undefined
        this.exposed = []
        resolve(this.status())
      })
      // 只绑回环。绑 0.0.0.0 等于把引擎控制权开放给整个局域网。
      this.http!.listen(wanted, '127.0.0.1', () => {
        const address = this.http!.address()
        this.port = typeof address === 'object' && address ? address.port : undefined
        this.lastError = undefined
        // unref：这只是个兜底清理，不该拖着 Node 进程不让它退出
        this.sweeper = setInterval(() => this.sweepIdleSessions(), SESSION_SWEEP_INTERVAL_MS)
        this.sweeper.unref?.()
        console.log(
          `[AgentV3][MCP-Server] 已启动 http://127.0.0.1:${this.port}/，` +
            `暴露 ${this.exposed.length} 个工具`
        )
        resolve(this.status())
      })
    })
  }

  /**
   * 双重校验：来源必须是回环，且 token 正确。
   *
   * 只查 token 不够 —— 万一以后有人把 host 改成 0.0.0.0，token 会在
   * 局域网里被嗅到。只查回环也不够：本机其他程序也能连。
   */
  private isAuthorized(req: IncomingMessage): boolean {
    const remote = req.socket.remoteAddress ?? ''
    const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
    if (!isLoopback) return false

    const header = req.headers.authorization ?? ''
    return header === `Bearer ${this.token}`
  }

  // ── 会话路由 ──────────────────────────────────────────────────────────────
  //
  // ## 为什么必须一个客户端一条会话
  //
  // 之前这里是**一个** Server 配**一个** Transport，所有客户端共用。有状态模式下
  // 一个 transport 只认一次初始化：SDK 的 `webStandardStreamableHttp.js` 对第二个
  // `initialize` 直接回 400 `Invalid Request: Server already initialized`。
  //
  // 也就是说「开着 Claude Code 的时候再跑一条 CLI 命令」不是会互相干扰，
  // 而是**后来的那个根本连不上**。反过来也一样：CLI 连着的时候用户在
  // Cursor 里连不上盒子。
  //
  // 所以按 MCP 的标准做法：每个 initialize 造一对新的 Server + Transport，
  // 之后按 `Mcp-Session-Id` 头路由。工具清单是共享的只读快照，不复制。

  /**
   * 一个 HTTP 请求进来该给谁。
   *
   * 认证在最前面，且对**所有**路径生效 —— 包括还没有会话的 initialize。
   */
  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.isAuthorized(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }

    const sessionId = headerValue(req, 'mcp-session-id')

    if (sessionId) {
      const session = this.sessions.get(sessionId)
      if (!session) {
        // 404 是协议约定的「这个会话不在了」，客户端据此重新初始化。
        // 服务重启过、或者会话被空闲回收了，都会走到这里。
        jsonRpcError(res, 404, -32001, `会话 ${sessionId} 不存在或已结束，请重新初始化。`)
        return
      }
      await this.handleWithSession(session, req, res)
      return
    }

    // 没有会话 id：只可能是一次新的 initialize。
    if (req.method !== 'POST') {
      jsonRpcError(res, 400, -32000, '缺少 Mcp-Session-Id 请求头。')
      return
    }

    let body: unknown
    try {
      body = await readJsonBody(req)
    } catch (error) {
      jsonRpcError(res, 400, -32700, (error as Error).message)
      return
    }

    if (!isInitializeRequest(body)) {
      jsonRpcError(res, 400, -32000, '缺少 Mcp-Session-Id 请求头（只有初始化请求可以不带）。')
      return
    }

    // 先扫一遍空闲会话再判上限：绝大多数「满了」其实是一堆早就该回收的残留
    this.sweepIdleSessions()
    if (this.sessions.size >= MAX_SESSIONS) {
      jsonRpcError(
        res,
        503,
        -32000,
        `会话数已达上限 ${MAX_SESSIONS}。请关掉不再使用的 MCP 客户端后重试。`
      )
      return
    }

    let session: Session
    try {
      session = await this.createSession(
        body.params.capabilities,
        headerValue(req, PROFILE_HEADER),
        headerValue(req, CLIENT_LINK_HEADER)
      )
    } catch (error) {
      jsonRpcError(res, 500, -32603, `会话装配失败：${(error as Error).message}`)
      return
    }
    // body 已经被我们读掉了，必须原样交给 transport —— 它自己再读一次
    // 会拿到一个空流，然后报「请求体为空」
    await this.handleWithSession(session, req, res, body)
  }

  /** 造一条新会话：一个 Server、一个 Transport，注册进表里 */
  private async createSession(
    clientCapabilities: ClientCapabilities,
    profile?: string,
    link?: string
  ): Promise<Session> {
    // 先把壳造出来，再往里填 —— 下面几个回调都要引用这条会话本身，
    // 而它们最早也要等到 `handleRequest` 才会被调到（那时字段已经填完了）。
    const session = {} as Session

    // id 由我们先定，而不是等 transport 在握手时现生成：工具要在握手**之前**
    // 按这个 id 装配（浏览器窗口、提问都挂在会话 id 上）
    const sessionId = `mcp-${randomUUID()}`
    const setup = await this.setupSession(session, sessionId, clientCapabilities, profile)
    session.tools = setup.tools
    if (setup.dispose) session.dispose = setup.dispose
    if (!setup.perCallTarget) {
      session.target = createTargetStore()
    }
    if (link) session.link = link

    session.transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => sessionId,
      // session id 是在 handleRequest 里现生成的，注册进表要等到那一刻
      onsessioninitialized: (id) => {
        this.sessions.set(id, session)
      },
      // 客户端发 DELETE 主动结束
      onsessionclosed: (id) => {
        this.sessions.delete(id)
        releaseSessionBrowser(id)
        disposeSession(session)
      }
    })

    session.server = this.buildServer(session, setup.instructions)
    await session.server.connect(session.transport)

    // 传输层因为任何原因关掉（网络断、close()）都要把表清干净，
    // 否则那个 id 会一直占着上限里的一格。
    // SDK 在 connect 时挂的那个 onclose 要接着调：它负责中止这条会话还在跑的请求，
    // 换掉的话客户端走了，`ask` 派的子任务还在盒子里接着写
    const sdkOnClose = session.transport.onclose
    session.transport.onclose = () => {
      sdkOnClose?.()
      const id = session.transport.sessionId
      if (id) this.sessions.delete(id)
      // 这条会话的工具按会话 id 开过内置浏览器的话，窗口跟着会话一起关，不然留到进程结束
      releaseSessionBrowser(sessionId)
      disposeSession(session)
    }

    session.lastActiveAt = Date.now()
    session.inFlight = 0
    return session
  }

  /**
   * 交给某条会话处理，并维护它的活跃计数。
   *
   * `inFlight` 存在的唯一理由：SSE 那条 GET 请求在流关闭之前一直不返回，
   * 一次长工具调用也可能跑好几十秒。**这两种都不是空闲**，按空闲回收会
   * 在用户等结果的时候把他的会话掐掉。
   */
  private async handleWithSession(
    session: Session,
    req: IncomingMessage,
    res: ServerResponse,
    parsedBody?: unknown
  ): Promise<void> {
    session.inFlight++
    session.lastActiveAt = Date.now()
    try {
      await session.transport.handleRequest(req, res, parsedBody)
    } catch (error) {
      console.warn('[AgentV3][MCP-Server] 处理请求失败:', (error as Error).message)
      if (!res.headersSent) jsonRpcError(res, 500, -32603, (error as Error).message)
    } finally {
      session.inFlight--
      session.lastActiveAt = Date.now()
    }
  }

  /** 按来源装配一条会话的工具和说明，再过一遍暴露范围 */
  private async setupSession(
    session: Session,
    sessionId: string,
    clientCapabilities: ClientCapabilities,
    profile?: string
  ): Promise<McpSessionSetup> {
    if (Array.isArray(this.source)) return { tools: this.exposed }

    const setup = await this.source({
      sessionId,
      readOnly: !this.options.includeMutating,
      clientCapabilities,
      ...(profile ? { profile } : {}),
      // 只有客户端说了支持才给：不支持的客户端收到 elicitation 请求只会报错，
      // 而 ask_user 会挂在那儿等一个不会来的回答
      ...(clientCapabilities.elicitation
        ? {
            elicit: (params: ElicitRequestFormParams, signal?: AbortSignal) =>
              session.server.elicitInput(params, signal ? { signal } : undefined)
          }
        : {})
    })
    return { ...setup, tools: selectExposedTools(setup.tools, this.options) }
  }

  /** 回收闲置会话。在飞的请求一律跳过 */
  private sweepIdleSessions(): void {
    const now = Date.now()
    for (const [id, session] of [...this.sessions]) {
      if (session.inFlight > 0) continue
      if (now - session.lastActiveAt < SESSION_IDLE_TIMEOUT_MS) continue
      this.sessions.delete(id)
      void session.transport.close().catch(() => undefined)
      void session.server.close().catch(() => undefined)
    }
  }

  // ── MCP 协议实现 ──────────────────────────────────────────────────────────

  /** 每条会话一个 Server 实例，工具清单是这条会话自己的那份 */
  private buildServer(session: Session, instructions?: string): Server {
    const mcp = new Server(
      { name: 'godot-box', version: '1.0.0' },
      {
        ...(instructions ? { instructions } : {}),
        capabilities: {
          tools: {},
          // 契约声明。外部客户端先读它，才知道这个盒子认不认 `_meta.unrealBox`
          // 那套显式指定工程的约定 —— 旧盒子没有这一段，客户端据此报
          // INCOMPATIBLE_SERVER，而不是把 --project 发出去然后被静默忽略。
          experimental: { unrealBox: { ...UNREAL_BOX_CAPABILITY } }
        }
      }
    )

    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: session.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        // 工具带的已经是 JSON Schema，原样给出去
        inputSchema: tool.parameters as { type: 'object' },
        annotations: describeToolAnnotations(tool),
        _meta: { unrealBox: describeToolMeta(tool) }
      }))
    }))

    mcp.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      // 调用方带了 progressToken 才发进度（MCP 规范：没要就不发）。
      // `task` 这类一跑几分钟的工具，没有进度调用方只能干等，还会被自己的超时判死
      const token = request.params._meta?.progressToken
      let progress = 0
      const onProgress =
        token === undefined
          ? undefined
          : (message: string): void => {
              void extra
                .sendNotification({
                  method: 'notifications/progress',
                  params: { progressToken: token, progress: ++progress, message }
                })
                .catch(() => undefined)
            }
      const run = (): Promise<CallToolOutcome> =>
        this.callTool(session, request, extra.signal, onProgress)
      const state = clientLinkState(session.link)
      if (!state) return run()
      followLinkedProject(session, state.projectPath)
      return runWithEditorScreenshotScope(
        state.editorScreenshotEnabled ?? EDITOR_SCREENSHOT_DEFAULT,
        run
      )
    })
    return mcp
  }

  /**
   * 调一个工具。
   *
   * 三件事按顺序：找工具 → 定目标工程 → 在目标上下文里执行。
   */
  private async callTool(
    session: Session,
    request: {
      params: { name: string; arguments?: unknown; _meta?: Record<string, unknown> }
    },
    signal?: AbortSignal,
    onProgress?: (message: string) => void
  ): Promise<CallToolOutcome> {
    const tool = session.tools.find((t) => t.name === request.params.name)
    if (!tool) {
      return failure(`工具 ${request.params.name} 不存在或未暴露`, 'TOOL_UNAVAILABLE')
    }

    let target: ReturnType<typeof resolveExternalTarget>
    try {
      target = resolveExternalTarget(request.params._meta?.unrealBox)
    } catch (error) {
      if (error instanceof ExternalTargetError) {
        return failure([error.message, error.hint].filter(Boolean).join(' '), error.code)
      }
      throw error
    }

    const args = (request.params.arguments ?? {}) as never
    const callId = `mcp-${randomUUID()}`

    try {
      // 客户端取消（notifications/cancelled）会触发这个 signal —— 和用户在盒子里按停止
      // 走同一条路，等待类的工具（体检里的等待、浏览器）能立刻停下
      // 工具的局部结果只取文字转成进度；图片不往进度里塞
      const onUpdate = onProgress
        ? (partial: AgentToolResult<never>): void => {
            const text = partial.content
              .flatMap((block) => (block.type === 'text' ? [block.text] : []))
              .join('\n')
            if (text) onProgress(text)
          }
        : undefined
      // 外部团队的通行证：能发 `_meta` 的客户端（CLI）放在这里，模型填参数的放在 `team_seat`。
      // 见 core/team/externalTeamTools.ts
      const seat = readTeamSeat(request.params._meta?.unrealBox)
      const execute = (): ReturnType<typeof tool.execute> => {
        const run = (): ReturnType<typeof tool.execute> =>
          runWithTeamSeat(seat, () => tool.execute(callId, args, signal, onUpdate))
        // 只从盒子建立的链接取附件所属会话，不接受模型传入的会话号。
        const sessionId = tool.name === 'generate_video' && clientLinkState(session.link)?.sessionId
        return sessionId ? runWithTargetConnectionId({ sessionId }, run) : run()
      }
      // `_meta` 点名了工程（CLI）就只管这一次。没点名的（Codex / Claude Code 这类第三方客户端）
      // 跑在这条会话自己的目标上：一开始是空的，和没有上下文一样落到「恰好一个连接才回退」；
      // `open_project` 切过去之后整条会话都发往它
      const store = target ? undefined : session.target
      const result = target
        ? await runWithTargetConnectionId(target, execute)
        : store
          ? await runWithTargetStore(store, execute)
          : await execute()

      const structured = toStructuredContent(tool.name, result.details)
      return {
        content: result.content as never[],
        ...(structured ? { structuredContent: structured } : {})
      }
    } catch (error) {
      // 等引擎超时和「引擎明确说没做成」是两回事：超时那条路上操作**可能已经
      // 生效了**，调用方按「失败」重试就会做第二遍（生成 Actor 尤其致命）。
      // 所以单独给一个码，让外部客户端能把它读成「结局不明」。
      // 类型判定不是字符串匹配 —— 见 tools/engineErrors.ts
      if (error instanceof EngineTimeoutError) {
        return failure(error.message, ENGINE_TIMEOUT_CODE)
      }

      // 「按这个条件没查到」也要单独给码：查询结果为空不是故障，
      // 而 CLI 的写操作回读正是靠它判断「删掉了」「还没生成」
      if (error instanceof EngineNotFoundError) {
        return failure(error.message, ENGINE_NOT_FOUND_CODE)
      }

      // 我们的工具用抛异常表示失败；MCP 协议用 isError 字段，这里做翻译。
      // 错误信息原样透出 —— 不按中文字符串猜错误类别，那是另一种编造。
      // 会话钉着的工程断了：不改发给别的工程，但要说清楚是哪个、怎么换
      const pinned =
        !target && session.target ? disconnectedPinnedProject(session.target) : undefined
      const message = pinned
        ? `${(error as Error).message}\n这条会话的引擎命令发往 ${pinned}，它的编辑器现在没连着。` +
          '要换工程，对要用的工程调 project_manage 的 open_project。'
        : (error as Error).message
      return failure(message, 'TOOL_FAILED')
    }
  }

  /**
   * 停服务。
   *
   * ## 为什么不能只调 `close()`
   *
   * `server.close(cb)` 的回调要等**所有连接都断开**才触发。而 MCP 的
   * Streamable HTTP 是长连接：外部客户端（Claude Code / Cursor）连上之后
   * 会一直挂着一条 SSE 流不放。于是 `close()` 的回调永远不来 ——
   *
   *   - 界面上：点「关闭」之后 `hostBusy` 永远为 true，开关卡在开着的状态，
   *     用户报的就是「只能开不能关」
   *   - 退出应用时：`will-quit` 里 await 这个 stop，应用关不掉
   *
   * 实测（有一个客户端连着）：4 秒等不到回调，而且再等也不会来。
   *
   * 所以先 `closeAllConnections()` 主动踢掉在连的客户端。这是对的行为 ——
   * 用户点的就是「停止服务」，本来就该断开。再加一道超时兜底：
   * 万一某个 socket 卡住，也不能把界面或退出流程一起拖死。
   */
  async stop(): Promise<void> {
    const http = this.http
    // 先把字段清掉再等关闭：状态要立刻反映「已停」，
    // 否则等待期间界面还以为在跑
    this.http = undefined
    this.port = undefined
    this.token = undefined
    this.exposed = []
    this.source = []
    this.options = {}

    if (this.sweeper) {
      clearInterval(this.sweeper)
      this.sweeper = undefined
    }

    // 会话先关。停服务 / 重置令牌就该让所有会话失效，
    // 下一条命令重新初始化 —— 留着的会话拿的还是旧 token 的授权。
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.all(
      sessions.map(async (session) => {
        await session.transport.close().catch(() => undefined)
        await session.server.close().catch(() => undefined)
      })
    )

    if (!http) return

    http.closeAllConnections()

    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      new Promise<void>((resolve) => http.close(() => resolve())),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          console.warn('[AgentV3][MCP-Server] 关闭超时，端口可能稍后才释放')
          resolve()
        }, CLOSE_TIMEOUT_MS)
      })
    ])
    if (timer) clearTimeout(timer)
  }

  /** 审批按名字查工具，后开的会话优先（中途连上的第三方工具只在那里有） */
  toolForApproval(name: string): UnrealAgentTool<never> | undefined {
    const pools = [...this.sessions.values()].reverse().map((session) => session.tools)
    const tool = [...pools, this.exposed].flat().find((candidate) => candidate.name === name)
    if (!tool || !delegatesToSubAgent(tool)) return tool
    return { ...tool, unrealBox: { ...tool.unrealBox, risk: 'destructive' } }
  }

  status(): McpServerHostStatus {
    return {
      running: Boolean(this.http?.listening),
      ...(this.port ? { url: `http://127.0.0.1:${this.port}/` } : {}),
      ...(this.token ? { token: this.token } : {}),
      exposedTools: this.exposed.length,
      ...(this.lastError ? { error: this.lastError } : {})
    }
  }
}

/** `tools/call` 的返回形状。`_meta.unrealBox.errorCode` 给机器看，文本给人看 */
interface CallToolOutcome {
  content: never[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
  _meta?: Record<string, unknown>
}

/**
 * 一次失败的工具调用。
 *
 * 错误码走 `_meta` 而不是塞进文本里：让调用方去匹配中文字符串，是那种今天能跑、
 * 改一个标点就静默失效的接口。旧客户端读不懂 `_meta` 也没关系，它们看文本。
 */
function failure(message: string, code: string): CallToolOutcome {
  return {
    content: [{ type: 'text' as const, text: message }] as never[],
    isError: true,
    _meta: { unrealBox: { errorCode: code } }
  }
}

/**
 * 关掉某条 MCP 会话开过的内置浏览器。按需加载：浏览器服务要 electron，单测里不该被连带拉起
 */
/** 会话的收尾只做一次：DELETE 和传输层关闭两条路都会走到这里 */
function disposeSession(session: Session): void {
  const dispose = session.dispose
  if (!dispose) return
  session.dispose = undefined
  void Promise.resolve()
    .then(dispose)
    .catch((error: unknown) => console.warn('[AgentV3][MCP-Server] 会话收尾失败:', error))
}

function releaseSessionBrowser(sessionId: string): void {
  void import('../../../services/agentBrowser')
    .then(({ deleteSessionBrowser }) => deleteSessionBrowser(sessionId))
    .catch(() => undefined)
}

/**
 * 清单里随每个工具带出去的描述性元数据。
 *
 * 用途是**发现和说明**，不是权限：外部调用方据此知道「这个工具要不要指定
 * 工程」「它会不会改东西」。真正的范围检查仍然在服务端每次调用时做
 * （`selectExposedTools` 决定了每条会话的 `tools` 里有什么）。
 */
function describeToolMeta(tool: UnrealAgentTool<never>): Record<string, unknown> {
  const namespace = tool.unrealBox.namespace
  return {
    namespace,
    // gdbox 命令行只看这一项决定要不要 --allow-write，所以这里也要按对外的最坏情况报
    risk: delegatesToSubAgent(tool) ? 'destructive' : tool.unrealBox.risk,
    // 要不要带工程路径：只有动编辑器的工具要（见 toolNames.ts 的 needsEditor）
    projectScoped: needsEditor(namespace),
    requiresExplicitApproval: tool.unrealBox.requiresExplicitApproval === true
  }
}

/**
 * `task` 自己声明 safe（派子任务本身不改东西），但子任务在盒子里跑、不过客户端的审批，
 * 它能做的就是整个工具池能做的。对外（注解和元数据）一律按最坏情况报
 */
function delegatesToSubAgent(tool: UnrealAgentTool<never>): boolean {
  return tool.name === 'task'
}

/** 聊天窗口里那条对话换了工程，这条会话跟着换 */
function followLinkedProject(session: Session, projectPath: string | undefined): void {
  if (!session.target || session.linkedProject === projectPath) return
  session.linkedProject = projectPath
  delete session.target.projectPath
  delete session.target.pendingProjectPath
  session.target.connectionId = undefined
  if (projectPath) Object.assign(session.target, pinnedProjectTarget(projectPath))
}

/**
 * MCP 标准的工具注解。审批交给客户端（Codex / Claude Code）按这些提示自己决定。
 *
 * 盒子自己的审批门在这一头不跑，所以这里的提示必须往严里写：
 * 要求逐次审批的工具一律标成破坏性，客户端才会每次都问。
 */
function describeToolAnnotations(tool: UnrealAgentTool<never>): ToolAnnotations {
  const { namespace, risk, requiresExplicitApproval } = tool.unrealBox
  const delegates = delegatesToSubAgent(tool)
  return {
    readOnlyHint: risk === 'safe' && requiresExplicitApproval !== true && !delegates,
    destructiveHint: risk === 'destructive' || requiresExplicitApproval === true || delegates,
    // 转发来的第三方工具、联网读写的工具，碰的都是盒子之外的东西
    openWorldHint:
      namespace === 'mcp' ||
      namespace.startsWith('mcp.') ||
      namespace === 'web' ||
      namespace === 'browser'
  }
}

/** 大小写不敏感地取一个请求头 */
function headerValue(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name]
  const value = Array.isArray(raw) ? raw[0] : raw
  return value?.trim() || undefined
}

/**
 * 读并解析请求体。
 *
 * **只在没有会话 id 的 POST 上用**，也就是初始化请求 —— 那种 body 只有几百
 * 字节。有会话的请求一律直接交给 transport 自己读，不在这里多缓冲一份。
 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0

  for await (const chunk of req) {
    const buffer = chunk as Buffer
    size += buffer.length
    if (size > MAX_INIT_BODY_BYTES) {
      throw new Error(`初始化请求体超过 ${MAX_INIT_BODY_BYTES} 字节。`)
    }
    chunks.push(buffer)
  }

  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) throw new Error('请求体为空。')

  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`请求体不是合法 JSON：${(error as Error).message}`)
  }
}

/** 按 JSON-RPC 的错误形状回一条。客户端能读懂，人也能读懂 */
function jsonRpcError(res: ServerResponse, status: number, code: number, message: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }))
}

/**
 * 把 Node 的 listen 错误翻译成用户能照着做的一句话。
 *
 * 端口固定之后 EADDRINUSE 从「几乎不可能」变成「常见」—— 开着两个盒子、
 * 或者别的程序先占了 17871。原样把 `listen EADDRINUSE: address already in
 * use 127.0.0.1:17871` 抛给界面，用户不知道该干什么。
 */
function describeListenError(error: Error, port: number): string {
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'EADDRINUSE') {
    return `端口 ${port} 已被占用（可能已有 GDBox 实例在运行，或被其他程序占用）。请更换端口后重试。`
  }
  if (code === 'EACCES') {
    return `没有权限使用端口 ${port}，请更换为大于 1024 的端口。`
  }
  return error.message
}

/**
 * 挑出要暴露的工具。
 *
 * 外部客户端拿到的就是盒子助手手上那一套 —— 本地文件、shell、浏览器、转发来的
 * 第三方 MCP 工具、`task` / `load_skill` 都在内。两边拿同一套工具，在 Codex 里
 * 和在盒子里做同一件事，差别只剩模型和打法，这是能拿来对比的前提。
 *
 * 审批交给客户端：盒子的审批门只在自己的 agent 循环里跑，这一头是
 * `tool.execute()` 直接调用。工具清单里的 `annotations` 如实标出只读 / 破坏性，
 * 客户端按它自己的审批策略决定问不问（见 `describeToolAnnotations`）。
 *
 * 只剩两道收窄，都是用户自己的选择：
 *   - `includeMutating` 关掉 = 只读，等同盒子里的 Ask 模式
 *   - 命名空间白名单
 */
export function selectExposedTools(
  allTools: UnrealAgentTool<never>[],
  options: McpServerHostOptions
): UnrealAgentTool<never>[] {
  let tools = allTools

  if (options.namespaces?.length) {
    const allowed = new Set(options.namespaces)
    tools = tools.filter((tool) => allowed.has(tool.unrealBox.namespace))
  }

  if (!options.includeMutating) {
    // 要求逐次审批的工具即使声明 safe 也不算只读（浏览器那几个动的是用户的登录态）
    tools = tools.filter(
      (tool) => tool.unrealBox.risk === 'safe' && tool.unrealBox.requiresExplicitApproval !== true
    )
  }

  return tools
}
