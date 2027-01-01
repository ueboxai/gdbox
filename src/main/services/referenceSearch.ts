/** Opt-in visual search. Reuse the user's search binding. No browser cookies, embedded pages or
 * renderer requests to search results. Only a bounded, decoded JPEG can become a preview. */
import { createHash } from 'node:crypto'
import { lookup } from 'node:dns'
import { mkdir, writeFile } from 'node:fs/promises'
import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { join } from 'node:path'
import { load } from 'cheerio'
import type { ReferenceCandidate, ReferenceKind } from '../../shared/referenceBoard'
import { referenceMedia } from '../../shared/referencePlayback'
import { getSharp } from '../utils/sharpLoader'
import { checkNavigationUrl, checkResolvedAddresses } from './agentBrowser/urlPolicy'
import { MATCH_POOL, referenceMatcher } from './referenceMatch'
import { searchWeb } from './webSearch'

const publicOnly = { allowLocalNetwork: false }
const imageType = /^image\/(?:png|jpeg|webp|gif|avif)\b/i
const videoType = /^video\/(?:mp4|webm|quicktime)\b/i
const htmlType = /^(?:text\/html|application\/xhtml\+xml)\b/i

function publicUrl(value: string, base?: string): URL {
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

async function readResource(raw: string, signal: AbortSignal, hops = 0): Promise<Resource> {
  if (hops > 3) throw new Error('重定向过多')
  const url = publicUrl(raw)
  const get = url.protocol === 'https:' ? httpsGet : httpGet
  // Check the address used by the socket itself, including every redirect.
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    get(
      url,
      {
        signal,
        agent: false,
        headers: { Accept: 'text/html,image/*,video/*', 'User-Agent': 'Mozilla/5.0 GDBox/1.0' },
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
  try {
    const status = response.statusCode ?? 0
    if (status >= 300 && status < 400 && response.headers.location) {
      return readResource(publicUrl(response.headers.location, url.href).href, signal, hops + 1)
    }
    if (status !== 200) throw new Error(`HTTP ${status}`)
    const type = response.headers['content-type'] ?? ''
    if (videoType.test(type)) return { url: url.href, type, bytes: Buffer.alloc(0) }
    if (!imageType.test(type) && !htmlType.test(type)) throw new Error('不支持的媒体类型')
    const max = imageType.test(type) ? 8 * 1024 * 1024 : 2 * 1024 * 1024
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of response) {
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
    response.destroy()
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

async function savePreview(data: Buffer, folder: string): Promise<string> {
  const sharp = await getSharp()
  const image = sharp(data, { limitInputPixels: 40_000_000 })
  const info = await image.metadata()
  if (
    !['jpeg', 'png', 'webp', 'gif', 'heif'].includes(info.format ?? '') ||
    (info.width ?? 0) < 160 ||
    (info.height ?? 0) < 90
  )
    throw new Error('无可用预览')
  const bytes = await image
    .rotate()
    .resize(1280, 960, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 84 })
    .toBuffer()
  const path = join(folder, createHash('sha256').update(bytes).digest('hex') + '.jpg')
  await mkdir(folder, { recursive: true })
  await writeFile(path, bytes, { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error
  })
  return path
}

export async function searchReferences(
  args: { query?: string; urls?: string[]; kind: ReferenceKind; limit: number },
  folder: string,
  signal?: AbortSignal,
  providers: {
    search: typeof searchWeb
    read: typeof readResource
    matcher?: typeof referenceMatcher
  } = { search: searchWeb, read: readResource, matcher: referenceMatcher }
): Promise<{ candidates: Omit<ReferenceCandidate, 'id'>[]; failures: string[]; notice?: string }> {
  const query = args.query?.trim()
  // 视频只有封面可看，封面不代表内容，不参与核对
  const matcher =
    query && args.kind === 'image' && (await providers.matcher?.ready())
      ? providers.matcher
      : undefined
  const result = query
    ? await providers.search(query, {
        limit: matcher ? MATCH_POOL : Math.min(10, args.limit * 2),
        media: args.kind
      })
    : undefined
  if (matcher && query && result?.items) {
    result.items = await matcher.sort(
      query,
      result.items,
      async (link, stop) => {
        const image = await providers.read(publicUrl(link).href, stop)
        if (!imageType.test(image.type)) throw new Error('不支持的媒体类型')
        return image.bytes
      },
      signal
    )
  }
  const urls = new Map((args.urls ?? []).map((url) => [url, '']))
  const previews = new Map<string, string[]>()
  for (const item of result?.items ?? []) {
    if (item.previews?.length) previews.set(item.url, item.previews)
  }
  for (const item of result?.items ?? []) if (!urls.has(item.url)) urls.set(item.url, item.title)
  if (!urls.size) throw new Error(result?.error || '未找到作品，请换词或提供公开链接')
  const failures: string[] = []
  const candidates: Omit<ReferenceCandidate, 'id'>[] = []
  const seen = new Set<string>()
  const queue = [...urls].slice(0, 12)
  async function inspect([raw, label]: [string, string]): Promise<Omit<ReferenceCandidate, 'id'>> {
    const source = publicUrl(raw)
    const deadline = AbortSignal.timeout(10000)
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline
    // Image search can return the actual artwork, even when the page's social card is a logo.
    const fromPlayer = !!referenceMedia({ kind: args.kind, origin: 'web', source: source.href })
    for (const link of args.kind === 'video' && !fromPlayer ? [] : (previews.get(raw) ?? [])) {
      try {
        const image = await providers.read(publicUrl(link).href, stop)
        if (!imageType.test(image.type)) continue
        return {
          kind: args.kind,
          origin: 'web',
          source: source.href,
          title: (label || source.hostname).slice(0, 160),
          preview: await savePreview(image.bytes, folder)
        }
      } catch {
        if (stop.aborted) break
      }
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
    if (page && imageType.test(page.type)) preview = await savePreview(page.bytes, folder)
    for (const link of meta?.previews ?? []) {
      try {
        const poster = await providers.read(link, stop)
        if (!imageType.test(poster.type)) continue
        preview = await savePreview(poster.bytes, folder)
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
  while (queue.length && candidates.length < args.limit) {
    signal?.throwIfAborted()
    const batch = await Promise.allSettled(queue.splice(0, 3).map(inspect))
    signal?.throwIfAborted()
    for (const entry of batch) {
      if (entry.status === 'rejected') {
        failures.push(entry.reason instanceof Error ? entry.reason.message : '读取失败')
        continue
      }
      const item = entry.value
      const key = item.kind === 'image' ? item.preview : item.source
      if (!key || seen.has(key) || candidates.length >= args.limit) continue
      seen.add(key)
      candidates.push(item)
    }
  }
  if (!candidates.length)
    throw new Error(`无可用参考（${failures[0] || '无结果'}）。换检索词、站点或公开作品链接。`)
  return { candidates, failures, notice: result?.notice ?? result?.error }
}
