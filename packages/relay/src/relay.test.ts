/**
 * @vitest-environment node
 */
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'

import { createRelayServer } from './relay'

const HOST_ID = 'host_abcdefghijklmnopqrstuvwxyz'
let server: Server
let origin: string

beforeEach(async () => {
  server = createRelayServer({
    authorize: async (key) => (key.startsWith('good') ? key.slice(0, 6) : null),
    maxHostsPerAccount: 1,
    pageTimeoutMs: 500
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  origin = `127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

interface Socket {
  ws: WebSocket
  messages: unknown[]
  closed: Promise<number>
  next(): Promise<unknown>
}

async function open(path: string): Promise<Socket> {
  const ws = new WebSocket(`ws://${origin}${path}`)
  const messages: unknown[] = []
  const waiters: Array<() => void> = []
  ws.on('message', (raw) => {
    const text = String(raw)
    try {
      messages.push(JSON.parse(text))
    } catch {
      messages.push(text)
    }
    waiters.splice(0).forEach((wake) => wake())
  })
  const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)))
  await new Promise<void>((resolve, reject) => {
    ws.on('open', () => resolve())
    ws.on('error', reject)
  })
  let read = 0
  const next = async (): Promise<unknown> => {
    while (messages.length <= read) await new Promise<void>((wake) => waiters.push(wake))
    return messages[read++]
  }
  return { ws, messages, closed, next }
}

async function host(key = 'good-1', hostId = HOST_ID): Promise<Socket> {
  const socket = await open('/relay/host')
  socket.ws.send(JSON.stringify({ t: 'hello', key, hostId }))
  return socket
}

describe('relay', () => {
  it('key 不认就断开', async () => {
    const h = await host('bad')
    expect(await h.closed).toBe(4003)
  })

  it('手机和主机之间原样转发，两边谁关都通知另一边', async () => {
    const h = await host()
    expect(await h.next()).toEqual({ t: 'ready' })

    const phone = await open(`/relay/c/${HOST_ID}`)
    const opened = (await h.next()) as { t: string; ch: string }
    expect(opened.t).toBe('open')

    phone.ws.send('sealed-from-phone')
    expect(await h.next()).toEqual({ t: 'data', ch: opened.ch, d: 'sealed-from-phone' })

    h.ws.send(JSON.stringify({ t: 'data', ch: opened.ch, d: 'sealed-from-host' }))
    expect(await phone.next()).toBe('sealed-from-host')

    phone.ws.close()
    expect(await h.next()).toEqual({ t: 'close', ch: opened.ch })
    h.ws.close()
  })

  it('主机不在线时手机连不上、页面回 503', async () => {
    const phone = await open(`/relay/c/${HOST_ID}`)
    expect(await phone.closed).toBe(4404)
    expect((await fetch(`http://${origin}/relay/h/${HOST_ID}/`)).status).toBe(503)
  })

  it('页面由主机经通道回过来', async () => {
    const h = await host()
    await h.next()
    h.ws.on('message', (raw) => {
      const message = JSON.parse(String(raw)) as { t: string; id: string }
      if (message.t === 'page')
        h.ws.send(JSON.stringify({ t: 'page', id: message.id, html: '<p>x</p>' }))
    })
    const res = await fetch(`http://${origin}/relay/h/${HOST_ID}/`)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('<p>x</p>')
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'")
    h.ws.close()
  })

  it('主机 id 被别的 key 占着时不让顶掉；同一账号超过主机数上限被拒', async () => {
    const first = await host('good-1')
    await first.next()

    const thief = await host('good-2')
    expect(await thief.closed).toBe(4009)

    const second = await host('good-1', 'host_zyxwvutsrqponmlkjihgfedcba')
    expect(await second.closed).toBe(4029)
    first.ws.close()
  })
})
