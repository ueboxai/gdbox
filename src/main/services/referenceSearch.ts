/** Opt-in visual search. Reuse the user's search binding. No browser cookies, embedded pages or
 * renderer requests to search results. Only a bounded, decoded JPEG can become a preview. */
import { createHash } from 'node:crypto'
import { lookup } from 'node:dns'
import { lookup as resolveHost } from 'node:dns/promises'
import { mkdir, writeFile } from 'node:fs/promises'
import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { join } from 'node:path'
import type { Session } from 'electron'
import { load } from 'cheerio'
import type { ReferenceCandidate, ReferenceKind } from '../../shared/referenceBoard'
import { referenceMedia } from '../../shared/referencePlayback'
import { getSharp } from '../utils/sharpLoader'
import { proxySessionFor } from '../utils/systemProxyFetch'
import { checkNavigationUrl, checkResolvedAddresses } from './agentBrowser/urlPolicy'
import { MATCH_POOL, referenceMatcher } from './referenceMatch'
import { keepPreviews, markUnused } from './referencePreviews'
import { searchWeb } from './webSearch'

const publicOnly = { allowLocalNetwork: false }
const imageType = /^image\/(?:png|jpeg|webp|gif|avif)\b/i
const videoType = /^video\/(?:mp4|webm|quicktime)\b/i
const htmlType = /^(?:text\/html|application\/xhtml\+xml)\b/i

export function publicUrl(value: string, base?: string): URL {
  const url = new URL(value, base)
  if (!checkNavigationUrl(url.href, publicOnly).ok || url.port || url.href.length > 4096) {
    throw new Error('仅支持标准端口的公网作品链接')
  }
  return url
}

interface Resource {
  url: string
  type: string
  bytes: Buffer
}

interface Reply {
  status: number
  type: string
  /** 要跳去哪。跳转一律交回来，由调用方逐跳检查 */
  location?: string
  body: AsyncIterable<Uint8Array> | Iterable<Uint8Array>
  close: () => void
}
const requestHeaders = {
  Accept: 'text/html,image/*,video/*',
  'User-Agent': 'Mozilla/5.0 GDBox/1.0'
}

/** 直连。检查的就是套接字真正要连的那个地址 */
async function openDirect(url: URL, signal: AbortSignal): Promise<Reply> {
  const get = url.protocol === 'https:' ? httpsGet : httpGet
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    get(
      url,
      {
        signal,
        agent: false,
        headers: requestHeaders,
        lookup(host, options, done) {
          lookup(host, { ...options, all: true }, (err, addresses) => {
            if (err) return done(err, '', 0)
            if (
              !addresses.length ||
              checkResolvedAddresses(
                addresses.map((a) => a.address),
                publicOnly
              )
            ) {
              return done(new Error('拒绝内网地址'), '', 0)
            }
            if (options.all) done(null, addresses)
            else done(null, addresses[0].address, addresses[0].family)
          })
        }
      },
      resolve
    ).on('error', reject)
  })
  return {
    status: response.statusCode ?? 0,
    type: response.headers['content-type'] ?? '',
    location: response.headers.location,
    body: response,
    close: () => response.destroy()
  }
}

/**
 * 走系统代理。域名由代理那头解析，这里只能先查一遍本机的解析结果：
 * 指向内网的照样拒绝；本机解析不出来是常事，交给代理。
 */
async function openProxied(url: URL, signal: AbortSignal, session: Session): Promise<Reply> {
  const addresses = await resolveHost(url.hostname, { all: true }).catch(() => [])
  if (
    checkResolvedAddresses(
      addresses.map((a) => a.address),
      publicOnly
    )
  )
    throw new Error('拒绝内网地址')
  signal.throwIfAborted()
  const { net } = await import('electron')
  return new Promise<Reply>((resolve, reject) => {
    const request = net.request({
      url: url.href,
      session,
      redirect: 'manual'
    })
    for (const [name, value] of Object.entries(requestHeaders)) request.setHeader(name, value)
    const stop = (): void => {
      request.abort()
      reject(signal.reason)
    }
    const close = (): void => {
      signal.removeEventListener('abort', stop)
      request.abort()
    }
    signal.addEventListener('abort', stop, { once: true })
    request.on('error', (error) => {
      signal.removeEventListener('abort', stop)
      reject(error)
    })
    request.on('redirect', (status, _method, location) =>
      resolve({ status, type: '', location, body: [], close })
    )
    request.on('response', (response) =>
      resolve({
        status: response.statusCode,
        type: [response.headers['content-type'] ?? ''].flat()[0],
        body: response as unknown as AsyncIterable<Uint8Array>,
        close
      })
    )
    request.end()
  })
}

export async function readResource(raw: string, signal: AbortSignal, hops = 0): Promise<Resource> {
  if (hops > 3) throw new Error('重定向过多')
  const url = publicUrl(raw)
  const session = await proxySessionFor(url.href)
  const response = session ? await openProxied(url, signal, session) : await openDirect(url, signal)
  try {
    const { status, type, location } = response
    if (status >= 300 && status < 400 && location) {
      return readResource(publicUrl(location, url.href).href, signal, hops + 1)
    }
    if (status !== 200) throw new Error(`HTTP ${status}`)
    if (videoType.test(type)) return { url: url.href, type, bytes: Buffer.alloc(0) }
    if (!imageType.test(type) && !htmlType.test(type)) throw new Error('不支持的媒体类型')
    const max = imageType.test(type) ? 8 * 1024 * 1024 : 2 * 1024 * 1024
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of response.body) {
      const bytes = Buffer.from(chunk)
      size += bytes.length
      if (size > max) {
        if (htmlType.test(type)) break
        throw new Error('预览图过大')
      }
      chunks.push(bytes)
    }
    return { url: url.href, type, bytes: Buffer.concat(chunks) }
  } finally {
    response.close()
  }
}

function isVideoPage(url: URL): boolean {
  const host = url.hostname
  return (
    (/(^|\.)bilibili\.com$/.test(host) && /^\/video\/(BV\w+|av\d+)/i.test(url.pathname)) ||
    (/(^|\.)youtube\.com$/.test(host) &&
      ((url.pathname === '/watch' && !!url.searchParams.get('v')) ||
        /^\/shorts\/[\w-]+/.test(url.pathname))) ||
    (host === 'youtu.be' && url.pathname.length > 1) ||
    (/(^|\.)vimeo\.com$/.test(host) && /^\/\d+/.test(url.pathname))
  )
}

export function pageMetadata(
  html: string,
  url: string
): {
  title: string
  author: string
  video: boolean
  videos: string[]
  previews: string[]
} {
  const $ = load(html)
  const meta = (key: string): string =>
    $(`meta[property="${key}"],meta[name="${key}"]`).first().attr('content')?.trim() ?? ''
  const images = [meta('og:image'), meta('twitter:image'), $('video').first().attr('poster')]
  $('article img,main img,figure img, img[itemprop="image"]')
    .slice(0, 6)
    .each((_, element) => {
      images.push($(element).attr('data-src') || $(element).attr('src'))
    })
  const previews = new Set<string>()
  const videos = new Set<string>()
  $('video[src],video source[src]')
    .slice(0, 5)
    .each((_, el) => {
      const src = $(el).attr('src')
      if (!src) return
      try {
        const file = publicUrl(src, url)
        if (/\.(mp4|webm|mov|m4v)$/i.test(file.pathname)) videos.add(file.href)
      } catch {
        // Only regular, publicly linked HTML5 sources are eligible.
      }
    })
  for (const src of images) {
    if (!src) continue
    try {
      previews.add(publicUrl(src, url).href)
    } catch {
      // Ignore inline data, private hosts and malformed links.
    }
  }
  return {
    title: (meta('og:title') || $('title').first().text()).trim().slice(0, 160),
    author: meta('author').slice(0, 100),
    videos: [...videos].slice(0, 2),
    video:
      isVideoPage(new URL(url)) ||
      !!meta('og:video') ||
      meta('og:type').startsWith('video') ||
      !!$('video').length,
    previews: [...previews].slice(0, 3)
  }
}

export async function savePreview(
  data: Buffer,
  folder: string,
  { width = 1280, height = 960, small = false, unused = false } = {}
): Promise<string> {
  const sharp = await getSharp()
  const image = sharp(data, { limitInputPixels: 40_000_000 })
  const info = await image.metadata()
  if (
    !['jpeg', 'png', 'webp', 'gif', 'heif'].includes(info.format ?? '') ||
    (!small && ((info.width ?? 0) < 160 || (info.height ?? 0) < 90))
  )
    throw new Error('无可用预览')
  // 透明底的图标、界面素材存成 PNG，转 JPEG 会变成一块黑
  const clear = !!info.hasAlpha && !(await image.stats()).isOpaque
  const sized = image.rotate().resize(width, height, { fit: 'inside', withoutEnlargement: true })
  const bytes = await (clear ? sized.png() : sized.jpeg({ quality: 84 })).toBuffer()
  const name = createHash('sha256').update(bytes).digest('hex') + (clear ? '.png' : '.jpg')
  const path = join(folder, name)
  await mkdir(folder, { recursive: true })
  const created = await writeFile(path, bytes, { flag: 'wx' }).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
      return false
    }
  )
  if (!unused) await keepPreviews(folder, [name])
  else if (created) await markUnused(folder, name)
  return path
}
/** 搜来先看看的，没留下就会过期清掉 */
export const saveFound: typeof savePreview = (data, folder, options) =>
  savePreview(data, folder, { ...options, unused: true })

export async function readPicture(
  link: string,
  signal: AbortSignal,
  read = readResource
): Promise<Resource> {
  const picture = await read(publicUrl(link).href, signal)
  if (!imageType.test(picture.type)) throw new Error('不支持的媒体类型')
  return picture
}
/** 依次试几个地址，存下第一张取得到的 */
export async function firstPicture(
  links: string[],
  folder: string,
  signal: AbortSignal,
  read = readResource,
  save = savePreview
): Promise<{ preview: string; image: string } | undefined> {
  for (const link of links) {
    try {
      const picture = await readPicture(link, signal, read)
      return { preview: await save(picture.bytes, folder), image: picture.url }
    } catch {
      if (signal.aborted) break
    }
  }
  return undefined
}

/** 找图的词译成英文。英文的不用译；没配模型、太慢、译不出来就回 undefined，照原词搜 */
export async function toEnglish(query: string): Promise<string | undefined> {
  if (!/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(query)) return query
  try {
    const { resolveBinding, completeText, userMessage } = await import('../ai/piCompletion')
    const { provider, modelId } = await resolveBinding({ role: 'summary' })
    const answer = await completeText(provider, modelId, {
      system:
        'Translate the image search words into the English words artists use on ArtStation. Reply with the search words only, no punctuation or explanation.',
      messages: [userMessage(query)],
      temperature: 0,
      maxTokens: 200,
      reasoning: 'off',
      signal: AbortSignal.timeout(9000)
    })
    const words = answer
      .replace(/["'`.,:]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    return /^[\x20-\x7e]{2,120}$/.test(words) ? words : undefined
  } catch {
    return undefined
  }
}

/** 8×8 明暗走向，缩放和压缩后基本不变 */
export async function fingerprint(path: string): Promise<bigint> {
  const sharp = await getSharp()
  const pixels = await sharp(path)
    .flatten({ background: '#fff' })
    .greyscale()
    .resize(9, 8, { fit: 'fill' })
    .raw()
    .toBuffer()
  let bits = 0n
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++)
      bits = (bits << 1n) | BigInt(pixels[y * 9 + x] > pixels[y * 9 + x + 1])
  return bits
}
/** 缩放、压缩过的同一幅画。差不多一片纯色的走向全是 0，不拿来比 */
export function lookalike(a: bigint, b: bigint): boolean {
  return !!a && !!b && distance(a, b) <= 8
}
function distance(a: bigint, b: bigint): number {
  let rest = a ^ b
  let count = 0
  for (; rest; rest &= rest - 1n) count++
  return count
}
async function dropLookalikes<T extends { preview?: string }>(
  items: T[],
  limit: number
): Promise<T[]> {
  const prints = await Promise.all(
    items.map(({ preview }) => (preview ? fingerprint(preview).catch(() => undefined) : undefined))
  )
  const kept: { item: T; print?: bigint }[] = []
  items.forEach((item, index) => {
    const print = prints[index]
    if (kept.length >= limit) return
    const same = !!print && kept.some((entry) => !!entry.print && lookalike(entry.print, print))
    if (!same) kept.push({ item, print })
  })
  return kept.map(({ item }) => item)
}

export async function searchReferences(
  args: {
    query?: string
    urls?: string[]
    kind: ReferenceKind
    limit: number
    save?: typeof savePreview
  },
  folder: string,
  signal?: AbortSignal,
  providers: {
    search: typeof searchWeb
    read: typeof readResource
    matcher?: typeof referenceMatcher
    english?: (query: string) => Promise<string | undefined>
  } = { search: searchWeb, read: readResource, matcher: referenceMatcher, english: toEnglish }
): Promise<{ candidates: Omit<ReferenceCandidate, 'id'>[]; failures: string[]; notice?: string }> {
  const query = args.query?.trim()
  const save = args.save ?? savePreview
  // 视频只有封面可看，封面不代表内容，不参与核对
  const matcher =
    query && args.kind === 'image' && (await providers.matcher?.ready())
      ? providers.matcher
      : undefined
  // 铺满画布时值得多搜几个作品站；AI 只要几张时照旧
  const artSites = args.kind === 'image' && args.limit > 8 && query && !/site:/i.test(query)
  const result = query
    ? await providers.search(query, {
        limit: matcher ? MATCH_POOL : Math.min(MATCH_POOL, args.limit * 2),
        media: args.kind,
        ...(artSites
          ? { artSites: { english: providers.english?.(query) ?? Promise.resolve(undefined) } }
          : {})
      })
    : undefined
  // 要的多时边核对边取原图，不让人等两遍；只要几张时先挑好再取，不白下载
  const wide = args.limit > 8
  const sorting =
    matcher && query && result?.items
      ? matcher.sort(
          query,
          result.items,
          async (link, stop) => (await readPicture(link, stop, providers.read)).bytes,
          signal
        )
      : undefined
  sorting?.catch(() => undefined)
  if (sorting && result && !wide) result.items = await sorting
  const urls = new Map((args.urls ?? []).map((url) => [url, '']))
  const previews = new Map<string, string[]>()
  for (const item of result?.items ?? []) {
    if (item.previews?.length) previews.set(item.url, item.previews)
  }
  for (const item of result?.items ?? []) if (!urls.has(item.url)) urls.set(item.url, item.title)
  if (!urls.size) throw new Error(result?.error || '未找到作品，请换词或提供公开链接')
  const failures: string[] = []
  // 有的作品取不到图，多备一些；边核对边取时都取，核对完再决定留哪些
  const spare = Math.max(12, Math.ceil(args.limit * 1.6))
  const queue = [...urls].slice(0, spare)
  const wanted = wide && sorting ? queue.length : args.limit
  const enough = new AbortController()
  async function inspect([raw, label]: [string, string]): Promise<Omit<ReferenceCandidate, 'id'>> {
    const source = publicUrl(raw)
    const stop = AbortSignal.any([
      enough.signal,
      AbortSignal.timeout(10000),
      ...(signal ? [signal] : [])
    ])
    // Image search can return the actual artwork, even when the page's social card is a logo.
    const fromPlayer = !!referenceMedia({ kind: args.kind, origin: 'web', source: source.href })
    const links = args.kind === 'video' && !fromPlayer ? [] : (previews.get(raw) ?? [])
    const picture = await firstPicture(links, folder, stop, providers.read, save)
    if (picture)
      return {
        kind: args.kind,
        origin: 'web',
        source: source.href,
        title: (label || source.hostname).slice(0, 160),
        preview: picture.preview,
        ...(args.kind === 'image' ? { image: picture.image } : {})
      }
    const page = await providers.read(source.href, stop).catch((error: unknown) => {
      // A known watch URL is still useful, but it has not been watched.
      if (args.kind === 'video' && isVideoPage(source)) return undefined
      throw error
    })
    const url = page?.url ?? source.href
    const meta =
      page && htmlType.test(page.type) ? pageMetadata(page.bytes.toString(), url) : undefined
    let preview: string | undefined
    let videoUrl: string | undefined
    if (args.kind === 'video' && page && !videoType.test(page.type) && !meta?.video) {
      throw new Error('未找到视频')
    }
    if (args.kind === 'video' && page && videoType.test(page.type)) videoUrl = url
    if (args.kind === 'video' && meta && !isVideoPage(new URL(url))) {
      for (const file of meta.videos) {
        try {
          const found = await providers.read(file, stop)
          if (videoType.test(found.type)) {
            videoUrl = found.url
            break
          }
        } catch {
          if (stop.aborted) break
        }
      }
    }
    if (
      args.kind === 'video' &&
      !args.urls?.includes(raw) &&
      !referenceMedia({ origin: 'web', kind: 'video', source: url, videoUrl })
    ) {
      throw new Error('该页面没有可嵌入的公开视频')
    }
    if (page && imageType.test(page.type)) preview = await save(page.bytes, folder)
    for (const link of meta?.previews ?? []) {
      try {
        const poster = await providers.read(link, stop)
        if (!imageType.test(poster.type)) continue
        preview = await save(poster.bytes, folder)
        break
      } catch {
        if (stop.aborted) break
      }
    }
    if (!preview && args.kind === 'image') throw new Error('未取得有效图片')
    return {
      origin: 'web' as const,
      kind: args.kind,
      source: url,
      videoUrl,
      preview,
      title: (meta?.title || label || source.hostname).slice(0, 160),
      author: meta?.author
    }
  }
  // 谁先取到谁先占位，一张慢图不拖住别的；最后按搜索的排序还原
  const ranked = [...queue.entries()]
  const taken = new Map<
    string,
    { rank: number; url: string; item: Omit<ReferenceCandidate, 'id'> }
  >()
  async function work(): Promise<void> {
    while (ranked.length && taken.size < wanted && !enough.signal.aborted) {
      signal?.throwIfAborted()
      const [rank, entry] = ranked.shift()!
      try {
        const item = await inspect(entry)
        const key = item.kind === 'image' ? item.preview : item.source
        if (key && !taken.has(key)) taken.set(key, { rank, url: entry[0], item })
      } catch (error) {
        if (!enough.signal.aborted)
          failures.push(error instanceof Error ? error.message : '读取失败')
      }
    }
  }
  // 已经够看了就不等剩下的慢图
  const patience = setTimeout(() => {
    if (wide && taken.size >= args.limit / 2) enough.abort()
  }, 6000)
  await Promise.all(Array.from({ length: wide ? 16 : Math.min(8, args.limit) }, work)).finally(() =>
    clearTimeout(patience)
  )
  signal?.throwIfAborted()
  const order = wide && sorting ? (await sorting).map((item) => item.url) : []
  const place = ({ url, rank }: { url: string; rank: number }): number =>
    order.includes(url) ? order.indexOf(url) : order.length + rank
  const suspects = new Set(result?.items?.flatMap((item) => (item.suspectAi ? [item.url] : [])))
  const sorted = [...taken.values()]
    .sort((a, b) => place(a) - place(b))
    .map(({ url, item }) => (suspects.has(url) ? { ...item, suspectAi: true } : item))
  // 同一幅作品常常被转到好几个站，大小和压缩不一样，按画面再去一遍重
  const candidates = (
    wide && args.kind === 'image' ? await dropLookalikes(sorted, args.limit) : sorted
  ).slice(0, args.limit)
  if (!candidates.length)
    throw new Error(`无可用参考（${failures[0] || '无结果'}）。换检索词、站点或公开作品链接。`)
  return { candidates, failures, notice: result?.notice ?? result?.error }
}
