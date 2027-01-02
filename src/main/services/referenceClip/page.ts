/**
 * 采集脚本：放进参考板旁边的网页里，鼠标移到图或视频上时给一个「收进参考板」按钮。
 *
 * 在独立的脚本环境里跑，网页看不见也改不了它。整段会被 `toString()` 送进网页，
 * **不能引用文件里别的东西**。和主进程只有两条路：网页 → 主进程走 `gdboxClip(JSON)`，
 * 主进程 → 网页调 `__gdboxClip(消息)`。
 */
export interface ClipLabels {
  add: string
  added: string
  undo: string
  failed: string
}

/** 网页里读到的一项。都是不可信数据，主进程收到后自己校验 */
export interface PageClip {
  kind: 'image' | 'video'
  /** 图片地址；视频是能直接播放的文件地址，没有就是作品页 */
  src: string
  alt?: string
  page: string
  title: string
  author?: string
  poster?: string
  start?: number
}

export type PageMessage =
  | { type: 'ready' }
  | { type: 'add'; call: string; item: PageClip }
  | { type: 'remove'; id: string }
  | { type: 'drag'; item: PageClip | null }

export type HostMessage =
  | { type: 'marks'; marks: { key: string; id: string }[] }
  | { type: 'done'; call: string; ok: boolean; id?: string }
  | { type: 'keep'; x: number; y: number }

function clipPage(labels: ClipLabels): void {
  const scope = globalThis as unknown as {
    __gdboxClip?: (message: HostMessage) => void
    __gdboxClipAt?: (x: number, y: number) => boolean
    gdboxClip: (payload: string) => void
  }
  if (window.top !== window || scope.__gdboxClip) return
  const MIN = 110
  const send = (message: PageMessage): void => scope.gdboxClip(JSON.stringify(message))
  let marks = new Map<string, string>()
  // 写在网页里的图没有网址，参考板认不出是哪张，这一页自己记
  const inline = new Map<string, string>()
  let target: Element | null = null
  let pointer = { x: -1, y: -1 }
  let dragging = false
  let undoReady = false
  let label = ''
  let calls = 0
  // 先按已收进显示，不让人等；主进程回了结果再定
  const sending = new Map<string, { key: string; el: Element }>()
  // 视频一直在走，刚收的那一刻停留一会儿才看得清，也来得及撤回
  let last: { el: Element; key: string; until: number } | null = null

  const isVideo = (el: Element): el is HTMLVideoElement => el.tagName === 'VIDEO'
  const isImage = (el: Element): el is HTMLImageElement => el.tagName === 'IMG'
  const background = (el: Element): string =>
    /url\(["']?(.*?)["']?\)/.exec(getComputedStyle(el).backgroundImage)?.[1] ?? ''

  // 很多网站在图上盖了一层透明链接，要找的是鼠标底下真正的图
  function find(x: number, y: number): Element | null {
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === host || el === document.body || el === document.documentElement) continue
      const box = el.getBoundingClientRect()
      if (box.width < MIN || box.height < MIN) continue
      if (isVideo(el) || (isImage(el) && el.currentSrc)) return el
      if (box.width < innerWidth * 0.95 && background(el)) return el
    }
    return null
  }
  const absolute = (url: string): string => {
    try {
      return new URL(url, location.href).href
    } catch {
      return ''
    }
  }
  // 取页面给出的最大一档，不要缩略图
  function largest(el: Element): string {
    if (!isImage(el)) return background(el)
    const sources = Array.from(el.closest('picture')?.querySelectorAll('source') ?? [])
    const sets = [el.srcset, ...sources.map((s) => s.srcset)].filter(Boolean).join(', ')
    const list = [...sets.matchAll(/(\S+)\s+([\d.]+)([wx])/g)]
      .map((m) => ({ url: m[1].replace(/^,/, ''), size: Number(m[2]) * (m[3] === 'x' ? 1000 : 1) }))
      .sort((a, b) => b.size - a.size)
    return list[0]?.url || el.currentSrc || el.src
  }
  // 搜图结果页只放缩略图，原图和出处写在链接的数据里
  function searchResult(el: Element): { murl: string; purl?: string; t?: string } | null {
    try {
      const data = JSON.parse(el.closest('a[m]')?.getAttribute('m') ?? '')
      return typeof data?.murl === 'string' ? data : null
    } catch {
      return null
    }
  }
  const meta = (name: string): string =>
    document
      .querySelector<HTMLMetaElement>(`meta[property="${name}"],meta[name="${name}"]`)
      ?.content?.trim() ?? ''

  function read(el: Element, withPoster = true): PageClip {
    const box = el.getBoundingClientRect()
    const author = meta('author') || meta('article:author') || undefined
    if (!isVideo(el)) {
      const link =
        el.closest<HTMLAnchorElement>('a[href]') ??
        (document
          .elementsFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          .find((n) => n.tagName === 'A') as HTMLAnchorElement | undefined)
      const page = /^https?:/.test(link?.href ?? '') ? link!.href : location.href
      const alt = isImage(el) ? el.currentSrc : undefined
      const found = searchResult(el)
      const title = (isImage(el) && (el.alt || el.title)) || meta('og:title') || document.title
      return found
        ? {
            kind: 'image',
            src: absolute(found.murl),
            alt,
            page: found.purl || page,
            title: found.t || title
          }
        : { kind: 'image', src: absolute(largest(el)), alt, page, title, author }
    }
    const direct = /^https?:/.test(el.currentSrc)
    let poster = absolute(el.poster || '')
    if (withPoster) {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = 1280
        canvas.height = Math.round((1280 * el.videoHeight) / el.videoWidth) || 720
        canvas.getContext('2d')!.drawImage(el, 0, 0, canvas.width, canvas.height)
        poster = canvas.toDataURL('image/jpeg', 0.85)
      } catch {
        // 跨域视频截不到画面，用它自带的封面
      }
    }
    return {
      kind: 'video',
      src: direct ? el.currentSrc : location.href,
      page: location.href,
      title: meta('og:title') || document.title,
      author,
      poster,
      start: Math.floor(el.currentTime * 10) / 10
    }
  }
  const keyOf = (clip: PageClip): string =>
    clip.kind === 'image' ? clip.src : clip.page + '#' + Math.floor(clip.start ?? 0)
  function keptKey(el: Element): string | undefined {
    if (last?.el === el && Date.now() < last.until && marks.has(last.key)) return last.key
    const key = keyOf(read(el, false))
    return marks.has(key) ? key : undefined
  }

  // 界面放在影子节点里，不受网站样式影响
  const host = document.createElement('div')
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none'
  const root = host.attachShadow({ mode: 'closed' })
  const style = document.createElement('style')
  style.textContent = `
    *{box-sizing:border-box;font:500 13px/1 "Segoe UI Variable","Segoe UI","Microsoft YaHei UI","PingFang SC",sans-serif}
    button{position:fixed;display:none;align-items:center;gap:6px;height:30px;padding:0 11px 0 8px;border:0;border-radius:99px;background:rgb(20 20 20/88%);color:#fff;box-shadow:0 0 0 1px rgb(255 255 255/16%),0 4px 14px rgb(0 0 0/35%);cursor:pointer;pointer-events:auto;white-space:nowrap}
    button.on{display:flex;animation:in .12s ease-out}
    button:hover,button.done{background:#fff;color:#111}
    button.bad{background:#d12224;color:#fff}
    svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
    img{position:fixed;border-radius:8px;object-fit:cover;box-shadow:0 10px 30px rgb(0 0 0/40%)}
    @keyframes in{from{opacity:0;transform:scale(.94)}}
    @media (prefers-reduced-motion:reduce){*{animation:none!important}}`
  const pill = document.createElement('button')
  pill.type = 'button'
  root.append(style, pill)
  // 有的网站要求可信类型，不能写 innerHTML
  function icon(path: string): SVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    line.setAttribute('d', path)
    svg.append(line)
    return svg
  }
  const clock = (t: number): string =>
    Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0')

  function hide(): void {
    target = null
    label = ''
    pill.classList.remove('on')
  }
  function draw(): void {
    if (!target?.isConnected) return hide()
    const box = target.getBoundingClientRect()
    if (box.bottom < 40 || box.top > innerHeight - 40) return hide()
    pill.style.left = Math.max(8, Math.min(innerWidth - 170, box.left + 10)) + 'px'
    pill.style.top = Math.max(8, box.top + 10) + 'px'
    const kept = keptKey(target)
    const text = kept
      ? undoReady && pill.matches(':hover')
        ? labels.undo
        : labels.added
      : labels.add + (isVideo(target) ? ' · ' + clock(target.currentTime) : '')
    if (text !== label) {
      label = text
      pill.replaceChildren(icon(kept ? 'M5 12.5l4.5 4.5L19 7.5' : 'M12 5v14M5 12h14'), text)
    }
    pill.classList.toggle('done', !!kept)
    pill.classList.remove('bad')
    pill.classList.add('on')
  }
  function aim(x: number, y: number): void {
    if (dragging) return hide()
    const el = find(x, y)
    if (el === target) return
    target = el
    undoReady = false
    label = ''
    draw()
  }
  function fail(): void {
    label = ''
    pill.replaceChildren(labels.failed)
    pill.classList.remove('done')
    pill.classList.add('bad', 'on')
  }

  // 画布就在左边，往那边飞
  function fly(el: Element): void {
    const box = el.getBoundingClientRect()
    const src = isVideo(el) ? el.poster : isImage(el) ? el.currentSrc : background(el)
    if (!src || matchMedia('(prefers-reduced-motion:reduce)').matches) return
    const ghost = document.createElement('img')
    ghost.src = src
    ghost.style.cssText = `left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px`
    root.append(ghost)
    ghost.animate(
      [
        { transform: 'none', opacity: 0.9 },
        { transform: `translate(${-box.left - box.width * 0.75}px,0) scale(.5)`, opacity: 0.2 }
      ],
      { duration: 420, easing: 'cubic-bezier(.4,0,.6,1)', fill: 'forwards' }
    ).onfinish = () => ghost.remove()
  }
  function keep(el: Element | null): void {
    if (!el) return
    const item = read(el)
    if (!item.src) return fail()
    const key = keyOf(item)
    const call = String(++calls)
    target = el
    undoReady = false
    marks.set(key, '')
    sending.set(call, { key, el })
    if (item.kind === 'video') last = { el, key, until: Date.now() + 3000 }
    fly(el)
    label = ''
    draw()
    send({ type: 'add', call, item })
  }

  function dropped(): void {
    if (!dragging) return
    dragging = false
    send({ type: 'drag', item: null })
  }
  let frame = 0
  const later = (): void => {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (!pill.matches(':hover')) aim(pointer.x, pointer.y)
      if (target) draw()
    })
  }
  document.addEventListener(
    'mousemove',
    (e) => {
      pointer = { x: e.clientX, y: e.clientY }
      // 真的在拖时收不到鼠标移动。收到了，说明网站拦下了这次拖动，也不会再有结束事件
      if (e.isTrusted) dropped()
      later()
    },
    { capture: true, passive: true }
  )
  document.addEventListener('scroll', later, { capture: true, passive: true })
  setInterval(() => target && isVideo(target) && draw(), 500)
  pill.addEventListener('mouseenter', () => target && draw())
  pill.addEventListener('mouseleave', () => {
    undoReady = true
    if (target) draw()
  })
  pill.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    // 网页自己伪造的点击不算
    if (!e.isTrusted || !target) return
    const kept = keptKey(target)
    if (!kept) return keep(target)
    const id = marks.get(kept)
    if (!undoReady || !id) return
    marks.delete(kept)
    send({ type: 'remove', id })
    draw()
  })
  document.addEventListener(
    'dragstart',
    (e) => {
      const el = e.isTrusted ? find(e.clientX, e.clientY) : null
      if (!el) return
      hide()
      dragging = true
      send({ type: 'drag', item: read(el) })
    },
    true
  )
  document.addEventListener('dragend', dropped, true)
  scope.__gdboxClipAt = (x, y) => !!find(x, y)
  scope.__gdboxClip = (message) => {
    if (message.type === 'keep') return keep(find(message.x, message.y))
    if (message.type === 'marks') {
      const waiting = Array.from(sending.values(), (s) => [s.key, ''] as const)
      const kept = message.marks.map((m) => [m.key || (inline.get(m.id) ?? ''), m.id] as const)
      marks = new Map([...waiting, ...kept.filter(([key]) => key)])
    } else {
      const sent = sending.get(message.call)
      sending.delete(message.call)
      if (sent?.key.startsWith('data:') && message.id) inline.set(message.id, sent.key)
      if (sent && !message.ok) {
        if (!marks.get(sent.key)) marks.delete(sent.key)
        if (target === sent.el) return fail()
      }
    }
    if (target) draw()
  }
  const mount = (): void => {
    document.documentElement.append(host)
    document.documentElement.addEventListener('mouseleave', hide)
    send({ type: 'ready' })
  }
  if (document.documentElement) mount()
  else document.addEventListener('DOMContentLoaded', mount, { once: true })
}

export function buildClipScript(labels: ClipLabels): string {
  return '(' + clipPage.toString() + ')(' + JSON.stringify(labels) + ')'
}
