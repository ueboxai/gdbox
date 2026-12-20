/**
 * @vitest-environment node
 *
 * 中转全链路：按 Rebox 中转协议说话的最小中转 + 桌面端连接器 + 本机远程控制服务 + 假手机。
 * 正式的中转在 box-remote-app 仓库（relay/），这里只留协议要求的那几条帧，不依赖它。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'

import { RemoteAuth } from './remoteAuth'
import { generateRelayKey, openFrame, sealFrame } from './relayCrypto'
import { RelayHost, type RelayStatus } from './relayHost'
import { RemoteServer } from './remoteServer'

const HOST_ID = 'host_abcdefghijklmnopqrstuvwxyz'

/**
 * 最小中转：主机 `hello` 后回 `ready`（key 不认就 4003 关掉）；手机连 `/relay/c/<id>` 就给主机发 `open`，
 * 之后两边的 `data` 原样转；`GET /relay/h/<id>/` 向主机要页面。
 */
function fakeRelay(
  authorized: string,
  ready: Record<string, unknown> = {},
  quirks: {
    autoPong?: boolean
    rejectWith?: number
    /** 主机的 ping 过这么久才回 */
    pongDelayMs?: number
    /** 记下主机连上来过几次 */
    onHostConnect?: () => void
  } = {}
): Server {
  let hostSocket: WebSocket | null = null
  const clients = new Map<string, WebSocket>()
  const pages = new Map<string, (html: string) => void>()
  let counter = 0
  const wss = new WebSocketServer({
    noServer: true,
    autoPong: quirks.pongDelayMs ? false : (quirks.autoPong ?? true)
  })
  const server = createServer((req, res) => {
    if (!hostSocket || !req.url?.startsWith(`/relay/h/${HOST_ID}/`))
      return void res.writeHead(404).end()
    const id = String(++counter)
    pages.set(id, (html) => res.writeHead(200).end(html))
    hostSocket.send(JSON.stringify({ t: 'page', id }))
  })
  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (req.url === '/relay/host') {
        quirks.onHostConnect?.()
        const delay = quirks.pongDelayMs
        if (delay) ws.on('ping', (data) => setTimeout(() => ws.pong(data), delay))
        ws.once('message', (raw) => {
          const hello = JSON.parse(String(raw)) as { key: string }
          if (hello.key !== authorized) return ws.close(4003, 'unauthorized')
          if (quirks.rejectWith) return ws.close(quirks.rejectWith, 'rejected')
          hostSocket = ws
          ws.send(JSON.stringify({ t: 'ready', ...ready }))
          ws.on('message', (data) => {
            const m = JSON.parse(String(data)) as {
              t: string
              ch?: string
              d?: string
              id?: string
              html?: string
            }
            if (m.t === 'page') pages.get(String(m.id))?.(String(m.html))
            else if (m.t === 'data') clients.get(String(m.ch))?.send(String(m.d))
          })
        })
      } else {
        const ch = `ch${++counter}`
        clients.set(ch, ws)
        hostSocket?.send(JSON.stringify({ t: 'open', ch }))
        ws.on('message', (data) =>
          hostSocket?.send(JSON.stringify({ t: 'data', ch, d: String(data) }))
        )
      }
    })
  })
  server.on('close', () => wss.close())
  return server
}
let dir: string
let relayServer: Server
let local: RemoteServer
let host: RelayHost
let auth: RemoteAuth
let key: Buffer
let statuses: RelayStatus[]
let relayOrigin: string

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'relay-e2e-'))
  mkdirSync(join(dir, 'chat-history', 'sessions'), { recursive: true })
  writeFileSync(
    join(dir, 'chat-history', 'chat-sessions.json'),
    JSON.stringify({ sessions: [{ id: 'chat1', title: '经中转', updatedAt: 1 }] })
  )
  writeFileSync(
    join(dir, 'chat-history', 'sessions', 'chat1.json'),
    JSON.stringify({
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          content: '图',
          agentProcess: [
            { type: 'tool-result', data: { result: { image_paths: ['C:/shots/a.png'] } } }
          ]
        }
      ]
    })
  )

  relayServer = fakeRelay('plan-key')
  await new Promise<void>((resolve) => relayServer.listen(0, '127.0.0.1', () => resolve()))
  relayOrigin = `127.0.0.1:${(relayServer.address() as AddressInfo).port}`

  auth = new RemoteAuth(join(dir, 'devices.json'))
  local = new RemoteServer({
    auth,
    product: { id: 'gdbox', name: 'GDBox' },
    userData: dir,
    sendCommand: async () => ({ ok: true }),
    observe: () => () => undefined,
    renderImage: async () => Buffer.from([0xff, 0xd8, 0x00, 0x7f])
  })
  await local.start(0, '127.0.0.1')

  key = Buffer.from(generateRelayKey(), 'base64url')
  statuses = []
})

afterEach(async () => {
  host?.stop()
  await local.stop()
  relayServer.closeAllConnections()
  await new Promise<void>((resolve) => relayServer.close(() => resolve()))
  rmSync(dir, { recursive: true, force: true })
})

function startHost(
  authKey: string | (() => string) = 'plan-key',
  extra: Partial<ConstructorParameters<typeof RelayHost>[0]> = {}
): void {
  host = new RelayHost({
    url: `ws://${relayOrigin}/relay/host`,
    authKey: typeof authKey === 'function' ? authKey : () => authKey,
    hostId: HOST_ID,
    relayKey: key,
    localPort: () => local.relayPort,
    page: '<html>page</html>',
    onStatus: (status) => statuses.push(status),
    ...extra
  })
  host.start()
}

/** 把默认那台假中转换成带怪癖的一台 */
async function swapRelay(quirks: Parameters<typeof fakeRelay>[2]): Promise<void> {
  relayServer.closeAllConnections()
  await new Promise<void>((resolve) => relayServer.close(() => resolve()))
  relayServer = fakeRelay('plan-key', {}, quirks)
  await new Promise<void>((resolve) => relayServer.listen(0, '127.0.0.1', () => resolve()))
  relayOrigin = `127.0.0.1:${(relayServer.address() as AddressInfo).port}`
}

/** 按页面协议说话的假手机 */
async function phone(): Promise<{
  request(
    method: string,
    path: string,
    body?: unknown,
    token?: string
  ): Promise<{
    status: number
    data: Record<string, unknown>
    raw: Record<string, unknown>
  }>
  /** 发一帧别的（`ws-open` 之类），nonce 和序号照带 */
  send(frame: Record<string, unknown>): void
  raw: WebSocket
  replies: unknown[]
}> {
  const ws = new WebSocket(`ws://${relayOrigin}/relay/c/${HOST_ID}`)
  const replies: unknown[] = []
  let nonce = ''
  let seq = 0
  const waiters = new Map<string, (m: { status: number; body: string }) => void>()
  const hello = new Promise<void>((resolve) => {
    ws.on('message', (raw) => {
      const message = openFrame(key, HOST_ID, String(raw)) as Record<string, unknown> | null
      replies.push(message)
      if (!message) return
      if (message.kind === 'hello') {
        nonce = String(message.nonce)
        resolve()
      } else if (message.kind === 'res') {
        waiters.get(String(message.id))?.(message as never)
      }
    })
  })
  await hello
  let next = 1
  return {
    raw: ws,
    replies,
    send: (frame) => ws.send(sealFrame(key, HOST_ID, { ...frame, nonce, seq: ++seq })),
    request: (method, path, body, token) =>
      new Promise((resolve) => {
        const id = String(next++)
        waiters.set(id, (m) =>
          resolve({
            status: m.status,
            data: (m as { encoding?: string }).encoding ? {} : JSON.parse(m.body || '{}'),
            raw: m as unknown as Record<string, unknown>
          })
        )
        ws.send(
          sealFrame(key, HOST_ID, {
            kind: 'req',
            id,
            method,
            path,
            headers: token ? { authorization: `Bearer ${token}` } : {},
            body: body ? JSON.stringify(body) : undefined,
            nonce,
            seq: ++seq
          })
        )
      })
  }
}

describe('经中转远程控制', () => {
  it('配对、列对话都经加密通道走通，中转只见密文', async () => {
    startHost()
    await vi.waitFor(() => expect(statuses).toContain('online'))

    const page = await fetch(`http://${relayOrigin}/relay/h/${HOST_ID}/`)
    expect(await page.text()).toBe('<html>page</html>')

    const p = await phone()
    const { code } = auth.createPairing('read')
    const paired = await p.request('POST', '/rc/pair', { code, name: 'Phone' })
    expect(paired.status).toBe(200)

    const chats = await p.request('GET', '/rc/chats', undefined, String(paired.data.token))
    expect((chats.data.chats as { title: string }[])[0].title).toBe('经中转')
    p.raw.close()
  })

  it('图这类二进制经中转用 base64 传，字节不变', async () => {
    startHost()
    await vi.waitFor(() => expect(statuses).toContain('online'))
    const p = await phone()
    const { code } = auth.createPairing('read')
    const paired = await p.request('POST', '/rc/pair', { code, name: 'Phone' })
    const image = await p.request(
      'GET',
      '/rc/chats/chat1/media/0.0',
      undefined,
      String(paired.data.token)
    )
    expect(image.status).toBe(200)
    expect(image.raw.encoding).toBe('base64')
    expect(image.raw.contentType).toContain('image/jpeg')
    expect([...Buffer.from(String(image.raw.body), 'base64')]).toEqual([0xff, 0xd8, 0x00, 0x7f])
    p.raw.close()
  })

  it('只放行 /rc/ 下的路径', async () => {
    startHost()
    await vi.waitFor(() => expect(statuses).toContain('online'))
    const p = await phone()
    expect((await p.request('GET', '/')).status).toBe(404)
    p.raw.close()
  })

  it('密钥不对的帧直接丢掉，不回包', async () => {
    startHost()
    await vi.waitFor(() => expect(statuses).toContain('online'))
    const p = await phone()
    const wrong = Buffer.from(generateRelayKey(), 'base64url')
    p.raw.send(
      sealFrame(wrong, HOST_ID, { kind: 'req', id: '1', method: 'GET', path: '/rc/chats' })
    )
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(p.replies).toHaveLength(1) // 只有 hello
    p.raw.close()
  })

  it('中转不认 Key 时报 unauthorized', async () => {
    startHost('expired')
    await vi.waitFor(() => expect(statuses).toContain('unauthorized'))
  })

  it('每次重连都重新取 Key：先没有、后来连上账号，自己就连回来了', async () => {
    let current = ''
    startHost(() => current, { timing: { maxBackoffMs: 40 } })
    await vi.waitFor(() => expect(statuses).toContain('unauthorized'))
    expect(statuses).not.toContain('online')
    current = 'plan-key'
    await vi.waitFor(() => expect(statuses).toContain('online'))
  })

  it('中转没回音（电脑睡过、换了网）：掐掉这条连接重连', async () => {
    await swapRelay({ autoPong: false })
    startHost('plan-key', { timing: { pingMs: 40 } })
    await vi.waitFor(
      () =>
        expect(statuses.filter((status) => status === 'online').length).toBeGreaterThanOrEqual(2),
      { timeout: 5000 }
    )
    expect(statuses).toContain('offline')
  })

  it('账号下的电脑数超了：报 hostLimit，不是含糊的断开；之后慢慢重试，不连着撞', async () => {
    let connects = 0
    await swapRelay({ rejectWith: 4029, onHostConnect: () => connects++ })
    startHost()
    await vi.waitFor(() => expect(statuses).toContain('hostLimit'))
    // 普通断线一秒后就重连；这种要等到重连间隔的上限
    await new Promise((resolve) => setTimeout(resolve, 1300))
    expect(connects).toBe(1)
  })

  it('睡醒时 kick：连接是好的就留着，哪怕定时心跳正好到点', async () => {
    await swapRelay({ pongDelayMs: 30 })
    startHost('plan-key', { timing: { pingMs: 100, kickPongMs: 200 } })
    await vi.waitFor(() => expect(statuses).toContain('online'))
    // 连着 kick 一阵，总有几次落在心跳到点前、pong 还没回来的那一会儿
    for (let i = 0; i < 40; i++) {
      host.kick()
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(statuses).not.toContain('offline')
    expect(statuses.filter((status) => status === 'online')).toHaveLength(1)
  })

  it('睡醒时 kick：中转没回音就掐掉重连，不等下一拍心跳', async () => {
    await swapRelay({ autoPong: false })
    startHost('plan-key', { timing: { pingMs: 60_000, kickPongMs: 40 } })
    await vi.waitFor(() => expect(statuses).toContain('online'))
    host.kick()
    await vi.waitFor(
      () =>
        expect(statuses.filter((status) => status === 'online').length).toBeGreaterThanOrEqual(2),
      { timeout: 5000 }
    )
    expect(statuses).toContain('offline')
  })

  it('睡醒时 kick：正等着下一次重连的马上连', async () => {
    let current = ''
    startHost(() => current, { timing: { maxBackoffMs: 60_000 } })
    await vi.waitFor(() => expect(statuses).toContain('unauthorized'))
    current = 'plan-key'
    host.kick()
    await vi.waitFor(() => expect(statuses).toContain('online'))
  })

  it('本机服务没起来：请求回 503、推送回关闭，手机不用干等到超时', async () => {
    startHost('plan-key', { localPort: () => null })
    await vi.waitFor(() => expect(statuses).toContain('online'))
    const p = await phone()
    expect((await p.request('GET', '/rc/info')).status).toBe(503)
    p.send({ kind: 'ws-open' })
    await vi.waitFor(() =>
      expect(p.replies).toContainEqual(expect.objectContaining({ kind: 'ws-close', code: 1011 }))
    )
    p.raw.close()
  })

  it('中转说是免费档：报给设置页，经它来的大图请求被本机服务拦下', async () => {
    relayServer.closeAllConnections()
    await new Promise<void>((resolve) => relayServer.close(() => resolve()))
    relayServer = fakeRelay('plan-key', { tier: 'free', used: 5, limit: 100 })
    await new Promise<void>((resolve) => relayServer.listen(0, '127.0.0.1', () => resolve()))
    relayOrigin = `127.0.0.1:${(relayServer.address() as AddressInfo).port}`

    const plans: unknown[] = []
    host = new RelayHost({
      url: `ws://${relayOrigin}/relay/host`,
      authKey: () => 'plan-key',
      hostId: HOST_ID,
      relayKey: key,
      localPort: () => local.relayPort,
      page: '<html>page</html>',
      onStatus: (status) => statuses.push(status),
      onPlan: (plan) => plans.push(plan)
    })
    host.start()
    await vi.waitFor(() => expect(statuses).toContain('online'))
    expect(plans[0]).toEqual({ tier: 'free', used: 5, limit: 100 })

    const p = await phone()
    const { code } = auth.createPairing('read')
    const paired = await p.request('POST', '/rc/pair', { code, name: 'Phone' })
    const token = String(paired.data.token)
    expect(
      (await p.request('GET', '/rc/chats/chat1/media/0.0?size=full', undefined, token)).status
    ).toBe(402)
    expect((await p.request('GET', '/rc/chats/chat1/media/0.0', undefined, token)).status).toBe(200)
    const info = await p.request('GET', '/rc/info')
    expect(info.data).toMatchObject({ tier: 'free' })
    p.raw.close()
  })
})

describe('relayCrypto 与 WebCrypto 互通', () => {
  it('页面用 WebCrypto 封的帧这边解得开，反过来也一样', async () => {
    const raw = generateRelayKey()
    const nodeKey = Buffer.from(raw, 'base64url')
    const webKey = await crypto.subtle.importKey('raw', nodeKey, 'AES-GCM', false, [
      'encrypt',
      'decrypt'
    ])
    const aad = new TextEncoder().encode(HOST_ID)

    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad },
      webKey,
      new TextEncoder().encode(JSON.stringify({ hi: 1 }))
    )
    const frame = Buffer.concat([Buffer.from(iv), Buffer.from(ct)]).toString('base64url')
    expect(openFrame(nodeKey, HOST_ID, frame)).toEqual({ hi: 1 })
    expect(openFrame(nodeKey, 'other-host', frame)).toBeNull()

    const back = Buffer.from(sealFrame(nodeKey, HOST_ID, { ok: true }), 'base64url')
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: back.subarray(0, 12), additionalData: aad },
      webKey,
      back.subarray(12)
    )
    expect(JSON.parse(new TextDecoder().decode(plain))).toEqual({ ok: true })
  })
})
