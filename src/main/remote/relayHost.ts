/**
 * 桌面端连中转（#15）。
 *
 * 手机经中转发来的是加密帧，这里解开后原样打到本机的远程控制服务（127.0.0.1），
 * 回包再加密送回去。认证（配对码、设备令牌、只读/可操作）全由本机服务管，和局域网直连一样。
 *
 * 防重放：每条通道开头这边先发一个随机 nonce，手机之后每帧都要带上它和递增的序号；
 * 中转把旧通道录下来的帧塞进新通道，nonce 对不上，丢掉。
 */

import { randomBytes } from 'node:crypto'

import WebSocket from 'ws'

import { openFrame, sealFrame } from './relayCrypto'

export type RelayStatus =
  | 'connecting'
  | 'online'
  | 'unauthorized'
  | 'conflict'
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
  /** 给中转校验的 key：Box Plan 的 Key，或自建中转的共享密钥 */
  authKey: string
  hostId: string
  relayKey: Buffer
  /** 本机远程控制服务的端口；没在跑回 null */
  localPort(): number | null
  page: string
  onStatus(status: RelayStatus): void
  onPlan?(plan: RelayPlan): void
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

const MAX_BACKOFF_MS = 60_000

export class RelayHost {
  private socket: WebSocket | null = null
  private readonly channels = new Map<string, Channel>()
  private stopped = false
  private retry = 0
  private timer: NodeJS.Timeout | null = null
  /** 中转给的档位；免费档经中转的请求会被本机服务限制 */
  private tier: 'free' | 'plan' = 'free'

  constructor(private readonly options: RelayHostOptions) {}

  start(): void {
    this.stopped = false
    this.connect()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.closeChannels()
    this.socket?.close()
    this.socket = null
  }

  private connect(): void {
    this.options.onStatus('connecting')
    const socket = new WebSocket(this.options.url)
    this.socket = socket
    socket.on('open', () => {
      socket.send(
        JSON.stringify({ t: 'hello', key: this.options.authKey, hostId: this.options.hostId })
      )
    })
    socket.on('message', (raw) => this.onRelayMessage(String(raw)))
    socket.on('error', () => undefined)
    socket.on('close', (code) => {
      if (this.socket !== socket) return
      this.socket = null
      this.closeChannels()
      if (this.stopped) return
      if (code === 4009) {
        this.options.onStatus('conflict')
        return
      }
      this.options.onStatus(code === 4003 ? 'unauthorized' : 'offline')
      // 授权失效时慢慢试：用户续了套餐就能自己连回来
      const delay =
        code === 4003 ? MAX_BACKOFF_MS : Math.min(1000 * 2 ** this.retry++, MAX_BACKOFF_MS)
      this.timer = setTimeout(() => this.connect(), delay)
    })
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
    if (!port) return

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
      return { status: 502, body: '{"error":"unreachable"}' }
    }
  }
}
