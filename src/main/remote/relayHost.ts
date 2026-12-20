/**
 * 桌面端连中转（#15）。
 *
 * 手机经中转发来的是加密帧，这里解开后原样打到本机的远程控制服务（127.0.0.1），
 * 回包再加密送回去。认证（配对码、设备令牌、只读/可操作）全由本机服务管，和局域网直连一样。
 *
 * 防重放：每条通道开头这边先发一个随机 nonce，手机之后每帧都要带上它和递增的序号；
 * 中转把旧通道录下来的帧塞进新通道，nonce 对不上，丢掉。
 *
 * 断线自己重连。连着的时候每隔一会儿 ping 一次，没等到 pong 就当这条连接已经断了
 * （电脑睡过一觉、换了网，TCP 不会主动告诉这边），掐掉重连。
 */

import { randomBytes } from 'node:crypto'

import WebSocket from 'ws'

import { openFrame, sealFrame } from './relayCrypto'

export type RelayStatus =
  | 'connecting'
  | 'online'
  | 'unauthorized'
  | 'conflict'
  | 'hostLimit'
  | 'offline'
  | 'quota'

/** 中转告诉主机的档位和本月用量 */
export interface RelayPlan {
  tier: 'free' | 'plan'
  used: number
  limit: number
}

export interface RelayHostOptions {
  /** `wss://…/relay/host` */
  url: string
  /**
   * 给中转校验的 key：Box Plan 的 Key，或自建中转的共享密钥。
   * 每次连接都重新取：用户重新登录、换了 Key，下一次重连就用上新的。取不到回空串
   */
  authKey(): Promise<string> | string
  hostId: string
  relayKey: Buffer
  /** 本机远程控制服务的端口；没在跑回 null */
  localPort(): number | null
  page: string
  onStatus(status: RelayStatus): void
  onPlan?(plan: RelayPlan): void
  /** 测试里把几个等待时间调短 */
  timing?: Partial<RelayTiming>
}

export interface RelayTiming {
  /** 多久 ping 一次；下一次 ping 前还没等到 pong 就掐掉 */
  pingMs: number
  /** 连上后多久没等到 `ready` 就掐掉重连 */
  readyMs: number
  /** 重连间隔的上限；Key 不认、主机数超了、被顶掉时直接用它 */
  maxBackoffMs: number
  /** `kick` 后等 pong 的时间：中转一来一回远用不了这么久 */
  kickPongMs: number
}

const DEFAULT_TIMING: RelayTiming = {
  pingMs: 25_000,
  readyMs: 20_000,
  maxBackoffMs: 60_000,
  kickPongMs: 5_000
}

interface Channel {
  nonce: string
  inSeq: number
  outSeq: number
  events?: WebSocket
}

interface PhoneMessage {
  kind?: string
  nonce?: string
  seq?: number
  id?: string
  method?: string
  path?: string
  headers?: Record<string, string>
  body?: string
  data?: string
}

const UNREACHABLE = '{"error":"unreachable"}'

export class RelayHost {
  private socket: WebSocket | null = null
  private readonly channels = new Map<string, Channel>()
  private stopped = false
  private retry = 0
  private timer: NodeJS.Timeout | null = null
  private heartbeat: NodeJS.Timeout | null = null
  private readyTimer: NodeJS.Timeout | null = null
  private awaitingPong = false
  /** 中转每来一帧或一个 pong 加一；`kick` 靠它看 ping 之后有没有回音 */
  private heard = 0
  /** 每次 connect 加一：取 Key 是异步的，回来时发现已经不是这一次了就作罢 */
  private attempt = 0
  private readonly timing: RelayTiming
  /** 中转给的档位；免费档经中转的请求会被本机服务限制 */
  private tier: 'free' | 'plan' = 'free'

  constructor(private readonly options: RelayHostOptions) {
    this.timing = { ...DEFAULT_TIMING, ...options.timing }
  }

  start(): void {
    this.stopped = false
    void this.connect()
  }

  stop(): void {
    this.stopped = true
    this.attempt += 1
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.stopHeartbeat()
    this.closeChannels()
    this.socket?.close()
    this.socket = null
  }

  /**
   * 电脑睡醒时调：在等重连的马上连；看着还连着的 ping 一下，很快没回音就掐掉重连，
   * 不等下一拍心跳。ID 冲突那种不会自己好的不动。
   */
  kick(): void {
    if (this.stopped) return
    const socket = this.socket
    if (!socket) {
      if (!this.timer) return
      clearTimeout(this.timer)
      this.retry = 0
      void this.connect()
      return
    }
    if (socket.readyState !== WebSocket.OPEN) return
    // 自己记有没有回音，不和定时心跳共用一个标记：共用的话这边刚 ping 完心跳正好到点，
    // 会把好好的连接当成上一拍没回而掐掉
    const before = this.heard
    socket.ping()
    setTimeout(() => {
      if (this.socket === socket && this.heard === before) socket.terminate()
    }, this.timing.kickPongMs)
  }

  private async connect(): Promise<void> {
    const attempt = ++this.attempt
    this.timer = null
    this.options.onStatus('connecting')
    const authKey = await Promise.resolve()
      .then(() => this.options.authKey())
      .catch(() => '')
    if (this.stopped || attempt !== this.attempt) return
    if (!authKey) {
      // 账号退出了、密钥库读不出来：隔一阵再看，连上账号就能自己恢复
      this.options.onStatus('unauthorized')
      this.timer = setTimeout(() => void this.connect(), this.timing.maxBackoffMs)
      return
    }
    const socket = new WebSocket(this.options.url, { handshakeTimeout: this.timing.readyMs })
    this.socket = socket
    socket.on('open', () => {
      socket.send(JSON.stringify({ t: 'hello', key: authKey, hostId: this.options.hostId }))
      this.startHeartbeat(socket)
    })
    socket.on('message', (raw) => {
      this.awaitingPong = false
      this.heard += 1
      this.onRelayMessage(String(raw))
    })
    socket.on('pong', () => {
      this.awaitingPong = false
      this.heard += 1
    })
    socket.on('error', () => undefined)
    socket.on('close', (code) => {
      if (this.socket !== socket) return
      this.socket = null
      this.stopHeartbeat()
      this.closeChannels()
      if (this.stopped) return
      if (code === 4009) {
        this.options.onStatus('conflict')
        return
      }
      this.options.onStatus(
        code === 4003 ? 'unauthorized' : code === 4029 ? 'hostLimit' : 'offline'
      )
      // 这几种马上重连也没用，慢慢试：续了套餐、别的电脑下线了、顶掉这边的那个实例退了，就能自己连回来。
      // 被顶掉（4010）还快速重连的话，两个实例会互相顶个没完，手机跟着反复掉线
      const slow = code === 4003 || code === 4029 || code === 4010
      const delay = slow
        ? this.timing.maxBackoffMs
        : Math.min(1000 * 2 ** this.retry++, this.timing.maxBackoffMs)
      this.timer = setTimeout(() => void this.connect(), delay)
    })
  }

  private startHeartbeat(socket: WebSocket): void {
    this.stopHeartbeat()
    this.awaitingPong = false
    this.readyTimer = setTimeout(() => socket.terminate(), this.timing.readyMs)
    this.heartbeat = setInterval(() => {
      if (this.awaitingPong) {
        socket.terminate()
        return
      }
      this.awaitingPong = true
      socket.ping()
    }, this.timing.pingMs)
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat)
    if (this.readyTimer) clearTimeout(this.readyTimer)
    this.heartbeat = null
    this.readyTimer = null
  }

  private reportPlan(message: { used?: number; limit?: number }): void {
    this.options.onPlan?.({
      tier: this.tier,
      used: Number(message.used) || 0,
      limit: Number(message.limit) || 0
    })
  }

  private closeChannels(): void {
    for (const channel of this.channels.values()) channel.events?.close()
    this.channels.clear()
  }

  private toRelay(message: unknown): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message))
  }

  private toPhone(ch: string, message: Record<string, unknown>): void {
    const channel = this.channels.get(ch)
    if (!channel) return
    const frame = sealFrame(this.options.relayKey, this.options.hostId, {
      ...message,
      seq: ++channel.outSeq
    })
    this.toRelay({ t: 'data', ch, d: frame })
  }

  private onRelayMessage(raw: string): void {
    let message: {
      t?: string
      ch?: string
      d?: string
      id?: string
      tier?: string
      used?: number
      limit?: number
    }
    try {
      message = JSON.parse(raw)
    } catch {
      return
    }
    switch (message.t) {
      case 'ready':
        if (this.readyTimer) clearTimeout(this.readyTimer)
        this.readyTimer = null
        this.retry = 0
        this.tier = message.tier === 'plan' ? 'plan' : message.tier === 'free' ? 'free' : 'plan'
        this.reportPlan(message)
        this.options.onStatus('online')
        return
      case 'usage':
        this.reportPlan(message)
        return
      case 'quota':
        this.reportPlan(message)
        this.options.onStatus('quota')
        return
      case 'page':
        this.toRelay({ t: 'page', id: message.id, html: this.options.page })
        return
      case 'open': {
        if (!message.ch) return
        const nonce = randomBytes(16).toString('base64url')
        this.channels.set(message.ch, { nonce, inSeq: 0, outSeq: 0 })
        this.toPhone(message.ch, { kind: 'hello', nonce })
        return
      }
      case 'close':
        if (message.ch) {
          this.channels.get(message.ch)?.events?.close()
          this.channels.delete(message.ch)
        }
        return
      case 'data':
        if (message.ch && typeof message.d === 'string')
          void this.onPhoneFrame(message.ch, message.d)
        return
    }
  }

  private async onPhoneFrame(ch: string, frame: string): Promise<void> {
    const channel = this.channels.get(ch)
    if (!channel) return
    const message = openFrame(this.options.relayKey, this.options.hostId, frame) as PhoneMessage
    if (!message || message.nonce !== channel.nonce) return
    if (typeof message.seq !== 'number' || message.seq <= channel.inSeq) return
    channel.inSeq = message.seq

    const port = this.options.localPort()
    if (!port) {
      // 本机服务没起来：明说，别让手机干等到超时
      if (message.kind === 'req') {
        this.toPhone(ch, { kind: 'res', id: message.id, status: 503, body: UNREACHABLE })
      } else if (message.kind === 'ws-open') {
        this.toPhone(ch, { kind: 'ws-close', code: 1011 })
      }
      return
    }

    if (message.kind === 'req') {
      this.toPhone(ch, { kind: 'res', id: message.id, ...(await this.forward(port, message)) })
    } else if (message.kind === 'ws-open') {
      channel.events?.close()
      const events = new WebSocket(`ws://127.0.0.1:${port}/rc/events`)
      channel.events = events
      events.on('message', (data) => this.toPhone(ch, { kind: 'ws-msg', data: String(data) }))
      events.on('error', () => undefined)
      events.on('close', (code) => {
        if (channel.events === events) this.toPhone(ch, { kind: 'ws-close', code })
      })
    } else if (message.kind === 'ws-send' && typeof message.data === 'string') {
      const events = channel.events
      if (events?.readyState === WebSocket.OPEN) events.send(message.data)
      else events?.once('open', () => events.send(message.data!))
    }
  }

  /** 只放行 `/rc/` 下的接口，头也只带这两个 */
  private async forward(
    port: number,
    message: PhoneMessage
  ): Promise<{ status: number; body: string; encoding?: 'base64'; contentType?: string }> {
    const path = String(message.path ?? '')
    const method = message.method === 'POST' ? 'POST' : 'GET'
    if (!path.startsWith('/rc/')) return { status: 404, body: '{"error":"notFound"}' }
    // 告诉本机服务这条是经中转来的、账号什么档：免费档的大流量功能在那边拦
    const headers: Record<string, string> = { 'x-rebox-route': 'relay', 'x-rebox-tier': this.tier }
    const auth = message.headers?.authorization
    if (typeof auth === 'string') headers.Authorization = auth
    if (method === 'POST') headers['Content-Type'] = 'application/json'
    try {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers,
        body: method === 'POST' ? String(message.body ?? '') : undefined,
        signal: AbortSignal.timeout(30_000)
      })
      const contentType = res.headers.get('content-type') ?? ''
      // 图这类二进制转成 base64，帧里只能放文本
      if (contentType && !/json|text/.test(contentType)) {
        const bytes = Buffer.from(await res.arrayBuffer())
        return {
          status: res.status,
          body: bytes.toString('base64'),
          encoding: 'base64',
          contentType
        }
      }
      return { status: res.status, body: await res.text() }
    } catch {
      return { status: 502, body: UNREACHABLE }
    }
  }
}
