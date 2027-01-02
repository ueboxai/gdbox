import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))
vi.mock('../agentBrowser', () => ({ setBrowserExtension: vi.fn() }))
vi.mock('../../appWindows', () => ({ sendToAppWindows: vi.fn() }))
vi.mock('../webSearch', () => ({ searchWeb: vi.fn() }))
const { imageCandidates, readMessage, resolveClip } = await import('./index')

let folder: string
let bytes: Uint8Array<ArrayBuffer>
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ref-clip-'))
  const image = { create: { width: 320, height: 180, channels: 3, background: 'red' } } as const
  bytes = new Uint8Array(await sharp(image).png().toBuffer())
})
afterEach(() => rm(folder, { recursive: true, force: true }))

const clip = {
  kind: 'image' as const,
  src: 'https://i.pinimg.com/236x/a/b.jpg',
  page: 'https://www.pinterest.com/pin/1/',
  title: '机库'
}

describe('取原图', () => {
  it.each([
    ['https://i.pinimg.com/236x/a/b.jpg', 'https://i.pinimg.com/originals/a/b.jpg'],
    [
      'https://cdna.artstation.com/p/assets/1/medium/x.jpg',
      'https://cdna.artstation.com/p/assets/1/large/x.jpg'
    ],
    ['https://i0.hdslb.com/bfs/a.jpg@672w_378h.webp', 'https://i0.hdslb.com/bfs/a.jpg']
  ])('%s 先试大图，原地址留作备用', (src, larger) => {
    expect(imageCandidates(src)).toEqual([larger, src])
  })
  it('不认识的站点只用页面给的地址，不重复', () => {
    expect(imageCandidates('https://a.com/x.jpg', 'https://a.com/x.jpg')).toEqual([
      'https://a.com/x.jpg'
    ])
  })
})

describe('读网页发来的消息', () => {
  const add = (item: object): string =>
    JSON.stringify({ type: 'add', call: '7', item: { ...clip, ...item } })
  const long = 'data:image/png;base64,' + 'A'.repeat(20_000)

  it('整张图写在地址里的也收得进来', async () => {
    expect(readMessage(add({ src: long }))).toMatchObject({ type: 'add', item: { src: long } })
    const src = 'data:image/png;base64,' + Buffer.from(bytes).toString('base64')
    const item = await resolveClip({ ...clip, src }, folder, vi.fn())
    expect(item?.preview?.startsWith(folder)).toBe(true)
    expect(item?.image).toBeUndefined()
  })
  it('备用图用不了，原图照收；原图也用不了就回一声没收到', () => {
    const wrong = 'https://a.com/' + 'a'.repeat(9000)
    expect(readMessage(add({ alt: wrong }))).toMatchObject({ item: { src: clip.src } })
    expect(readMessage(add({ src: wrong }))).toEqual({ failed: '7' })
    expect(readMessage(JSON.stringify({ type: 'unknown' }))).toBeUndefined()
  })
})

describe('把网页里的一项收成素材', () => {
  it('大图取不到就用原地址，来路只报站点首页', async () => {
    const get = vi.fn(async (url: string) =>
      url.includes('originals') ? new Response(null, { status: 403 }) : new Response(bytes)
    )
    const item = await resolveClip(clip, folder, get)
    expect(item).toMatchObject({
      origin: 'web',
      kind: 'image',
      source: clip.page,
      image: clip.src,
      title: '机库'
    })
    expect(item?.preview?.startsWith(folder)).toBe(true)
    expect(get).toHaveBeenLastCalledWith(
      clip.src,
      expect.objectContaining({ headers: { Referer: 'https://www.pinterest.com/' } })
    )
  })
  it('网页给的地址不可信：内网地址一次都不请求', async () => {
    const get = vi.fn(async () => new Response(bytes))
    for (const src of ['http://127.0.0.1/a.png', 'http://192.168.1.1/a.png', 'file:///C:/a.png'])
      expect(await resolveClip({ ...clip, src }, folder, get)).toBeUndefined()
    expect(await resolveClip({ ...clip, page: 'http://localhost/' }, folder, get)).toBeUndefined()
    expect(get).not.toHaveBeenCalled()
  })
  it('取回来的不是图片就不收', async () => {
    const get = async (): Promise<Response> => new Response('<html>登录</html>')
    expect(await resolveClip(clip, folder, get)).toBeUndefined()
  })
  it('视频记下正在看的那一秒；既播不了又没画面的不收', async () => {
    const get = async (): Promise<Response> => new Response(null, { status: 404 })
    const page = 'https://www.bilibili.com/video/BV14L41147JS'
    const video = { ...clip, kind: 'video' as const, page, src: page, start: 12.5 }
    expect(await resolveClip(video, folder, get)).toMatchObject({
      kind: 'video',
      source: page,
      start: 12.5
    })
    const unknown = 'https://example.com/watch'
    expect(
      await resolveClip({ ...video, page: unknown, src: unknown }, folder, get)
    ).toBeUndefined()
  })
})
