/**
 * 远程控制的 HTTP + WebSocket 服务（#15）。默认关，开了才监听局域网。
 *
 * 路由全在 `/rc/` 下，除了配对每一条都要设备令牌（`Authorization: Bearer`）；
 * 发消息、停止、审批、回答反问还要 `operate` 权限。WebSocket `/rc/events` 连上后
 * 第一条消息必须是 `{ type: 'auth', token }`。
 *
 * 写操作一律转给主窗口的渲染层代办（`sendCommand`）：对话只有渲染层一处在写，
 * 手机发的消息和桌面上敲的走同一条路，界面上也看得到。
 */

import { randomBytes } from 'node:crypto'
import { hostname } from 'node:os'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type { Server } from 'node:http'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

import express, { type Request, type Response, type NextFunction } from 'express'
import { WebSocketServer, type WebSocket } from 'ws'

import {
  REMOTE_APPROVAL_MODES,
  type RemoteAttachment,
  type RemoteChatSettingsPatch,
  type RemoteCommand,
  type RemoteCommandResult,
  type RemoteProjectRef
} from '../../shared/remoteAccess'
import type { AgentRunSignal } from '../agent-v3/host/runObserver'
import type { TeamStateView } from '../../shared/agentTeam'
import type { PlanItem } from '../../shared/agentTurnReport'
import { AuthThrottle } from '../networkV2/ServerAuth'
import { RemoteUploads } from './remoteUploads'
import { listenOnce } from '../services/http/listen'
import type { RemoteAuth, RemoteDevice } from './remoteAuth'
import {
  chatIdForAgentSession,
  findChatMedia,
  listRemoteChats,
  readRemoteChat,
  findChatOutput,
  findChatChange,
  agentSessionIdOf,
  answerItem,
  type RemoteAnswer,
  type RemoteTimelineItem
} from './remoteData'
import { toRemoteTeam } from './remoteTeam'
import { remoteDiffOf } from './remoteChanges'
import { REMOTE_PAGE_HTML } from './remotePage'

export type { RemoteCommand, RemoteCommandResult }

/**
 * Rebox 协议版本。手机端（Rebox App）按它判断能不能连：
 * 只加字段不升版本，改了已有字段或接口的含义才升。协议见 box-remote-app 仓库的 docs/PROTOCOL.md
 */
export const REBOX_PROTOCOL = 1

/** 告诉手机这台电脑上跑的是哪个产品 */
export interface RemoteProduct {
  /** 稳定的小写标识，如 `gdbox` */
  id: string
  /** 给人看的名字，如 `GDBox` */
  name: string
  version?: string
}

/** 本机支持的可选能力；手机按它决定显示哪些操作 */
const FEATURES = [
  'newChat',
  'stop',
  'approvals',
  'questions',
  'settings',
  'manage',
  'media',
  'mediaFull',
  'mediaOriginal',
  'steer',
  'rewind',
  'upload',
  'outputs',
  'skills',
  'compact',
  'resume',
  'team',
  'goal',
  'changes',
  'toolDone'
]

/** 经中转、免费档时不给的功能：费流量的那些 */
const PAID_FEATURES = new Set(['mediaFull', 'mediaOriginal', 'upload', 'outputs'])

/** 这条请求是经中转来的免费档。只有本机的中转连接器会带这两个头，手机自己加不进来 */
function restricted(req: IncomingMessage): boolean {
  return req.headers['x-rebox-route'] === 'relay' && req.headers['x-rebox-tier'] !== 'plan'
}

export interface RemoteServerDeps {
  auth: RemoteAuth
  product: RemoteProduct
  userData: string
  sendCommand(command: RemoteCommand): Promise<RemoteCommandResult>
  observe(listener: (signal: AgentRunSignal) => void): () => void
  /** 把一张本地图缩到最长边不超过 maxEdge，回 JPEG。读不了回 null */
  renderImage?(path: string, maxEdge: number): Promise<Buffer | null>
  /** 这条会话的目标（按内核 session id）。没有回 null */
  goalState?(agentSessionId: string): Promise<{ objective: string; settled: boolean } | null>
  /** 团队模式的整份状态（按内核 session id）。没开过团队回 null */
  teamState?(agentSessionId: string): Promise<TeamStateView | null>
  /** 免费档升级的页面 */
  upgradeUrl?: string
  /** 这台电脑上这个应用的标识，重启不变。手机试局域网地址时靠它认出连到的是不是这一台 */
  instance?: string
  /** 手机现在能直连的局域网地址（`地址:端口`）；没开局域网回空数组 */
  lanEndpoints?(): string[]
  /** 多久查一次推送连接还活着没有，测试里调短 */
  pingMs?: number
}

/** 手机没了信号、换了网，这边的连接不会自己断：隔一阵 ping 一次，没回音的掐掉 */
const WS_PING_MS = 30_000

/** 图的两档尺寸：列表里的缩略图、点开看的大图（经中转也要塞得进 1MB 一帧） */
const IMAGE_EDGE = { thumb: 360, full: 1280 } as const

function settingsPatch(body: unknown): RemoteChatSettingsPatch | null {
  if (!body || typeof body !== 'object') return null
  const raw = body as Record<string, unknown>
  const patch: RemoteChatSettingsPatch = {}
  const model = raw.model as Record<string, unknown> | undefined
  if (model !== undefined) {
    if (typeof model?.providerId !== 'string' || typeof model?.modelId !== 'string') return null
    patch.model = { providerId: model.providerId, modelId: model.modelId }
  }
  if (raw.approvalMode !== undefined) {
    if (!(REMOTE_APPROVAL_MODES as readonly unknown[]).includes(raw.approvalMode)) return null
    patch.approvalMode = raw.approvalMode as RemoteChatSettingsPatch['approvalMode']
  }
  if (raw.thinkingLevel !== undefined) {
    if (typeof raw.thinkingLevel !== 'string') return null
    patch.thinkingLevel = raw.thinkingLevel
  }
  return patch
}

function projectRef(value: unknown): RemoteProjectRef | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  if (typeof raw.name !== 'string' || !raw.name.trim()) return undefined
  return { name: raw.name.trim(), ...(typeof raw.path === 'string' ? { path: raw.path } : {}) }
}

/**
 * 推给手机的事件：runObserver 的信号带上对话 id 和这一轮里的序号。
 * `question-settled` 再带上 `answered`：每一问答成了什么，手机不用自己拿提问去对
 */
type RemoteEvent = AgentRunSignal & {
  chatId: string
  seq?: number
  answered?: RemoteAnswer[]
  now?: number
}

/**
 * 正在跑的这一轮到目前为止的样子：正文、工具、答过的提问按发生顺序。
 * 手机断线重连、重开时从这里接上
 */
interface LiveTurn {
  seq: number
  parts: Array<Exclude<RemoteTimelineItem, { kind: 'steer' }>>
  /** 还没跑完的工具有几个。0 就是模型在想下一步 */
  toolsRunning: number
  /** `update_plan` 给的清单，没调过就没有 */
  plan?: PlanItem[]
}

const MAX_TEXT_LENGTH = 20_000
/**
 * 发出去的那一刻给带倒计时的提问盖上本机时间：手机的钟和这台电脑的不一定对得上，
 * 它按 `autoAnswerAt - now` 算还剩多久
 */
function stamped(event: RemoteEvent): RemoteEvent {
  return event.type === 'question' && event.autoAnswerAt !== undefined
    ? { ...event, now: Date.now() }
    : event
}

/** 下载产出时一片的字节数（base64 后约 680KB，塞得进中转一帧） */
const OUTPUT_PART_BYTES = 512 * 1024

/** `data:image/png;base64,…` 里的字节；不是 base64 的 data URL 回 null */
function dataUrlBytes(url: string): Buffer | null {
  const comma = url.indexOf(',')
  if (comma < 0 || !url.slice(0, comma).endsWith(';base64')) return null
  return Buffer.from(url.slice(comma + 1), 'base64')
}

async function readPart(path: string, offset: number, length: number): Promise<Buffer> {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, offset)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** 一条消息最多带几个附件 */
const MAX_ATTACHMENTS = 10

/** 普通请求体上限；上传分片单独放宽（一片 base64 后不到 700KB） */
const smallJson = express.json({ limit: '64kb' })
const chunkJson = express.json({ limit: '1mb' })
const isChunk = (path: string): boolean => /^\/rc\/uploads\/[^/]+\/chunk$/.test(path)
const WS_AUTH_TIMEOUT_MS = 10_000

interface AuthedRequest extends Request {
  device?: RemoteDevice
}

function clientIp(req: IncomingMessage): string {
  return req.socket.remoteAddress ?? ''
}

function bearer(req: Request): string {
  const header = req.headers.authorization ?? ''
  return header.startsWith('Bearer ') ? header.slice(7).trim() : ''
}

export class RemoteServer {
  private server: Server | null = null
  /** 只给中转转发用的本机端口，见 [relayPort] */
  private loopback: Server | null = null
  private wss: WebSocketServer | null = null
  private unobserve: (() => void) | null = null
  private readonly clients = new Set<WebSocket>()
  /** 上一拍 ping 过、还没回 pong 的连接 */
  private readonly unanswered = new WeakSet<WebSocket>()
  private pingTimer: NodeJS.Timeout | null = null
  private readonly throttle = new AuthThrottle()
  /** 还在等人的审批和反问，晚连上的手机也要看得到 */
  private readonly pending = new Map<string, RemoteEvent>()
  private readonly chatIds = new Map<string, string>()
  /** 内核 session id → 正在跑的这一轮 */
  private readonly live = new Map<string, LiveTurn>()
  /** 信号按到达顺序一个个处理：查对话 id 要读盘，并发处理会把正文增量的先后打乱 */
  private signalQueue: Promise<void> = Promise.resolve()
  /** 正在跑的内核 session。列表上给每条对话标「运行中」 */
  private readonly running = new Set<string>()

  private readonly uploads: RemoteUploads

  constructor(private readonly deps: RemoteServerDeps) {
    this.uploads = new RemoteUploads(join(deps.userData, 'remote-uploads'))
  }

  get port(): number | null {
    const address = this.server?.address()
    return address && typeof address === 'object' ? address.port : null
  }

  /**
   * 给中转转发用的本机端口：只听 127.0.0.1，端口由系统分配。没开成时退回 [port]。
   *
   * 不能让中转直接打 `127.0.0.1:<局域网那个端口>`：服务听的是 0.0.0.0，Windows 上别的程序
   * 照样能单独绑 `127.0.0.1:<同一个端口>`，而且回环流量优先归它。那样局域网直连一切正常，
   * 经中转来的请求却全进了别人的程序。专用端口是这边自己绑在 127.0.0.1 上的，别人再绑会报占用。
   */
  get relayPort(): number | null {
    const address = this.loopback?.address()
    return address && typeof address === 'object' ? address.port : this.port
  }

  async start(port: number, host = '0.0.0.0'): Promise<void> {
    if (this.server) return
    const app = this.createApp()
    const onLateError = (error: Error): void =>
      console.warn('[Remote] 服务运行中出错:', error.message)
    this.server = await listenOnce(app, port, host, onLateError)
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
    this.server.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket, head))
    try {
      this.loopback = await listenOnce(app, 0, '127.0.0.1', onLateError)
      this.loopback.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket, head))
    } catch (error) {
      // 开不成就让中转照旧走上面那个端口，功能不受影响
      console.warn('[Remote] 中转专用端口没开成:', (error as Error).message)
    }
    this.pingTimer = setInterval(() => this.pingClients(), this.deps.pingMs ?? WS_PING_MS)
    this.pingTimer.unref()
    this.unobserve = this.deps.observe((signal) => {
      this.signalQueue = this.signalQueue.then(() => this.onSignal(signal)).catch(() => undefined)
    })
  }

  async stop(): Promise<void> {
    this.unobserve?.()
    this.unobserve = null
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.pingTimer = null
    for (const client of this.clients) client.terminate()
    this.clients.clear()
    this.wss?.close()
    this.wss = null
    const servers = [this.server, this.loopback].filter((item): item is Server => item !== null)
    this.server = null
    this.loopback = null
    this.pending.clear()
    await Promise.all(
      servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve())))
    )
  }

  private pingClients(): void {
    for (const client of this.clients) {
      if (this.unanswered.has(client)) {
        client.terminate()
        continue
      }
      this.unanswered.add(client)
      client.ping()
    }
  }

  /** 吊销设备后把它已经连着的推送断掉 */
  disconnectDevice(deviceId: string): void {
    for (const client of this.clients) {
      if ((client as WebSocket & { deviceId?: string }).deviceId === deviceId) client.close()
    }
  }

  /** 消息里的 `files`（上传编号）认回本机文件。没有回空数组，有认不出的回 null */
  private attachmentsOf(files: unknown): RemoteAttachment[] | null {
    if (files === undefined) return []
    if (!Array.isArray(files) || files.length > MAX_ATTACHMENTS) return null
    const list: RemoteAttachment[] = []
    for (const id of files) {
      const upload = typeof id === 'string' ? this.uploads.resolve(id) : null
      if (!upload) return null
      list.push({ path: upload.path, name: upload.name, mime: upload.mime, size: upload.size })
    }
    return list
  }

  private createApp(): express.Express {
    const app = express()
    app.disable('x-powered-by')
    app.use((req, res, next) => (isChunk(req.path) ? next() : smallJson(req, res, next)))
    app.use((_req, res, next) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Referrer-Policy', 'no-referrer')
      next()
    })

    app.get('/', (_req, res) => {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:"
      )
      res.type('html').send(REMOTE_PAGE_HTML)
    })

    // 不要令牌：手机配对前先看一眼这是什么、协议版本对不对得上
    app.get('/rc/info', (req, res) => {
      res.json(this.info(req))
    })

    app.post('/rc/pair', async (req, res) => {
      const ip = clientIp(req)
      if (this.throttle.isLocked(ip)) return res.status(429).json({ error: 'locked' })
      const paired = await this.deps.auth.pair(req.body?.code, req.body?.name)
      if (!paired) {
        this.throttle.recordFailure(ip)
        return res.status(401).json({ error: 'invalidCode' })
      }
      this.throttle.reset(ip)
      return res.json({ token: paired.token, scope: paired.device.scope, ...this.info(req) })
    })

    const authed = async (req: AuthedRequest, res: Response, next: NextFunction): Promise<void> => {
      const ip = clientIp(req)
      if (this.throttle.isLocked(ip)) {
        res.status(429).json({ error: 'locked' })
        return
      }
      const device = await this.deps.auth.verify(bearer(req))
      if (!device) {
        this.throttle.recordFailure(ip)
        res.status(401).json({ error: 'unauthorized' })
        return
      }
      req.device = device
      next()
    }
    const operate = (req: AuthedRequest, res: Response, next: NextFunction): void => {
      if (req.device?.scope !== 'operate') {
        res.status(403).json({ error: 'readOnly' })
        return
      }
      next()
    }

    app.get('/rc/me', authed, (req: AuthedRequest, res) => {
      res.json({ name: req.device?.name, scope: req.device?.scope })
    })

    app.get('/rc/chats', authed, async (_req, res) => {
      const chats = await listRemoteChats(this.deps.userData)
      res.json({
        chats: chats.map((chat) => ({
          ...chat,
          running: Boolean(chat.agentSessionId && this.running.has(chat.agentSessionId))
        }))
      })
    })

    app.get('/rc/chats/:id', authed, async (req, res) => {
      const chatId = String(req.params.id)
      const messages = await readRemoteChat(this.deps.userData, chatId)
      if (!messages) return res.status(404).json({ error: 'notFound' })
      // 正在跑：给出这一轮到目前为止的内容；盘上那条跑到一半的回复就不给了（它落后、会和这份重复）
      const live = this.liveOf(chatId)
      const last = messages[messages.length - 1]
      const settled =
        live && last?.role === 'assistant' && last.status === 'typing'
          ? messages.slice(0, -1)
          : messages
      return res.json({
        messages: settled,
        pending: [...this.pending.values()].filter((event) => event.chatId === chatId).map(stamped),
        ...(live ? { live } : {})
      })
    })

    const run = async (res: Response, command: RemoteCommand): Promise<void> => {
      const result = await this.deps.sendCommand(command)
      res.status(result.ok ? 200 : 409).json(result)
    }

    /** 查询类命令：渲染层回 data */
    const query = async (res: Response, command: RemoteCommand): Promise<void> => {
      const result = await this.deps.sendCommand(command)
      if (result.ok) res.json(result.data ?? {})
      else res.status(409).json(result)
    }

    app.get('/rc/options', authed, (_req, res) => query(res, { type: 'options' }))

    app.get('/rc/chats/:id/settings', authed, (req, res) =>
      query(res, { type: 'getSettings', chatId: String(req.params.id) })
    )

    app.post('/rc/chats/:id/settings', authed, operate, async (req, res) => {
      const settings = settingsPatch(req.body)
      if (!settings) return res.status(400).json({ error: 'badRequest' })
      return run(res, { type: 'setSettings', chatId: String(req.params.id), settings })
    })

    app.post('/rc/chats/:id/rename', authed, operate, async (req, res) => {
      const title = String(req.body?.title ?? '').trim()
      if (!title) return res.status(400).json({ error: 'empty' })
      return run(res, { type: 'rename', chatId: String(req.params.id), title })
    })

    app.post('/rc/chats/:id/pin', authed, operate, async (req, res) =>
      run(res, { type: 'pin', chatId: String(req.params.id), pinned: req.body?.pinned !== false })
    )

    app.post('/rc/chats/:id/archive', authed, operate, async (req, res) =>
      run(res, {
        type: 'archive',
        chatId: String(req.params.id),
        archived: req.body?.archived !== false
      })
    )

    app.post('/rc/chats/:id/regenerate', authed, operate, async (req, res) => {
      const messageId = String(req.body?.messageId ?? '')
      if (!messageId) return res.status(400).json({ error: 'badRequest' })
      return run(res, { type: 'regenerate', chatId: String(req.params.id), messageId })
    })

    app.post('/rc/chats/:id/edit', authed, operate, async (req, res) => {
      const messageId = String(req.body?.messageId ?? '')
      const text = String(req.body?.text ?? '').trim()
      if (!messageId || !text) return res.status(400).json({ error: 'badRequest' })
      if (text.length > MAX_TEXT_LENGTH) return res.status(413).json({ error: 'tooLong' })
      return run(res, { type: 'edit', chatId: String(req.params.id), messageId, text })
    })

    app.post('/rc/chats/:id/compact', authed, operate, (req, res) =>
      query(res, { type: 'compact', chatId: String(req.params.id) })
    )

    app.post('/rc/chats/:id/delete', authed, operate, async (req, res) =>
      run(res, { type: 'delete', chatId: String(req.params.id) })
    )

    // 图按编号要：这边从对话记录里认回路径，手机点不了名要任意文件
    app.get('/rc/chats/:id/media/:mediaId', authed, async (req, res) => {
      const render = this.deps.renderImage
      const path = await findChatMedia(
        this.deps.userData,
        String(req.params.id),
        String(req.params.mediaId)
      )
      if (!render || !path) return res.status(404).json({ error: 'notFound' })
      const full = req.query.size === 'full'
      // 经中转看大图要订阅；缩略图谁都能看
      if (full && restricted(req)) return res.status(402).json({ error: 'planRequired' })
      const edge = full ? IMAGE_EDGE.full : IMAGE_EDGE.thumb
      const image = await render(path, edge).catch(() => null)
      if (!image) return res.status(404).json({ error: 'notFound' })
      res.setHeader('Cache-Control', 'private, max-age=86400')
      return res.type('image/jpeg').send(image)
    })

    // 团队模式：谁在干什么、交了什么、卡在哪（手机收到 team 事件后来重读）
    const teamOf = async (chatId: string): Promise<TeamStateView | null> => {
      const read = this.deps.teamState
      const agentSessionId = await agentSessionIdOf(this.deps.userData, chatId)
      return read && agentSessionId ? read(agentSessionId).catch(() => null) : null
    }

    // 目标模式：在追的目标、是否已达成（手机在开始、结束一轮时重读）
    app.get('/rc/chats/:id/goal', authed, async (req, res) => {
      const read = this.deps.goalState
      const agentSessionId = await agentSessionIdOf(this.deps.userData, String(req.params.id))
      const goal = read && agentSessionId ? await read(agentSessionId).catch(() => null) : null
      if (!goal) return res.status(404).json({ error: 'notFound' })
      return res.json(goal)
    })

    // 一处文件改动的差异：只给改了的行和前后几行
    app.get('/rc/chats/:id/changes/:changeId', authed, async (req, res) => {
      const change = await findChatChange(
        this.deps.userData,
        String(req.params.id),
        String(req.params.changeId)
      )
      if (!change) return res.status(404).json({ error: 'notFound' })
      return res.json(remoteDiffOf(change))
    })

    app.get('/rc/chats/:id/team', authed, async (req, res) => {
      const view = await teamOf(String(req.params.id))
      if (!view) return res.status(404).json({ error: 'notFound' })
      return res.json(toRemoteTeam(view))
    })

    app.get('/rc/chats/:id/team/jobs/:jobId', authed, async (req, res) => {
      const view = await teamOf(String(req.params.id))
      const job = view?.jobs?.find((item) => item.id === String(req.params.jobId))
      if (!job?.report) return res.status(404).json({ error: 'notFound' })
      return res.json({ report: job.report.slice(0, 200_000) })
    })

    // 原图按片下（存到手机、分享用）：工具产出的是本机文件，用户发的是 data URL
    app.get('/rc/chats/:id/media/:mediaId/original', authed, async (req, res) => {
      if (restricted(req)) return res.status(402).json({ error: 'planRequired' })
      const source = await findChatMedia(
        this.deps.userData,
        String(req.params.id),
        String(req.params.mediaId)
      )
      const part = Number(req.query.part ?? 0)
      if (!source || !Number.isInteger(part) || part < 0) {
        return res.status(404).json({ error: 'notFound' })
      }
      const offset = part * OUTPUT_PART_BYTES
      const bytes = source.startsWith('data:')
        ? dataUrlBytes(source)?.subarray(offset, offset + OUTPUT_PART_BYTES)
        : await readPart(source, offset, OUTPUT_PART_BYTES).catch(() => null)
      if (!bytes || bytes.length === 0) return res.status(404).json({ error: 'notFound' })
      res.setHeader('Cache-Control', 'private, max-age=86400')
      return res.type('application/octet-stream').send(bytes)
    })

    // 附件：先分片传上来（经中转一帧最多 1MB），发消息时按编号带上
    app.post('/rc/uploads', authed, operate, async (req, res) => {
      // 经中转传文件要订阅
      if (restricted(req)) return res.status(402).json({ error: 'planRequired' })
      const result = await this.uploads.begin(req.body?.name, req.body?.size, req.body?.mime)
      if ('error' in result) {
        return res.status(result.error === 'tooLarge' ? 413 : 400).json(result)
      }
      return res.json(result)
    })

    app.post('/rc/uploads/:id/chunk', authed, operate, chunkJson, async (req, res) => {
      const error = await this.uploads.chunk(String(req.params.id), req.body?.index, req.body?.data)
      if (error) {
        const status = error === 'notFound' ? 404 : error === 'tooLarge' ? 413 : 400
        return res.status(status).json({ error })
      }
      return res.json({ ok: true })
    })

    app.post('/rc/uploads/:id/finish', authed, operate, async (req, res) => {
      const result = await this.uploads.finish(String(req.params.id))
      if ('error' in result) {
        return res.status(result.error === 'notFound' ? 404 : 409).json(result)
      }
      return res.json({ ok: true, id: result.id, name: result.name, size: result.size })
    })

    // 音频、视频、模型按片下：经中转一帧最多 1MB，大小在消息的 `outputs` 里
    app.get('/rc/chats/:id/outputs/:outputId', authed, async (req, res) => {
      if (restricted(req)) return res.status(402).json({ error: 'planRequired' })
      const path = await findChatOutput(
        this.deps.userData,
        String(req.params.id),
        String(req.params.outputId)
      )
      const part = Number(req.query.part ?? 0)
      if (!path || !Number.isInteger(part) || part < 0) {
        return res.status(404).json({ error: 'notFound' })
      }
      const bytes = await readPart(path, part * OUTPUT_PART_BYTES, OUTPUT_PART_BYTES).catch(
        () => null
      )
      if (!bytes || bytes.length === 0) return res.status(404).json({ error: 'notFound' })
      res.setHeader('Cache-Control', 'private, max-age=86400')
      return res.type('application/octet-stream').send(bytes)
    })

    app.post('/rc/chats', authed, operate, async (req, res) => {
      const text = String(req.body?.text ?? '').trim()
      const attachments = this.attachmentsOf(req.body?.files)
      if (!attachments) return res.status(400).json({ error: 'badRequest' })
      if (!text && attachments.length === 0) return res.status(400).json({ error: 'empty' })
      if (text.length > MAX_TEXT_LENGTH) return res.status(413).json({ error: 'tooLong' })
      const settings =
        req.body?.settings === undefined ? undefined : settingsPatch(req.body.settings)
      if (settings === null) return res.status(400).json({ error: 'badRequest' })
      const project = projectRef(req.body?.project)
      const chatId = `remote-${Date.now()}-${randomBytes(3).toString('hex')}`
      const result = await this.deps.sendCommand({
        type: 'new',
        chatId,
        text,
        ...(settings ? { settings } : {}),
        ...(project ? { project } : {}),
        ...(attachments.length > 0 ? { attachments } : {})
      })
      return res.status(result.ok ? 200 : 409).json(result.ok ? { ok: true, chatId } : result)
    })

    app.post('/rc/chats/:id/send', authed, operate, async (req, res) => {
      const text = String(req.body?.text ?? '').trim()
      const attachments = this.attachmentsOf(req.body?.files)
      if (!attachments) return res.status(400).json({ error: 'badRequest' })
      if (!text && attachments.length === 0) return res.status(400).json({ error: 'empty' })
      if (text.length > MAX_TEXT_LENGTH) return res.status(413).json({ error: 'tooLong' })
      return run(res, {
        type: 'send',
        chatId: String(req.params.id),
        text,
        ...(attachments.length > 0 ? { attachments } : {})
      })
    })

    app.post('/rc/chats/:id/stop', authed, operate, async (req, res) =>
      run(res, { type: 'stop', chatId: String(req.params.id) })
    )

    app.post('/rc/chats/:id/approval', authed, operate, async (req, res) => {
      const verdict = req.body?.verdict
      const toolCallId = String(req.body?.toolCallId ?? '')
      if (!toolCallId || !['approve', 'always', 'reject'].includes(verdict)) {
        return res.status(400).json({ error: 'badRequest' })
      }
      return run(res, { type: 'approval', chatId: String(req.params.id), toolCallId, verdict })
    })

    app.post('/rc/chats/:id/question', authed, operate, async (req, res) => {
      const action = req.body?.action
      const toolCallId = String(req.body?.toolCallId ?? '')
      const answers = Array.isArray(req.body?.answers)
        ? (req.body.answers as unknown[]).map((item) => String(item ?? '').slice(0, 2000))
        : undefined
      if (!toolCallId || !['accept', 'decline', 'cancel', 'hold'].includes(action)) {
        return res.status(400).json({ error: 'badRequest' })
      }
      // 参考板只能在电脑上选。已经装出去的手机端还会给它画「提交」「跳过」，按下去那边就停止制作了
      const asked = this.pending.get(toolCallId)
      if (asked?.type === 'question' && asked.questions.some((item) => item.referenceBoard)) {
        return res.status(409).json({ error: 'desktopOnly' })
      }
      return run(res, {
        type: 'question',
        chatId: String(req.params.id),
        toolCallId,
        action,
        ...(answers ? { answers } : {})
      })
    })

    app.use((_req, res) => res.status(404).json({ error: 'notFound' }))
    return app
  }

  private info(req: IncomingMessage): {
    protocol: number
    product: RemoteProduct
    host: string
    features: string[]
    instance?: string
    lan: string[]
    tier?: 'free' | 'plan'
    upgradeUrl?: string
  } {
    const viaRelay = req.headers['x-rebox-route'] === 'relay'
    const limited = restricted(req)
    return {
      protocol: REBOX_PROTOCOL,
      product: this.deps.product,
      host: hostname(),
      features: limited ? FEATURES.filter((feature) => !PAID_FEATURES.has(feature)) : FEATURES,
      ...(this.deps.instance ? { instance: this.deps.instance } : {}),
      lan: this.deps.lanEndpoints?.() ?? [],
      ...(viaRelay ? { tier: limited ? ('free' as const) : ('plan' as const) } : {}),
      ...(limited && this.deps.upgradeUrl ? { upgradeUrl: this.deps.upgradeUrl } : {})
    }
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const path = (req.url ?? '').split('?')[0]
    if (path !== '/rc/events' || !this.wss || this.throttle.isLocked(clientIp(req))) {
      socket.destroy()
      return
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.acceptClient(ws, clientIp(req)))
  }

  private acceptClient(ws: WebSocket, ip: string): void {
    // 对方发来坏帧（超长、格式不对）时 ws 会抛 error，没人接就是未捕获异常，整个应用跟着退出。
    // 接住就行，ws 自己会把这条连接关掉
    ws.on('error', () => undefined)
    const timer = setTimeout(() => ws.close(4001, 'auth timeout'), WS_AUTH_TIMEOUT_MS)
    ws.once('message', async (raw) => {
      clearTimeout(timer)
      let token = ''
      try {
        const message = JSON.parse(String(raw)) as { type?: string; token?: string }
        if (message.type === 'auth') token = String(message.token ?? '')
      } catch {
        // 下面按认证失败处理
      }
      const device = await this.deps.auth.verify(token)
      if (!device) {
        this.throttle.recordFailure(ip)
        ws.close(4003, 'unauthorized')
        return
      }
      ;(ws as WebSocket & { deviceId?: string }).deviceId = device.id
      this.clients.add(ws)
      ws.on('close', () => this.clients.delete(ws))
      ws.on('message', () => undefined)
      ws.on('pong', () => this.unanswered.delete(ws))
      ws.send(JSON.stringify({ type: 'ready', scope: device.scope }))
      // 断线那会儿冒出来的审批和反问，手机没收到推送：连上就补发，后台的手机才来得及提醒
      for (const event of this.pending.values()) ws.send(JSON.stringify(event))
    })
  }

  private async chatIdOf(agentSessionId: string): Promise<string> {
    const cached = this.chatIds.get(agentSessionId)
    if (cached) return cached
    const chatId = await chatIdForAgentSession(this.deps.userData, agentSessionId)
    if (chatId) this.chatIds.set(agentSessionId, chatId)
    return chatId
  }

  /** 记下这一轮的进度，回这个信号在这一轮里的序号 */
  private track(signal: AgentRunSignal): number {
    const sid = signal.sessionId
    if (signal.type === 'started') this.live.set(sid, { seq: 0, parts: [], toolsRunning: 0 })
    const turn = this.live.get(sid)
    if (!turn) return 0
    turn.seq += 1
    if (signal.type === 'text' && signal.text) {
      const last = turn.parts[turn.parts.length - 1]
      if (last?.kind === 'text') last.text += signal.text
      else turn.parts.push({ kind: 'text', text: signal.text })
    } else if (signal.type === 'tool') {
      turn.toolsRunning += 1
      turn.parts.push({
        kind: 'tool',
        name: signal.toolName,
        ...(signal.target ? { target: signal.target } : {})
      })
    } else if (signal.type === 'tool-done') {
      turn.toolsRunning = Math.max(0, turn.toolsRunning - 1)
      if (signal.plan) turn.plan = signal.plan
    } else if (signal.type === 'question-settled') {
      const asked = this.pending.get(signal.toolCallId)
      const answer = asked?.type === 'question' ? answerItem(asked.questions, signal) : null
      if (answer) turn.parts.push(answer)
    }
    const seq = turn.seq
    if (signal.type === 'released') this.live.delete(sid)
    return seq
  }

  /** 这条对话正在跑的那一轮，没在跑回 null */
  private liveOf(chatId: string): LiveTurn | null {
    for (const [sid, id] of this.chatIds) {
      const turn = id === chatId ? this.live.get(sid) : undefined
      if (turn) return { ...turn, parts: turn.parts.map((part) => ({ ...part })) }
    }
    return null
  }

  private async onSignal(signal: AgentRunSignal): Promise<void> {
    if (signal.type === 'started') this.running.add(signal.sessionId)
    else if (signal.type === 'released' || signal.type === 'error' || signal.type === 'stopped') {
      this.running.delete(signal.sessionId)
    }
    const seq = this.track(signal)
    const chatId = await this.chatIdOf(signal.sessionId)
    if (!chatId) return
    const event: RemoteEvent = { ...signal, chatId, ...(seq ? { seq } : {}) }

    if (signal.type === 'approval' || signal.type === 'question') {
      this.pending.set(signal.toolCallId, event)
    } else if (signal.type === 'question-held') {
      // 晚连上的手机拿到的那份也不该再倒数
      const asked = this.pending.get(signal.toolCallId)
      if (asked?.type === 'question') delete asked.autoAnswerAt
    } else if (signal.type === 'question-settled') {
      const asked = this.pending.get(signal.toolCallId)
      const answer = asked?.type === 'question' ? answerItem(asked.questions, signal) : null
      if (answer) event.answered = answer.answers
      // 原始答案里有「交给 Agent 定」的占位值，手机只认 answered
      delete (event as { answers?: string[] }).answers
      this.pending.delete(signal.toolCallId)
    } else if (signal.type === 'approval-settled') {
      this.pending.delete(signal.toolCallId)
    } else if (signal.type === 'done' || signal.type === 'stopped' || signal.type === 'error') {
      for (const [id, item] of this.pending)
        if (item.sessionId === signal.sessionId) this.pending.delete(id)
    }

    const payload = JSON.stringify(stamped(event))
    for (const client of this.clients) {
      if (client.readyState === client.OPEN) client.send(payload)
    }
  }
}
