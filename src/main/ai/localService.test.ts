/** @vitest-environment node */
import { createServer, type Server } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { localServiceOf, localServiceStatus } from './localService'

let server: Server | null = null
afterEach(() => {
  server?.close()
  server = null
})

function listen(): Promise<number> {
  return new Promise((resolve) => {
    server = createServer((socket) => socket.end())
    server.listen(0, '127.0.0.1', () => resolve((server!.address() as AddressInfo).port))
  })
}

describe('localServiceOf', () => {
  it('只认这台电脑上的 http(s) 地址', () => {
    expect(localServiceOf('http://127.0.0.1:7860')).toEqual({ host: '127.0.0.1', port: 7860 })
    expect(localServiceOf(' http://localhost:11434/v1 ')).toEqual({
      host: 'localhost',
      port: 11434
    })
    expect(localServiceOf('http://[::1]:8000')).toEqual({ host: '::1', port: 8000 })
    expect(localServiceOf('http://localhost')).toEqual({ host: 'localhost', port: 80 })
    expect(localServiceOf('https://api.example.com/v1')).toBeNull()
    expect(localServiceOf('http://127.0.0.1.example.com')).toBeNull()
    expect(localServiceOf('wss://localhost:1')).toBeNull()
    expect(localServiceOf('')).toBeNull()
  })
})

describe('localServiceStatus', () => {
  it('启动了回真，没启动回假，不在本机的不出现', async () => {
    const up = await listen()
    const closed = await new Promise<number>((resolve) => {
      const probe = createServer()
      probe.listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as AddressInfo
        probe.close(() => resolve(port))
      })
    })
    expect(
      await localServiceStatus([
        { id: 'up', baseUrl: `http://127.0.0.1:${up}/v1` },
        { id: 'down', baseUrl: `http://127.0.0.1:${closed}` },
        { id: 'cloud', baseUrl: 'https://api.example.com' }
      ])
    ).toEqual({ up: true, down: false })
  })
})
