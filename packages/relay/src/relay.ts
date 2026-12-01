/**
 * GDBox 远程控制中转（#15）。
 *
 * 桌面端（host）和手机（client）都主动连到这里，中转按主机 id 把两边的帧对上。
 * 帧的内容在两端用配对链接里的密钥加密（链接 `#` 后面那段，浏览器不会发给服务器），
 * 中转只看得到密文、主机 id 和连接时间。
 *
 * 路由：
 * - `GET  /relay/h/<hostId>/`  手机打开的页面，由主机经通道回过来（页面本身不含机密）
 * - `WS   /relay/host`         主机连上来，第一帧 `{ t: 'hello', key, hostId }`
 * - `WS   /relay/c/<hostId>`   手机连上来，之后的帧原样转给主机
 *
 * 主机 → 中转：`{ t: 'data', ch, d }` / `{ t: 'close', ch }` / `{ t: 'page', id, html }`
 * 中转 → 主机：`{ t: 'open', ch }` / `{ t: 'data', ch, d }` / `{ t: 'close', ch }` / `{ t: 'page', id }`
 */

import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'

import { WebSocketServer, type WebSocket } from 'ws'

export interface RelayOptions {
  /** 校验主机带来的 key，回账号标识（同一账号的主机数受限）；不认回 null */
  authorize(key: string): Promise<string | null>
  maxHostsPerAccount?: number
  maxClientsPerHost?: number
  /** 单帧上限（字节） */
  maxFrameBytes?: number
  pageTimeoutMs?: number
  log?: (message: string) => void
}

interface Host {
  socket: WebSocket
  account: string
  keyHash: string
  clients: Map<string, WebSocket>
  pages: Map<string, (html: string | null) => void>
}

const HOST_ID = /^[A-Za-z0-9_-]{22,64}$/
const HELLO_TIMEOUT_MS = 10_000
const PING_INTERVAL_MS = 30_000

const PAGE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:"

function send(socket: WebSocket, message: unknown): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message))
}

export function createRelayServer(options: RelayOptions): Server {
  const maxHosts = options.maxHostsPerAccount ?? 3
  const maxClients = options.maxClientsPerHost ?? 10
  const maxFrame = options.maxFrameBytes ?? 1024 * 1024
  const pageTimeout = options.pageTimeoutMs ?? 10_000
  const log = options.log ?? (() => undefined)
  const hosts = new Map<string, Host>()
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxFrame })

  const server = createServer((req, res) => void handleHttp(req, res))

  async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://relay')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (req.method === 'GET' && url.pathname === '/relay/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok')
      return
    }
    const match = /^\/relay\/h\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)
    if (req.method !== 'GET' || !match) {
      res.writeHead(404).end()
      return
    }
    if (!url.pathname.endsWith('/')) {
      // 页面里的相对路径按目录算，少了斜杠会算到上一级
      res.writeHead(301, { Location: `${url.pathname}/${url.search}` }).end()
      return
    }
    const host = hosts.get(match[1])
    const html = host ? await requestPage(host) : null
    if (!html) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' }).end('offline')
      return
    }
    res
      .writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': PAGE_CSP
      })
      .end(html)
  }

  function requestPage(host: Host): Promise<string | null> {
    const id = randomBytes(8).toString('hex')
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        host.pages.delete(id)
        resolve(null)
      }, pageTimeout)
      host.pages.set(id, (html) => {
        clearTimeout(timer)
        host.pages.delete(id)
        resolve(html)
      })
      send(host.socket, { t: 'page', id })
    })
  }

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = new URL(req.url ?? '/', 'http://relay').pathname
    if (path === '/relay/host') {
      wss.handleUpgrade(req, socket, head, (ws) => acceptHost(ws))
      return
    }
    const match = /^\/relay\/c\/([A-Za-z0-9_-]+)$/.exec(path)
    if (match) {
      wss.handleUpgrade(req, socket, head, (ws) => acceptClient(ws, match[1]))
      return
    }
    socket.destroy()
  })

  function acceptHost(ws: WebSocket): void {
    const timer = setTimeout(() => ws.close(4001, 'hello timeout'), HELLO_TIMEOUT_MS)
    ws.once('message', async (raw) => {
      clearTimeout(timer)
      let hello: { t?: string; key?: unknown; hostId?: unknown }
      try {
        hello = JSON.parse(String(raw))
      } catch {
        ws.close(4000, 'bad hello')
        return
      }
      const key = typeof hello.key === 'string' ? hello.key : ''
      const hostId = typeof hello.hostId === 'string' ? hello.hostId : ''
      if (hello.t !== 'hello' || !key || !HOST_ID.test(hostId)) {
        ws.close(4000, 'bad hello')
        return
      }
      const account = await options.authorize(key).catch(() => null)
      if (!account) {
        ws.close(4003, 'unauthorized')
        return
      }
      const keyHash = createHash('sha256').update(key).digest('hex')
      const existing = hosts.get(hostId)
      // 主机 id 被别的 key 占着：不让顶掉
      if (existing && existing.keyHash !== keyHash) {
        ws.close(4009, 'host id taken')
        return
      }
      const owned = [...hosts.values()].filter(
        (host) => host.account === account && host !== existing
      )
      if (owned.length >= maxHosts) {
        ws.close(4029, 'too many hosts')
        return
      }
      // 同一台主机重连：旧连接让位
      if (existing) {
        existing.socket.close(4010, 'replaced')
        dropHost(hostId, existing)
      }
      const host: Host = { socket: ws, account, keyHash, clients: new Map(), pages: new Map() }
      hosts.set(hostId, host)
      log(`host online ${hostId.slice(0, 6)}…`)
      send(ws, { t: 'ready' })

      const ping = setInterval(() => ws.ping(), PING_INTERVAL_MS)
      ws.on('message', (data) => onHostMessage(host, data))
      ws.on('close', () => {
        clearInterval(ping)
        if (hosts.get(hostId) === host) dropHost(hostId, host)
      })
    })
  }

  function dropHost(hostId: string, host: Host): void {
    hosts.delete(hostId)
    for (const client of host.clients.values()) client.close(4404, 'host offline')
    host.clients.clear()
    for (const resolve of host.pages.values()) resolve(null)
    log(`host offline ${hostId.slice(0, 6)}…`)
  }

  function onHostMessage(host: Host, raw: unknown): void {
    let message: { t?: string; ch?: unknown; d?: unknown; id?: unknown; html?: unknown }
    try {
      message = JSON.parse(String(raw))
    } catch {
      return
    }
    if (message.t === 'page' && typeof message.id === 'string') {
      host.pages.get(message.id)?.(typeof message.html === 'string' ? message.html : null)
      return
    }
    const client = typeof message.ch === 'string' ? host.clients.get(message.ch) : undefined
    if (!client) return
    if (message.t === 'data' && typeof message.d === 'string') {
      if (client.readyState === client.OPEN) client.send(message.d)
    } else if (message.t === 'close') {
      client.close(4000, 'closed by host')
    }
  }

  function acceptClient(ws: WebSocket, hostId: string): void {
    const host = hosts.get(hostId)
    if (!host) {
      ws.close(4404, 'host offline')
      return
    }
    if (host.clients.size >= maxClients) {
      ws.close(4029, 'too many clients')
      return
    }
    const ch = randomBytes(9).toString('base64url')
    host.clients.set(ch, ws)
    send(host.socket, { t: 'open', ch })
    ws.on('message', (data) => send(host.socket, { t: 'data', ch, d: String(data) }))
    ws.on('close', () => {
      if (host.clients.delete(ch)) send(host.socket, { t: 'close', ch })
    })
  }

  server.on('close', () => {
    for (const [hostId, host] of hosts) {
      host.socket.terminate()
      dropHost(hostId, host)
    }
    wss.close()
  })

  return server
}
