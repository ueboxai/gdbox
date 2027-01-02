/**
 * 参考板旁边的网页：把网页里的图和视频收进参考板。
 *
 * 网页本身由内置浏览器（`agentBrowser`）管，这里只挂在参考板专用的那个会话上，
 * 助手对话里的网页没有采集按钮。取图用网页自己的登录状态，需要登录才能看的站点也收得到。
 */
import { app, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import {
  REFERENCE_BROWSER,
  type ReferenceCandidate,
  type ReferenceClip,
  type ReferenceMark
} from '../../../shared/referenceBoard'
import { referenceMedia } from '../../../shared/referencePlayback'
import { sendToAppWindows } from '../../appWindows'
import { mt } from '../../i18n'
import { setBrowserExtension } from '../agentBrowser'
import { checkNavigationUrl } from '../agentBrowser/urlPolicy'
import { logger } from '../logger'
import { savePreview } from '../referenceSearch'
import { buildClipScript, type HostMessage } from './page'

const WORLD = 'gdbox-reference'
const BINDING = 'gdboxClip'
const MAX_IMAGE_BYTES = 60 * 1024 * 1024
/** 收进来的图要能当生成素材，比搜索结果的预览大 */
const CLIP_SIZE = { width: 2560, height: 2560, small: true }

const address = z.string().max(8192)
/** 有的网页把整张图写在地址里，比网址长得多 */
const picture = z
  .string()
  .max(8_000_000)
  .refine((v) => v.startsWith('data:image/') || v.length <= 8192)
const clip = z.object({
  kind: z.enum(['image', 'video']),
  src: picture,
  // 备用的那张用不了，不连累原图
  alt: picture.optional().catch(undefined),
  page: address,
  title: z.string().transform((v) => v.trim().slice(0, 160)),
  author: z
    .string()
    .transform((v) => v.slice(0, 100))
    .optional(),
  poster: picture.optional().catch(undefined),
  start: z.number().finite().min(0).max(604800).optional()
})
type Clip = z.infer<typeof clip>
const message = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }),
  z.object({ type: z.literal('add'), call: z.string().max(20), item: clip }),
  z.object({ type: z.literal('remove'), id: z.string().max(80) }),
  z.object({ type: z.literal('drag'), item: clip.nullable() })
])
const unread = z.object({ type: z.literal('add'), call: z.string().max(20) })
/** 收不了的也要回一声，不然网页上一直显示「已收进」 */
export function readMessage(
  payload: string
): z.infer<typeof message> | { failed: string } | undefined {
  const raw: unknown = JSON.parse(payload)
  const parsed = message.safeParse(raw)
  if (parsed.success) return parsed.data
  const add = unread.safeParse(raw)
  return add.success ? { failed: add.data.call } : undefined
}

/** 列表页给的是缩略图，这几个站点换个路径就是大图。取不到就退回原地址 */
const LARGER: [RegExp, string][] = [
  [/(artstation\.com\/.+\/)(?:smaller_square|small_square|medium|small)\//, '$1large/'],
  [/(i\.pinimg\.com\/)\d+x(?:\d+)?(?:_RS)?\//, '$1originals/'],
  [/(pbs\.twimg\.com\/.+[?&]name=)\w+/, '$1orig'],
  [/(hdslb\.com\/[^@]+)@.*$/, '$1']
]

export function imageCandidates(src: string, alt?: string): string[] {
  const larger = src.startsWith('data:')
    ? []
    : LARGER.filter(([from]) => from.test(src)).map(([from, to]) => src.replace(from, to))
  return [...new Set([...larger, src, alt ?? ''])].filter(Boolean)
}

function publicUrl(url: string): string | undefined {
  const checked = checkNavigationUrl(url, { allowLocalNetwork: false })
  return checked.ok && !checked.url.port && checked.url.href.length <= 4096
    ? checked.url.href
    : undefined
}

async function fetchImage(
  url: string,
  page: string,
  get: (url: string, init: RequestInit) => Promise<Response>
): Promise<Buffer | undefined> {
  const inline = /^data:image\/[\w+.-]+;base64,/.exec(url)
  if (inline) return Buffer.from(url.slice(inline[0].length), 'base64')
  const target = publicUrl(url)
  if (!target) return undefined
  // 不少图床只认自己网站来的请求。只给站点根地址：给完整网址会被浏览器拦下
  const response = await get(target, {
    headers: { Referer: new URL(page).origin + '/' },
    signal: AbortSignal.timeout(15_000)
  })
  if (!response.ok || Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES)
    return undefined
  const bytes = Buffer.from(await response.arrayBuffer())
  return bytes.length <= MAX_IMAGE_BYTES ? bytes : undefined
}

/** 网页里的一项 → 参考板素材。取不到图回 undefined */
export async function resolveClip(
  item: Clip,
  folder: string,
  get: (url: string, init: RequestInit) => Promise<Response>
): Promise<ReferenceCandidate | undefined> {
  const source = publicUrl(item.page)
  if (!source) return undefined
  const pictures = item.kind === 'image' ? imageCandidates(item.src, item.alt) : [item.poster ?? '']
  let preview: string | undefined
  let image: string | undefined
  for (const url of pictures.filter(Boolean)) {
    try {
      const bytes = await fetchImage(url, source, get)
      if (!bytes) continue
      preview = await savePreview(bytes, folder, CLIP_SIZE)
      image = item.kind === 'image' ? publicUrl(item.src) : undefined
      break
    } catch {
      // 换下一个地址
    }
  }
  const base = {
    id: randomUUID(),
    origin: 'web' as const,
    source,
    title: item.title || new URL(source).hostname,
    author: item.author,
    preview
  }
  if (item.kind === 'image') return preview ? { ...base, kind: 'image', image } : undefined
  const videoUrl = item.src !== item.page ? publicUrl(item.src) : undefined
  const video = { ...base, kind: 'video' as const, start: item.start || undefined, videoUrl }
  // 播不了也没有画面，收进来只是一块空白
  return preview || referenceMedia(video) ? video : undefined
}

interface Page {
  contents: WebContents
  context: number
}
const pages = new Map<number, Page>()
let marks: ReferenceMark[] = []
let dragged: { item: Clip; contents: WebContents } | undefined

const push = (event: ReferenceClip): void => sendToAppWindows('agent-v3:reference-clip', event)

function tell({ contents, context }: Page, payload: HostMessage): void {
  if (contents.isDestroyed()) return
  void contents.debugger
    .sendCommand('Runtime.evaluate', {
      expression: `globalThis.__gdboxClip?.(${JSON.stringify(payload)})`,
      contextId: context
    })
    .catch(() => undefined)
}

/** 参考板上现有的内容，网页上据此显示「已收进」 */
export function setReferenceMarks(next: ReferenceMark[]): void {
  marks = next
  for (const page of pages.values()) tell(page, { type: 'marks', marks })
}

function save(item: Clip, contents: WebContents): Promise<ReferenceCandidate | undefined> {
  const folder = join(app.getPath('userData'), 'reference-boards', 'previews')
  return resolveClip(item, folder, (url, init) => contents.session.fetch(url, init))
}

/** 网页里拖出来的那张落到了画布上 */
export async function takeDraggedClip(): Promise<ReferenceCandidate | undefined> {
  const current = dragged
  dragged = undefined
  return current && !current.contents.isDestroyed()
    ? save(current.item, current.contents)
    : undefined
}

async function receive(contents: WebContents, context: number, payload: string): Promise<void> {
  const data = readMessage(payload)
  if (!data) return
  const page = { contents, context }
  if ('failed' in data) return tell(page, { type: 'done', call: data.failed, ok: false })
  if (data.type === 'ready') {
    pages.set(contents.id, page)
    tell(page, { type: 'marks', marks })
  } else if (data.type === 'remove') {
    push({ type: 'remove', id: data.id })
  } else if (data.type === 'drag') {
    if (data.item) {
      dragged = { item: data.item, contents }
      push({ type: 'drag', active: true })
    } else {
      // 松手时网页和画布各收到一次事件，先后不定；晚一点清，画布还来得及取
      const ended = dragged
      setTimeout(() => {
        if (dragged !== ended) return
        dragged = undefined
        push({ type: 'drag', active: false })
      }, 400)
    }
  } else {
    const item = await save(data.item, contents).catch((error: unknown) => {
      logger.info(`[ReferenceClip] 没有收到：${String(error)}`)
      return undefined
    })
    if (item) push({ type: 'add', item })
    tell(page, { type: 'done', call: data.call, ok: !!item, id: item?.id })
  }
}

const IMAGE_SEARCH = 'https://www.bing.com/images/search?q='

/** 必应图片第一次打开常常说「没有结果」，同一个词再开一次就有了。替用户重开一次 */
function retryEmptySearch(contents: WebContents): void {
  let retried = ''
  contents.on('did-stop-loading', () => {
    const url = contents.getURL()
    if (!url.startsWith(IMAGE_SEARCH) || url === retried) return
    void contents
      .executeJavaScript("!!document.querySelector('#mmComponent_images_1, a[m]')")
      .then((found: boolean) => {
        if (found || contents.isDestroyed() || contents.getURL() !== url) return
        retried = url
        contents.reload()
      })
      .catch(() => undefined)
  })
}

async function attach(contents: WebContents): Promise<void> {
  const { debugger: port } = contents
  // `destroyed` 之后再读 `contents.id` 也可能抛
  const id = contents.id
  port.on('message', (_event, method, params) => {
    if (method !== 'Runtime.bindingCalled' || params.name !== BINDING) return
    void receive(contents, params.executionContextId, params.payload).catch(() => undefined)
  })
  contents.once('destroyed', () => pages.delete(id))
  const source = buildClipScript({
    add: mt('reference.add'),
    added: mt('reference.added'),
    undo: mt('reference.undo'),
    failed: mt('reference.failed')
  })
  await port.sendCommand('Runtime.enable')
  await port.sendCommand('Runtime.addBinding', { name: BINDING, executionContextName: WORLD })
  await port.sendCommand('Page.enable')
  await port.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
    source,
    worldName: WORLD,
    runImmediately: true
  })
}

async function clickable(page: Page, x: number, y: number): Promise<boolean> {
  const reply = await page.contents.debugger
    .sendCommand('Runtime.evaluate', {
      expression: `!!globalThis.__gdboxClipAt?.(${x},${y})`,
      contextId: page.context,
      returnByValue: true
    })
    .catch(() => undefined)
  return reply?.result?.value === true
}

export function registerReferenceClip(): void {
  setBrowserExtension(REFERENCE_BROWSER, {
    searchUrl: (query) => IMAGE_SEARCH + encodeURIComponent(query),
    attach: (contents) => {
      retryEmptySearch(contents)
      void attach(contents).catch((error: unknown) =>
        logger.warn(`[ReferenceClip] 网页上不会出现采集按钮：${String(error)}`)
      )
    },
    async menu(contents, { x, y }) {
      const page = pages.get(contents.id)
      if (!page || !(await clickable(page, x, y))) return []
      return [{ label: mt('reference.add'), click: () => tell(page, { type: 'keep', x, y }) }]
    }
  })
}
