/**
 * @vitest-environment node
 *
 * 中转全链路：真的中转 + 桌面端连接器 + 本机远程控制服务 + 一个按页面协议说话的假手机。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

import { createRelayServer } from '../../../packages/relay/src/relay'
import { RemoteAuth } from './remoteAuth'
import { generateRelayKey, openFrame, sealFrame } from './relayCrypto'
import { RelayHost, type RelayStatus } from './relayHost'
import { RemoteServer } from './remoteServer'

const HOST_ID = 'host_abcdefghijklmnopqrstuvwxyz'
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

  relayServer = createRelayServer({ authorize: async (k) => (k === 'plan-key' ? 'acct' : null) })
  await new Promise<void>((resolve) => relayServer.listen(0, '127.0.0.1', () => resolve()))
  relayOrigin = `127.0.0.1:${(relayServer.address() as AddressInfo).port}`

  auth = new RemoteAuth(join(dir, 'devices.json'))
  local = new RemoteServer({
    auth,
    userData: dir,
    sendCommand: async () => ({ ok: true }),
    observe: () => () => undefined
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

function startHost(authKey = 'plan-key'): void {
  host = new RelayHost({
    url: `ws://${relayOrigin}/relay/host`,
    authKey,
    hostId: HOST_ID,
    relayKey: key,
    localPort: () => local.port,
    page: '<html>page</html>',
    onStatus: (status) => statuses.push(status)
  })
  host.start()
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
  }>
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
    request: (method, path, body, token) =>
      new Promise((resolve) => {
        const id = String(next++)
        waiters.set(id, (m) => resolve({ status: m.status, data: JSON.parse(m.body || '{}') }))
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
