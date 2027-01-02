import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { beforeEach, expect, it, vi } from 'vitest'

/** 开着系统代理时取图：每一跳都走代理，内网地址照样不许去 */
const asked: string[] = []
const pages: Record<string, { type?: string; to?: string }> = {
  'https://cdn.example.com/a.png': { type: 'image/png' },
  'https://cdn.example.com/hop': { to: 'https://cdn.example.com/a.png' },
  'https://cdn.example.com/inside': { to: 'http://127.0.0.1/a.png' }
}
const proxy = { name: 'proxy' }
vi.mock('electron', () => ({
  app: {},
  net: {
    request: ({ url, session, redirect }: Record<string, unknown>) => {
      expect(session).toBe(proxy)
      expect(redirect).toBe('manual')
      asked.push(url as string)
      const page = pages[url as string]
      return Object.assign(new EventEmitter(), {
        setHeader: () => undefined,
        abort: () => undefined,
        end(this: EventEmitter) {
          if (page?.to) this.emit('redirect', 302, 'GET', page.to, {})
          else if (page)
            this.emit(
              'response',
              Object.assign(Readable.from([Buffer.from('图')]), {
                statusCode: 200,
                headers: { 'content-type': page.type }
              })
            )
        }
      })
    }
  }
}))
vi.mock('node:dns/promises', () => ({
  lookup: async (host: string) => {
    if (host === 'nas.example.com') return [{ address: '192.168.1.2', family: 4 }]
    throw new Error('ENOTFOUND')
  }
}))
vi.mock('../utils/systemProxyFetch', () => ({ proxySessionFor: async () => proxy }))
vi.mock('./webSearch', () => ({ searchWeb: vi.fn() }))
const { readResource } = await import('./referenceSearch')

beforeEach(() => asked.splice(0))
const read = (
  url: string,
  signal = new AbortController().signal
): ReturnType<typeof readResource> => readResource(url, signal)

it('本机解析不出来的域名交给代理，跳转后继续走代理', async () => {
  const found = await read('https://cdn.example.com/hop')
  expect(found).toMatchObject({ url: 'https://cdn.example.com/a.png', type: 'image/png' })
  expect(found.bytes.toString()).toBe('图')
  expect(asked).toEqual(['https://cdn.example.com/hop', 'https://cdn.example.com/a.png'])
})
it('解析到内网的、跳去本机的都不取', async () => {
  await expect(read('https://nas.example.com/a.png')).rejects.toThrow('内网')
  expect(asked).toEqual([])
  await expect(read('https://cdn.example.com/inside')).rejects.toThrow()
  expect(asked).toEqual(['https://cdn.example.com/inside'])
})
it('代理一直不回应时，到时间就停', async () => {
  await expect(read('https://cdn.example.com/stuck', AbortSignal.timeout(50))).rejects.toThrow()
})
