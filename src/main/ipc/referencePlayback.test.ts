import { describe, expect, it, vi, type Mock } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { isReferenceFrame, referenceMedia } from '../../shared/referencePlayback'
import { controlReferenceFrame } from './referencePlayback'

const media = (source: string, videoUrl?: string): ReturnType<typeof referenceMedia> =>
  referenceMedia({ kind: 'video', origin: 'web', source, videoUrl })

describe('reference players', () => {
  it.each([
    [
      'https://www.bilibili.com/video/BV14L41147JS/?p=3&autoplay=1',
      'https://player.bilibili.com/player.html?autoplay=0&muted=0&danmaku=0&bvid=BV14L41147JS&p=3'
    ],
    [
      'https://m.bilibili.com/video/av123?p=4%26page=1',
      'https://player.bilibili.com/player.html?autoplay=0&muted=0&danmaku=0&aid=123'
    ],
    [
      'https://youtu.be/abcdef-0123?rel=1',
      'https://www.youtube-nocookie.com/embed/abcdef-0123?playsinline=1&autoplay=0'
    ],
    ['https://vimeo.com/55123', 'https://player.vimeo.com/video/55123?dnt=1&autopause=0']
  ])('maps only known public IDs, ignoring other player parameters on %s', (source, url) => {
    expect(media(source)).toEqual({ kind: 'frame', url })
    expect(isReferenceFrame(url)).toBe(true)
  })
  it('never frames arbitrary web pages or treats local resources as web media', () => {
    for (const value of [
      'file:///a.mp4',
      'javascript:alert(1)',
      'http://127.1/a.mp4',
      'https://[::1]/clip.mp4',
      'http://a.localhost./one.mp4',
      'https://a:b@example.org/test.mp4',
      'https://foo.net:8000/a.mp4',
      'https://player.bilibili.com.evil.example/player.html',
      'https://www.bilibili.com/video/BV12/../login',
      'https://player.vimeo.com/profile',
      'https://youtu.be/incomplete',
      'https://www.youtube-nocookie.com/embed/clip'
    ]) {
      expect(isReferenceFrame(value)).toBe(false)
      expect(media(value)).toBeUndefined()
    }
    expect(media('https://example.com/watch', 'http://localhost/video.mp4')).toBeUndefined()
    expect(media('https://example.com/a.webm?v=1')).toEqual({
      kind: 'direct',
      url: 'https://example.com/a.webm?v=1'
    })
    expect(
      referenceMedia({ kind: 'video', origin: 'local', source: 'https://example.com/a.mp4' })
    ).toBeUndefined()
  })
})

const name = 'gdbox-reference-feb7a421-6558-49b4-baed-04b22afe0a59'
const request = { name, action: 'seek', time: 2.1, muted: true }
const playback = {
  currentTime: 2.1,
  duration: 120,
  paused: true,
  ended: false,
  seeking: false,
  readyState: 4,
  muted: false
}
function setup(url = 'https://player.bilibili.com/player.html?bvid=BV14L41147JS'): {
  event: IpcMainInvokeEvent
  executeJavaScript: Mock<(script: string) => Promise<unknown>>
} {
  const executeJavaScript = vi
    .fn<(script: string) => Promise<unknown>>()
    .mockResolvedValue(playback)
  const mainFrame = { frames: [{ name, url, isDestroyed: () => false, executeJavaScript }] }
  const event = { senderFrame: mainFrame, sender: { mainFrame } } as unknown as IpcMainInvokeEvent
  return { event, executeJavaScript }
}
describe('reference frame IPC', () => {
  it('only dispatches bounded controls from the top frame to an existing player it owns', async () => {
    const { event, executeJavaScript } = setup()
    for (const extra of [
      { action: 'script' },
      { time: NaN },
      { time: -1 },
      { time: 604801 },
      { name: 'other' },
      { url: 'https://example.org/' }
    ]) {
      expect(await controlReferenceFrame(event, { ...request, ...extra })).toMatchObject({
        success: false
      })
    }
    expect(
      await controlReferenceFrame({ ...event, senderFrame: null } as IpcMainInvokeEvent, request)
    ).toMatchObject({ success: false })
    expect(
      await controlReferenceFrame(event, { ...request, name: name.replace('feb7', 'aaaa') })
    ).toEqual({ success: true, data: null })
    expect(executeJavaScript).not.toHaveBeenCalled()
    const foreign = setup('https://player.bilibili.com/profile')
    expect(await controlReferenceFrame(foreign.event, request)).toMatchObject({ success: false })
    expect(foreign.executeJavaScript).not.toHaveBeenCalled()
  })
  it('returns just playback state and handles incomplete or invalid player results', async () => {
    const { event, executeJavaScript } = setup()
    executeJavaScript
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...playback, duration: Infinity })
      .mockResolvedValueOnce({ ...playback, secret: 'filtered' })
    expect(await controlReferenceFrame(event, request)).toEqual({ success: true, data: null })
    expect(await controlReferenceFrame(event, request)).toMatchObject({ success: false })
    expect(await controlReferenceFrame(event, request)).toEqual({ success: true, data: playback })
    expect(executeJavaScript.mock.calls.at(-1)?.[0]).toContain('"time":2.1')
  })
  it('只读进度时不碰声音，明确要求时才改', async () => {
    const { event, executeJavaScript } = setup()
    const video = { ...playback, muted: false }
    vi.stubGlobal('document', { querySelector: () => video })
    executeJavaScript.mockImplementation(async (script) => (0, eval)(script))
    try {
      const read = { name, action: 'read' }
      expect(await controlReferenceFrame(event, read)).toMatchObject({ data: { muted: false } })
      await controlReferenceFrame(event, { ...read, muted: true })
      expect(video.muted).toBe(true)
      video.muted = false
      await controlReferenceFrame(event, read)
      expect(video.muted).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
