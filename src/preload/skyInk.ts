/**
 * Sky 标记窗口的页面逻辑：按主进程发来的清单画，画完回报每样东西占了哪儿。
 *
 * 页面没有脚本、不暴露任何接口，全部由预加载画。文字一律走 `textContent`：
 * 标签里可能是从别的程序界面上读来的字。
 *
 * 坐标都是这个窗口里的 DIP。
 */

import { ipcRenderer } from 'electron'

import type { SkyInkKind, SkyRect } from '../shared/sky'

export interface InkItem {
  id: string
  kind: SkyInkKind
  rect: SkyRect
  /** 跨屏时文字只写在占得多的那块屏上 */
  textHere: boolean
  /** 跟着目标走：过渡要快，别拖尾巴 */
  following: boolean
  text?: string
  step?: number
  points?: { x: number; y: number }[]
}

export interface InkScene {
  seq: number
  /** 能写字的地方，不含任务栏 */
  area: SkyRect
  items: InkItem[]
}

/** 画完之后每样东西占的位置。主进程拿它判断鼠标在不在上面 */
export interface InkZone {
  id: string
  zone: SkyRect
  close: SkyRect
}

interface CursorMove {
  seq: number
  rect: SkyRect
  label?: string
  from: { x: number; y: number }
  fresh: boolean
}

type Size = { width: number; height: number }

const GAP = 10
const EDGE = 8
const CLOSE = 22
const FADE_MS = 220
const SVG = 'http://www.w3.org/2000/svg'

function overlap(a: SkyRect, b: SkyRect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(Math.max(low, high), value))

/**
 * 字放哪儿：先下后上，再右再左，不出屏、不盖住目标，也尽量不压着别的字。
 * 目标大到四边都放不下时（整个窗口），挑盖得最少的。
 */
export function placeText(target: SkyRect, size: Size, area: SkyRect, taken: SkyRect[]): SkyRect {
  const right = target.x + target.width
  const bottom = target.y + target.height
  const midX = target.x + target.width / 2 - size.width / 2
  const midY = target.y + target.height / 2 - size.height / 2
  const spots: [number, number][] = [
    [midX, bottom + GAP],
    [midX, target.y - GAP - size.height],
    [right + GAP, midY],
    [target.x - GAP - size.width, midY],
    [right + GAP, bottom + GAP],
    [target.x - GAP - size.width, bottom + GAP],
    [right + GAP, target.y - GAP - size.height],
    [target.x - GAP - size.width, target.y - GAP - size.height],
    [midX, bottom + GAP * 2 + size.height],
    [midX, target.y - GAP * 2 - size.height * 2]
  ]
  let best: SkyRect | undefined
  let least = Infinity
  for (const [x, y] of spots) {
    const spot = {
      x: clamp(x, area.x + EDGE, area.x + area.width - size.width - EDGE),
      y: clamp(y, area.y + EDGE, area.y + area.height - size.height - EDGE),
      ...size
    }
    // 盖住目标比压着别的字严重得多
    const cost = overlap(spot, target) * 100 + taken.reduce((sum, r) => sum + overlap(spot, r), 0)
    if (cost < least) {
      least = cost
      best = spot
    }
  }
  return best!
}

/** 圈要整个包住目标：宽条形用圆角框贴着走，不然椭圆会盖到上下两行 */
export function ringBox(rect: SkyRect): SkyRect & { radius: string } {
  const { width, height } = rect
  const wide = width > height * 2
  let w = wide ? width + 24 : width * Math.SQRT2 + 12
  let h = wide ? height + 12 : height * Math.SQRT2 + 12
  // 图标、复选框这种小目标画正圆
  if (!wide && Math.max(w, h) < 72) w = h = Math.max(w, h, 36)
  return {
    x: rect.x + (width - w) / 2,
    y: rect.y + (height - h) / 2,
    width: w,
    height: h,
    radius: wide ? '24px' : '50%'
  }
}

/** 靠着屏幕边的目标，框收进来一点，不然少一条边 */
function keepIn(rect: SkyRect, view: Size, margin: number): SkyRect {
  const x = Math.max(margin, rect.x)
  const y = Math.max(margin, rect.y)
  return {
    x,
    y,
    width: Math.max(4, Math.min(view.width - margin, rect.x + rect.width) - x),
    height: Math.max(4, Math.min(view.height - margin, rect.y + rect.height) - y)
  }
}

/** 箭头：从离屏幕中心近的一侧弯过来，尖停在目标边上，不戳进去 */
export function arrowPath(rect: SkyRect, view: Size): { d: string; tail: SkyRect } {
  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  const sx = cx > view.width / 2 ? -1 : 1
  const sy = cy > view.height / 2 ? -1 : 1
  // 宽条形从上下进，瘦高的从左右进
  const flat = rect.width >= rect.height
  const tip = flat
    ? { x: cx + sx * Math.min(rect.width / 4, 24), y: cy + sy * (rect.height / 2 + 5) }
    : { x: cx + sx * (rect.width / 2 + 5), y: cy + sy * Math.min(rect.height / 4, 24) }
  const tail = flat
    ? { x: tip.x + sx * 72, y: tip.y + sy * 64 }
    : { x: tip.x + sx * 64, y: tip.y + sy * 72 }
  const bend = flat ? { x: tip.x + sx * 6, y: tail.y - sy * 4 } : { x: tail.x - sx * 4, y: tip.y }
  const angle = Math.atan2(tip.y - bend.y, tip.x - bend.x)
  const barb = (turn: number): string => {
    const a = angle + Math.PI + turn
    return `${tip.x + Math.cos(a) * 16} ${tip.y + Math.sin(a) * 16}`
  }
  return {
    d:
      `M${tail.x} ${tail.y}Q${bend.x} ${bend.y} ${tip.x} ${tip.y}` +
      `M${barb(0.5)}L${tip.x} ${tip.y}L${barb(-0.5)}`,
    tail: { x: tail.x - 6, y: tail.y - 6, width: 12, height: 12 }
  }
}

/** 手绘的点连成顺滑的线 */
export function penPath(points: { x: number; y: number }[]): string {
  let d = `M${points[0].x} ${points[0].y}`
  for (let i = 1; i < points.length - 1; i++) {
    const next = points[i + 1]
    d += `Q${points[i].x} ${points[i].y} ${(points[i].x + next.x) / 2} ${(points[i].y + next.y) / 2}`
  }
  const last = points[points.length - 1]
  return d + `L${last.x} ${last.y}`
}

/** 一样东西在页面上的几个部件 */
class Mark {
  readonly root = document.createElement('section')
  private readonly shape = document.createElement('div')
  private readonly svg = document.createElementNS(SVG, 'svg')
  private readonly halo = document.createElementNS(SVG, 'path')
  private readonly line = document.createElementNS(SVG, 'path')
  private readonly tag = document.createElement('div')
  private readonly badge = document.createElement('b')
  private readonly words = document.createElement('span')
  private readonly close = document.createElement('button')

  constructor(id: string) {
    this.shape.className = 'shape'
    this.halo.setAttribute('class', 'halo')
    this.line.setAttribute('class', 'line')
    this.svg.append(this.halo, this.line)
    this.tag.className = 'tag'
    this.tag.append(this.badge, this.words)
    this.close.className = 'close'
    this.close.textContent = '×'
    this.close.addEventListener('click', () => ipcRenderer.send('sky-ink:close', id))
    this.root.append(this.shape, this.svg, this.tag, this.close)
  }

  draw(item: InkItem, area: SkyRect, view: Size, words: SkyRect[], others: SkyRect[]): InkZone {
    const { rect, kind } = item
    this.root.dataset.kind = kind
    this.root.classList.toggle('following', item.following)
    // 部件都相对目标左上角摆：目标平移时只动这一个变换
    this.root.style.transform = `translate(${rect.x}px, ${rect.y}px)`

    let frame = rect
    const outlined = kind === 'circle' || kind === 'box' || kind === 'highlight' || kind === 'step'
    this.shape.hidden = !outlined
    if (outlined) {
      const ring = kind === 'circle' ? ringBox(rect) : undefined
      const pad = kind === 'highlight' ? 2 : 5
      frame = keepIn(
        ring ?? {
          x: rect.x - pad,
          y: rect.y - pad,
          width: rect.width + pad * 2,
          height: rect.height + pad * 2
        },
        view,
        3
      )
      this.put(this.shape, frame, rect)
      this.shape.style.width = `${frame.width}px`
      this.shape.style.height = `${frame.height}px`
      this.shape.style.borderRadius = ring?.radius ?? ''
    }

    let d = ''
    if (kind === 'arrow') {
      const arrow = arrowPath(rect, view)
      d = arrow.d
      frame = arrow.tail
    } else if (kind === 'pen' && item.points) {
      d = penPath(item.points)
    }
    this.svg.toggleAttribute('hidden', !d)
    // 路径用屏幕坐标算，挪回目标左上角
    this.svg.setAttribute('style', `transform: translate(${-rect.x}px, ${-rect.y}px)`)
    this.halo.setAttribute('d', d)
    this.line.setAttribute('d', d)

    const numbered = kind === 'step'
    const text = item.textHere ? (item.text ?? '') : ''
    this.badge.hidden = !numbered || !item.textHere
    this.badge.textContent = numbered ? String(item.step ?? 1) : ''
    this.words.textContent = text
    this.words.hidden = !text
    this.tag.hidden = this.badge.hidden && !text
    let zone = frame
    if (!this.tag.hidden) {
      const limit = kind === 'card' ? 360 : 280
      this.tag.style.maxWidth = `${Math.min(limit, area.width - EDGE * 2)}px`
      this.words.style.webkitLineClamp = ''
      const line = parseFloat(getComputedStyle(this.words).lineHeight) || 20
      const lines = kind === 'card' ? Math.floor((area.height * 0.45) / line) : 2
      this.words.style.webkitLineClamp = String(Math.max(1, lines))
      const size = {
        width: Math.ceil(this.tag.offsetWidth),
        height: Math.ceil(this.tag.offsetHeight)
      }
      // 箭头的字接在尾巴上，但不能盖住它指的东西
      const taken = [...words, ...others, ...(kind === 'arrow' ? [rect] : [])]
      const spot = placeText(frame, size, area, taken)
      this.put(this.tag, spot, rect)
      words.push(spot)
      if (!outlined || numbered) zone = spot
    }
    const corner = {
      x: clamp(zone.x + zone.width - CLOSE / 3, EDGE, view.width - CLOSE - EDGE),
      y: clamp(zone.y - (CLOSE * 2) / 3, EDGE, view.height - CLOSE - EDGE),
      width: CLOSE,
      height: CLOSE
    }
    this.put(this.close, corner, rect)
    return { id: item.id, zone, close: corner }
  }

  leave(): void {
    this.root.classList.add('leaving')
    setTimeout(() => this.root.remove(), FADE_MS)
  }

  private put(node: HTMLElement, at: SkyRect, origin: SkyRect): void {
    node.style.left = `${at.x - origin.x}px`
    node.style.top = `${at.y - origin.y}px`
  }
}

function start(): void {
  const board = document.querySelector('main')!
  const cursor = document.getElementById('cursor')!
  const label = document.getElementById('cursor-label')!
  const marks = new Map<string, Mark>()
  let area: SkyRect = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }
  let at = { x: 0, y: 0 }
  let flight: Animation | undefined

  ipcRenderer.on('sky-ink:scene', (_event, scene: InkScene) => {
    area = scene.area
    const view = { width: window.innerWidth, height: window.innerHeight }
    const wanted = new Set(scene.items.map((item) => item.id))
    for (const [id, mark] of marks) {
      if (wanted.has(id)) continue
      marks.delete(id)
      mark.leave()
    }
    // 字也别压着别的标记指的东西
    const words: SkyRect[] = []
    const zones = scene.items.map((item) => {
      let mark = marks.get(item.id)
      if (!mark) {
        mark = new Mark(item.id)
        marks.set(item.id, mark)
        board.append(mark.root)
      }
      const others = scene.items.filter((other) => other !== item).map((other) => other.rect)
      return mark.draw(item, area, view, words, others)
    })
    ipcRenderer.send('sky-ink:painted', scene.seq, zones)
  })

  ipcRenderer.on('sky-ink:hover', (_event, id: string | null) => {
    for (const [key, mark] of marks) mark.root.classList.toggle('hover', key === id)
  })

  ipcRenderer.on('sky-ink:cursor', (_event, move: CursorMove | null) => {
    if (!move) {
      flight?.cancel()
      flight = undefined
      cursor.classList.remove('shown')
      label.classList.remove('shown')
      return
    }
    if (move.fresh) at = move.from
    else if (flight) {
      // 上一段还没飞完就改道：从眼下的位置接着飞
      const now = new DOMMatrixReadOnly(getComputedStyle(cursor).transform)
      at = { x: now.e, y: now.f }
    }
    const { rect } = move
    const to = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const distance = Math.hypot(to.x - at.x, to.y - at.y)
    const spot = (x: number, y: number): string => `translate(${x}px, ${y}px)`
    flight?.cancel()
    cursor.classList.add('shown')
    label.classList.remove('shown')
    cursor.style.transform = spot(to.x, to.y)
    // 中点往上抬一点，走弧线
    const mid = { x: (at.x + to.x) / 2, y: (at.y + to.y) / 2 - Math.min(60, distance / 6) }
    const animation = cursor.animate(
      [
        { transform: spot(at.x, at.y) },
        { transform: spot(mid.x, mid.y) },
        { transform: spot(to.x, to.y) }
      ],
      {
        duration: still ? 0 : Math.min(360, 140 + distance / 5),
        easing: 'cubic-bezier(0.3, 0, 0.2, 1)'
      }
    )
    flight = animation
    at = to
    animation.onfinish = () => {
      if (flight === animation) flight = undefined
      if (move.label) {
        label.textContent = move.label
        const size = { width: label.offsetWidth, height: label.offsetHeight }
        // 光标自己的身子也别压住
        const body = { x: to.x, y: to.y, width: 24, height: 28 }
        const place = placeText(rect, size, area, [body])
        label.style.transform = spot(place.x, place.y)
        label.classList.add('shown')
      }
      ipcRenderer.send('sky-ink:arrived', move.seq)
    }
  })
}

if (typeof window !== 'undefined') window.addEventListener('DOMContentLoaded', start)
