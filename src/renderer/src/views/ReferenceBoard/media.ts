import type { ReferenceCandidate } from '@core/shared/referenceBoard'
import { referenceMedia, type ReferenceMedia } from '@core/shared/referencePlayback'
import { toLocalResourceUrl } from '@renderer/utils/localResource'

const MEASURE_MS = 5000

function local(file?: string): string | undefined {
  return file && /^(?:[A-Za-z]:[\\/]|\/[^/])/.test(file) ? toLocalResourceUrl(file) : undefined
}
/** 能当图片显示的地址。本地视频没有单独的封面 */
export function pictureOf(item: ReferenceCandidate): string | undefined {
  if (item.origin === 'web') return local(item.preview)
  return item.kind === 'image' ? local(item.source) : undefined
}
export function playerOf(item: ReferenceCandidate): ReferenceMedia | undefined {
  if (item.kind !== 'video') return
  if (item.origin === 'web') return referenceMedia(item)
  const url = local(item.source)
  return url ? { kind: 'direct', url } : undefined
}

/** 宽高比。读不出来按常见比例，不让一张坏图挡住整块参考板 */
export function measureRatio(item: ReferenceCandidate): Promise<number> {
  const fallback = item.kind === 'video' ? 16 / 9 : 4 / 3
  const picture = pictureOf(item)
  const video = picture || item.origin === 'web' ? undefined : playerOf(item)?.url
  if (!picture && !video) return Promise.resolve(fallback)
  return new Promise((resolve) => {
    const done = (w: number, h: number): void => {
      clearTimeout(timer)
      resolve(w > 0 && h > 0 ? Math.max(0.2, Math.min(6, w / h)) : fallback)
    }
    const timer = setTimeout(() => done(0, 0), MEASURE_MS)
    if (picture) {
      const image = new Image()
      image.onload = () => done(image.naturalWidth, image.naturalHeight)
      image.onerror = () => done(0, 0)
      image.src = picture
    } else {
      const el = document.createElement('video')
      el.preload = 'metadata'
      el.muted = true
      el.onloadedmetadata = () => {
        done(el.videoWidth, el.videoHeight)
        el.removeAttribute('src')
        el.load()
      }
      el.onerror = () => done(0, 0)
      el.src = video!
    }
  })
}

/** 没写协议时，结尾是这些才当网址。别的要当网址就带上 https:// */
const SUFFIX =
  /\.(?:com|net|org|edu|gov|io|co|ai|app|dev|art|design|studio|gallery|site|online|shop|blog|games?|gg|tv|me|cc|xyz|info|cn|hk|tw|jp|kr|sg|uk|de|fr|eu|it|es|nl|pl|se|ru|ca|au|br|in|us|be)$/i
/** 输入的是不是网址。「S.T.A.L.K.E.R」「ue5.4」「node.js」这类带点的词不算 */
export function isAddress(text: string): boolean {
  const found = /^(https?:\/\/)?([\w-]+(?:\.[\w-]+)+)(?::\d+)?(?:[/?#]\S*)?$/i.exec(text)
  return !!found && (!!found[1] || SUFFIX.test(found[2]))
}

export const withScheme = (address: string): string =>
  /^https?:/i.test(address) ? address : 'https://' + address

export const clock = (seconds: number): string =>
  Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
