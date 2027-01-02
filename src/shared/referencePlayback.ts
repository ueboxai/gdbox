import { isBilibiliVideoUrl } from './bilibiliUrl'
import type { ReferenceCandidate } from './referenceBoard'

export type ReferenceMedia = { kind: 'frame' | 'direct'; url: string }
export interface FrameCommand {
  name: string
  action: 'read' | 'seek' | 'play' | 'pause'
  time?: number
  /** 只在要改的时候给。每次都给会把用户在播放器里打开的声音关掉 */
  muted?: boolean
}
export interface FrameState {
  currentTime: number
  duration: number
  paused: boolean
  ended: boolean
  seeking: boolean
  readyState: number
  muted: boolean
}
export type ReferencePlayer = Pick<
  HTMLVideoElement,
  'currentTime' | 'duration' | 'paused' | 'readyState' | 'play' | 'pause' | 'seeking'
> & {
  snapshot?: () => Promise<number>
}

function publicSource(source: string): URL | undefined {
  try {
    const url = new URL(source)
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      url.href.length > 4096
    )
      return
    if (
      !url.hostname.includes('.') ||
      /\.(?:localhost|local|internal|lan|\d+)\.?$/i.test(url.hostname)
    )
      return
    return url
  } catch {
    return
  }
}

// Only construct canonical player addresses. No iframe URL, code or parameters from page metadata.
export function referenceMedia(
  item: Pick<ReferenceCandidate, 'kind' | 'source' | 'origin' | 'videoUrl'>
): ReferenceMedia | undefined {
  if (item.kind !== 'video' || item.origin !== 'web') return
  const url = publicSource(item.source)
  if (!url) return
  const { hostname, pathname: pathName } = url
  if (isBilibiliVideoUrl(url.href)) {
    const id = pathName.match(/^\/video\/(BV[a-zA-Z0-9]+|av\d+)\/?$/)?.[1]
    if (!id) return
    const params = new URLSearchParams({ autoplay: '0', muted: '0', danmaku: '0' })
    params.set(id.startsWith('BV') ? 'bvid' : 'aid', id.startsWith('BV') ? id : id.slice(2))
    const page = url.searchParams.get('p')
    if (page && /^[1-9]\d{0,4}$/.test(page)) params.set('p', page)
    return { kind: 'frame', url: 'https://player.bilibili.com/player.html?' + params.toString() }
  }
  if (['www.youtube.com', 'youtube.com', 'm.youtube.com', 'youtu.be'].includes(hostname)) {
    const id =
      hostname === 'youtu.be'
        ? pathName.slice(1)
        : pathName === '/watch'
          ? url.searchParams.get('v')
          : pathName.match(/^\/(?:shorts|embed)\/([^/]+)/)?.[1]
    if (id && /^[\w-]{11}$/.test(id))
      return {
        kind: 'frame',
        url: 'https://www.youtube-nocookie.com/embed/' + id + '?playsinline=1&autoplay=0'
      }
  }
  if (['vimeo.com', 'www.vimeo.com', 'player.vimeo.com'].includes(hostname)) {
    const id = pathName.match(/^\/(?:video\/)?(\d+)\/?$/)?.[1]
    if (id)
      return {
        kind: 'frame',
        url: 'https://player.vimeo.com/video/' + id + '?dnt=1&autopause=0'
      }
  }
  const direct = item.videoUrl
    ? publicSource(item.videoUrl)
    : /\.(mp4|webm|mov|m4v)$/i.test(pathName)
      ? url
      : undefined
  if (direct) return { kind: 'direct', url: direct.href }
  return undefined
}

export function isReferenceFrame(address: string): boolean {
  const url = publicSource(address)
  if (!url || url.protocol !== 'https:') return false
  return (
    (url.hostname === 'player.bilibili.com' && url.pathname === '/player.html') ||
    (url.hostname === 'www.youtube-nocookie.com' && /^\/embed\/[\w-]{11}$/.test(url.pathname)) ||
    (url.hostname === 'player.vimeo.com' && /^\/video\/\d+$/.test(url.pathname))
  )
}
