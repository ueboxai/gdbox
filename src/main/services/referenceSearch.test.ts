import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {} }))
vi.mock('./webSearch', () => ({ searchWeb: vi.fn() }))
const { searchReferences } = await import('./referenceSearch')
type Providers = NonNullable<Parameters<typeof searchReferences>[3]>
type Hit = { title: string; url: string; previews: string[] }

let folder: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ref-search-'))
})
afterEach(() => rm(folder, { recursive: true, force: true }))

const hits: Hit[] = Array.from({ length: 30 }, (_, n) => ({
  title: String(n),
  url: `https://example.com/${n}`,
  previews: [`https://img.example.com/${n}.png`]
}))
/** 每个编号一张不一样的图 */
function picture(seed: number, width = 320): Promise<Buffer> {
  const cells = Buffer.from(
    Array.from({ length: 48 }, (_, n) => ((seed * 97 + 31) * (n + 7) ** 2) % 256)
  )
  return sharp(cells, { raw: { width: 8, height: 6, channels: 1 } })
    .resize(width, Math.round(width * 0.6), { kernel: 'nearest', fit: 'fill' })
    .png()
    .toBuffer()
}
const read = vi.fn(async (url: string) => {
  const n = Number(/(\d+)\.png/.exec(url)?.[1] ?? 0)
  const bytes = await picture(n)
  return { url, type: 'image/png', bytes }
})
function providers(sort: (items: Hit[]) => Promise<Hit[]>): Providers {
  return {
    search: vi.fn(async () => ({ success: true, items: hits })),
    read,
    matcher: {
      ready: async () => true,
      sort: (_query: string, items: Hit[]) => sort(items)
    }
  } as unknown as Providers
}

it('铺满画布时边核对边取图，最后仍按核对的先后排', async () => {
  read.mockClear()
  let finish!: () => void
  const waiting = new Promise<void>((resolve) => (finish = resolve))
  const search = searchReferences(
    { query: '机甲', kind: 'image', limit: 24 },
    folder,
    undefined,
    providers(async (items) => {
      await waiting
      return [...items].reverse()
    })
  )
  // 还没核对完就已经在取图
  await vi.waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(5))
  finish()
  const { candidates } = await search
  expect(candidates.map((item) => item.title)).toEqual(
    Array.from({ length: 24 }, (_, n) => String(29 - n))
  )
  expect(candidates[0].image).toBe('https://img.example.com/29.png')
})

it('只要几张时先挑好再取，不白下载', async () => {
  read.mockClear()
  const { candidates } = await searchReferences(
    { query: '机甲', kind: 'image', limit: 3 },
    folder,
    undefined,
    providers(async (items) => [...items].reverse())
  )
  expect(candidates.map((item) => item.title)).toEqual(['29', '28', '27'])
  expect(read.mock.calls.length).toBeLessThanOrEqual(6)
})

it('同一幅作品被转到别的站，只留排在前面的那张', async () => {
  const twins = providers(async (items) => items)
  twins.read = (async (url: string) => {
    const n = Number(/(\d+)\.png/.exec(url)?.[1])
    // 1 号是 0 号缩小后的转载
    return { url, type: 'image/png', bytes: await picture(n === 1 ? 0 : n, n === 1 ? 240 : 320) }
  }) as Providers['read']
  const { candidates } = await searchReferences(
    { query: '机甲', kind: 'image', limit: 24 },
    folder,
    undefined,
    twins
  )
  const titles = candidates.map((item) => item.title)
  expect(titles).toContain('0')
  expect(titles).not.toContain('1')
})

it('只有铺满画布找图时才加搜作品站', async () => {
  const wide = providers(async (items) => items)
  wide.english = async () => 'mecha'
  const ask = (kind: 'image' | 'video', limit: number): Promise<unknown> =>
    searchReferences({ query: '机甲', kind, limit }, folder, undefined, wide).catch(() => undefined)
  await ask('image', 24)
  expect(vi.mocked(wide.search).mock.lastCall?.[1]).toHaveProperty('artSites')
  await ask('image', 3)
  expect(vi.mocked(wide.search).mock.lastCall?.[1]).not.toHaveProperty('artSites')
  await ask('video', 24)
  expect(vi.mocked(wide.search).mock.lastCall?.[1]).not.toHaveProperty('artSites')
})
