/**
 * Sky 的笔：在屏幕上画标记、飞小光标。
 *
 * 每块屏幕一个常驻的透明窗口，点击穿透、不抢焦点、截图里看不到（`setContentProtection`），
 * 所以 Sky 持续看屏幕时不会把自己画的圈当成界面。没有东西可画时窗口藏起来。
 *
 * 主进程管「有什么、在哪、什么时候没」，页面（`src/preload/skyInk.ts`）只管画。
 * 每次把这块屏的整份清单发过去，由页面自己比出增减，漏一次也不会留下擦不掉的残影。
 *
 * 屏幕物理像素到窗口坐标的换算按每块屏各算各的：跨在两块不同缩放的屏上的标记，
 * 两边各画自己那一半，文字只写在占得多的那一边。
 */

import { BrowserWindow, ipcMain, screen, type Display } from 'electron'
import { basename, dirname, join } from 'node:path'

import type { InkItem, InkZone } from '../../preload/skyInk'
import type { SkyInk, SkyRect, SkyTarget } from '../../shared/sky'
import type { SkyPen } from './contracts'

/** 按需加载的模块打包后落在 main/chunks 里，要退一层才是 main */
const MAIN_DIR = basename(__dirname) === 'chunks' ? dirname(__dirname) : __dirname

const INK_LIFE_MS = 10_000
/** 鼠标正停在标记上时先不收 */
const HOVER_EXTEND_MS = 1_000
/** 鼠标从标记移到 × 的路上会短暂离开两者 */
const HOVER_LINGER_MS = 300
const TICK_MS = 50
const FOLLOW_MS = 100
/** 目标查不出来（不是「没了」，是查询出错）这么久，标记的位置已经不可信 */
const FOLLOW_LOST_MS = 3_000
const PAINT_TIMEOUT_MS = 3_000
const FLY_MAX_MS = 600
/** 等页面的淡出放完再藏窗口 */
const HIDE_DELAY_MS = 400
const TEXT_MAX = 80
const CARD_MAX = 1_200

export interface SkyPenDeps {
  /** 目标现在在哪。没了回 undefined */
  track: (target: SkyTarget) => Promise<SkyTarget | undefined>
  /** 只给截图验收用：关掉之后标记会出现在截图里 */
  contentProtection?: boolean
}

interface Entry {
  ink: SkyInk
  expires: number
  follow?: { target: SkyTarget; busy: boolean; seenAt: number }
  /** 这次位置变化是跟着目标走，不是重新画 */
  following: boolean
}

interface Waiter {
  seq: number
  id: string
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface Layer {
  display: Display
  win: BrowserWindow
  ready: Promise<void>
  seq: number
  zones: InkZone[]
  waiters: Waiter[]
  hover?: { id: string; until: number }
  clickable: boolean
  hideTimer?: ReturnType<typeof setTimeout>
}

interface Flight {
  layer: Layer
  seq: number
  done: () => void
}

const contains = (rect: SkyRect, x: number, y: number): boolean =>
  x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height

function overlap(a: SkyRect, b: SkyRect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

/** 屏幕在物理像素里的位置。只有 Windows 的物理像素和 DIP 是两套坐标 */
export function physicalBounds(display: Pick<Display, 'bounds'>): SkyRect {
  return process.platform === 'win32'
    ? screen.dipToScreenRect(null, display.bounds)
    : display.bounds
}

/** 屏幕物理像素 → 这块屏的窗口里的坐标 */
export function toLocal(rect: SkyRect, physical: SkyRect, bounds: SkyRect): SkyRect {
  const sx = bounds.width / physical.width
  const sy = bounds.height / physical.height
  return {
    x: (rect.x - physical.x) * sx,
    y: (rect.y - physical.y) * sy,
    width: rect.width * sx,
    height: rect.height * sy
  }
}

/** 目标从 `from` 到了 `to`，画在它上面的东西跟着挪、跟着变大小，保持原来的留边 */
export function follow(ink: SkyInk, from: SkyRect, to: SkyRect): SkyInk {
  const dx = to.x - from.x
  const dy = to.y - from.y
  return {
    ...ink,
    rect: {
      x: ink.rect.x + dx,
      y: ink.rect.y + dy,
      width: Math.max(1, ink.rect.width + to.width - from.width),
      height: Math.max(1, ink.rect.height + to.height - from.height)
    },
    ...(ink.points ? { points: ink.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) } : {})
  }
}

function finite(rect: SkyRect): boolean {
  return [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
}

function normalize(ink: SkyInk): SkyInk {
  if (ink.kind === 'pen') {
    const points = ink.points ?? []
    if (points.length < 2 || !points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) {
      throw new Error('手绘至少要两个点')
    }
    const xs = points.map((p) => p.x)
    const ys = points.map((p) => p.y)
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    const rect = {
      x,
      y,
      width: Math.max(1, Math.max(...xs) - x),
      height: Math.max(1, Math.max(...ys) - y)
    }
    return { ...ink, rect }
  }
  if (!finite(ink.rect) || ink.rect.width < 0 || ink.rect.height < 0) {
    throw new Error('标记的位置无效')
  }
  return {
    ...ink,
    rect: {
      ...ink.rect,
      width: Math.max(1, ink.rect.width),
      height: Math.max(1, ink.rect.height)
    }
  }
}

export class ScreenPen implements SkyPen {
  private readonly entries = new Map<string, Entry>()
  private readonly layers = new Map<number, Layer>()
  private ticker?: ReturnType<typeof setInterval>
  private lastFollow = 0
  private flight?: Flight
  private flights = 0
  private cursorLayer?: Layer
  private listening = false

  constructor(private readonly deps: SkyPenDeps) {}

  /** 提前把窗口建好，第一次画、第一次飞就不用等页面加载 */
  async prepare(): Promise<void> {
    await Promise.all(screen.getAllDisplays().map((display) => this.layer(display).ready))
  }

  async draw(raw: SkyInk, target?: SkyTarget): Promise<void> {
    const ink = normalize(raw)
    const main = this.home(ink.rect)
    if (!main) throw new Error('目标不在任何一块屏幕上')
    const now = Date.now()
    this.entries.set(ink.id, {
      ink,
      expires: ink.keep ? Infinity : now + INK_LIFE_MS,
      ...(target ? { follow: { target, busy: false, seenAt: now } } : {}),
      following: false
    })
    const layer = this.layer(main)
    this.sync()
    this.run()
    const seq = layer.seq
    const entry = this.entries.get(ink.id)
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          layer.waiters = layer.waiters.filter((item) => item !== waiter)
          reject(new Error('标记没有画出来'))
        }, PAINT_TIMEOUT_MS)
        const waiter: Waiter = { seq, id: ink.id, resolve, reject, timer }
        layer.waiters.push(waiter)
      })
    } catch (error) {
      if (this.entries.get(ink.id) === entry) this.erase(ink.id)
      throw error
    }
  }

  erase(id: string): void {
    if (!this.entries.delete(id)) return
    this.sync()
    this.stopWhenIdle()
  }

  clear(): void {
    if (!this.entries.size) return
    this.entries.clear()
    this.sync()
    this.stopWhenIdle()
  }

  list(): SkyInk[] {
    return [...this.entries.values()].map((entry) => entry.ink)
  }

  fly(rect: SkyRect, label?: string): Promise<void> {
    this.flight?.done()
    const display = finite(rect) ? this.home(rect) : undefined
    if (!display) {
      this.hideCursor()
      return Promise.resolve()
    }
    const layer = this.layer(display)
    const local = toLocal(rect, physicalBounds(display), display.bounds)
    const fresh = this.cursorLayer !== layer
    if (fresh && this.cursorLayer) this.post(this.cursorLayer, 'sky-ink:cursor', null)
    this.cursorLayer = layer
    this.show(layer)
    const seq = ++this.flights
    const mouse = screen.getCursorScreenPoint()
    const { x, y, width, height } = display.bounds
    this.post(layer, 'sky-ink:cursor', {
      seq,
      rect: local,
      ...(label ? { label: label.slice(0, TEXT_MAX) } : {}),
      // 第一次出现、或者从别的屏飞过来：从用户鼠标那边进场，眼睛正看着那儿
      from: {
        x: Math.max(0, Math.min(width, mouse.x - x)),
        y: Math.max(0, Math.min(height, mouse.y - y))
      },
      fresh
    })
    this.sweep()
    return new Promise<void>((resolve) => {
      const flight: Flight = {
        layer,
        seq,
        done: () => {
          clearTimeout(timer)
          if (this.flight === flight) this.flight = undefined
          resolve()
        }
      }
      const timer = setTimeout(flight.done, FLY_MAX_MS)
      this.flight = flight
    })
  }

  hideCursor(): void {
    this.flight?.done()
    if (!this.cursorLayer) return
    this.post(this.cursorLayer, 'sky-ink:cursor', null)
    this.cursorLayer = undefined
    this.sweep()
  }

  dispose(): void {
    this.flight?.done()
    this.cursorLayer = undefined
    this.entries.clear()
    clearInterval(this.ticker)
    this.ticker = undefined
    for (const layer of [...this.layers.values()]) this.drop(layer)
    if (!this.listening) return
    this.listening = false
    ipcMain.off('sky-ink:painted', this.onPainted)
    ipcMain.off('sky-ink:arrived', this.onArrived)
    ipcMain.off('sky-ink:close', this.onClose)
    screen.off('display-added', this.onDisplays)
    screen.off('display-removed', this.onDisplays)
    screen.off('display-metrics-changed', this.onDisplays)
  }

  // ── 窗口 ──

  /** 占得最多的那块屏 */
  private home(rect: SkyRect): Display | undefined {
    let best: Display | undefined
    let most = 0
    for (const display of screen.getAllDisplays()) {
      const area = overlap(rect, physicalBounds(display))
      if (area > most) {
        most = area
        best = display
      }
    }
    return best
  }

  private layer(display: Display): Layer {
    const existing = this.layers.get(display.id)
    if (existing && !existing.win.isDestroyed()) return existing
    this.listen()
    const win = new BrowserWindow({
      ...this.cover(display),
      show: false,
      title: 'Sky',
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      thickFrame: false,
      enableLargerThanScreen: true,
      alwaysOnTop: true,
      webPreferences: {
        preload: join(MAIN_DIR, '../preload/skyInk.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // 窗口藏着的时候也要能收数据、回执
        backgroundThrottling: false
      }
    })
    win.setIgnoreMouseEvents(true)
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setContentProtection(this.deps.contentProtection !== false)
    this.place(win, display)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    const dev = process.env.ELECTRON_RENDERER_URL
    const ready = dev
      ? win.loadURL(new URL('/skyInk.html', dev).href)
      : win.loadFile(join(MAIN_DIR, '../renderer/skyInk.html'))
    const layer: Layer = {
      display,
      win,
      ready,
      seq: 0,
      zones: [],
      waiters: [],
      clickable: false
    }
    this.layers.set(display.id, layer)
    // 加载失败、页面崩了、窗口被系统关掉：丢掉这一层，下次要画时重建
    ready.catch(() => this.drop(layer))
    win.webContents.on('render-process-gone', () => this.drop(layer))
    win.once('closed', () => this.drop(layer))
    return layer
  }

  /** 少盖一像素：正好铺满一块屏的置顶窗口会被 Windows 当成全屏程序，任务栏和通知都会跟着变 */
  private cover(display: Display): SkyRect {
    const { x, y, width, height } = display.bounds
    return { x, y, width, height: height - 1 }
  }

  /** 跨不同缩放的屏时，第一次设完系统会按旧缩放再改一次尺寸，所以核对一遍 */
  private place(win: BrowserWindow, display: Display): void {
    const want = this.cover(display)
    win.setBounds(want)
    const got = win.getBounds()
    if (got.width !== want.width || got.height !== want.height) win.setBounds(want)
  }

  private drop(layer: Layer): void {
    if (this.layers.get(layer.display.id) === layer) this.layers.delete(layer.display.id)
    clearTimeout(layer.hideTimer)
    if (this.flight?.layer === layer) this.flight.done()
    if (this.cursorLayer === layer) this.cursorLayer = undefined
    for (const waiter of layer.waiters.splice(0)) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error('标记窗口已关闭'))
    }
    if (!layer.win.isDestroyed()) layer.win.destroy()
  }

  private show(layer: Layer): void {
    clearTimeout(layer.hideTimer)
    layer.hideTimer = undefined
    if (!layer.win.isDestroyed() && !layer.win.isVisible()) layer.win.showInactive()
  }

  /** 空了的窗口等淡出放完就藏 */
  private sweep(): void {
    for (const layer of this.layers.values()) {
      const busy = this.cursorLayer === layer || this.itemsOn(layer.display).length > 0
      if (busy || layer.hideTimer || layer.win.isDestroyed() || !layer.win.isVisible()) continue
      layer.hideTimer = setTimeout(() => {
        layer.hideTimer = undefined
        if (!layer.win.isDestroyed()) layer.win.hide()
      }, HIDE_DELAY_MS)
    }
  }

  private post(layer: Layer, channel: string, payload: unknown): void {
    void layer.ready.then(
      () => {
        if (!layer.win.isDestroyed()) layer.win.webContents.send(channel, payload)
      },
      () => undefined
    )
  }

  // ── 画 ──

  private itemsOn(display: Display): InkItem[] {
    const physical = physicalBounds(display)
    const items: InkItem[] = []
    for (const { ink, following } of this.entries.values()) {
      if (!overlap(ink.rect, physical)) continue
      const { bounds } = display
      items.push({
        id: ink.id,
        kind: ink.kind,
        rect: toLocal(ink.rect, physical, bounds),
        textHere: this.home(ink.rect)?.id === display.id,
        following,
        ...(ink.text ? { text: ink.text.slice(0, ink.kind === 'card' ? CARD_MAX : TEXT_MAX) } : {}),
        ...(ink.step !== undefined ? { step: ink.step } : {}),
        ...(ink.points
          ? {
              points: ink.points.map((p) => {
                const at = toLocal({ ...p, width: 0, height: 0 }, physical, bounds)
                return { x: at.x, y: at.y }
              })
            }
          : {})
      })
    }
    return items
  }

  private sync(): void {
    for (const display of screen.getAllDisplays()) {
      const items = this.itemsOn(display)
      if (!items.length && !this.layers.has(display.id)) continue
      const layer = this.layer(display)
      if (items.length) this.show(layer)
      const { bounds, workArea } = display
      this.post(layer, 'sky-ink:scene', {
        seq: ++layer.seq,
        area: {
          x: workArea.x - bounds.x,
          y: workArea.y - bounds.y,
          width: workArea.width,
          height: workArea.height
        },
        items
      })
    }
    this.sweep()
  }

  // ── 每 50 毫秒看一眼：过期、跟随、鼠标 ──

  private run(): void {
    this.ticker ??= setInterval(() => this.tick(), TICK_MS)
  }

  private stopWhenIdle(): void {
    if (this.entries.size) return
    clearInterval(this.ticker)
    this.ticker = undefined
    for (const layer of this.layers.values()) this.release(layer)
  }

  private tick(): void {
    const now = Date.now()
    this.point(now)
    const hovered = new Set([...this.layers.values()].map((layer) => layer.hover?.id))
    let expired = false
    for (const [id, entry] of [...this.entries]) {
      if (now < entry.expires) continue
      if (hovered.has(id)) entry.expires = now + HOVER_EXTEND_MS
      else {
        this.entries.delete(id)
        expired = true
      }
    }
    if (expired) this.sync()
    if (now - this.lastFollow >= FOLLOW_MS) {
      this.lastFollow = now
      for (const [id, entry] of this.entries) void this.chase(id, entry)
    }
    this.stopWhenIdle()
  }

  private async chase(id: string, entry: Entry): Promise<void> {
    const link = entry.follow
    if (!link || link.busy) return
    link.busy = true
    let next: SkyTarget | undefined
    let failed = false
    try {
      next = await this.deps.track(link.target)
    } catch {
      failed = true
    }
    link.busy = false
    // 等结果的工夫里被擦了、或者同一个编号重画了
    if (this.entries.get(id) !== entry) return
    if (failed) {
      if (Date.now() - link.seenAt > FOLLOW_LOST_MS) this.erase(id)
      return
    }
    if (!next || !finite(next.rect) || next.rect.width <= 0 || next.rect.height <= 0) {
      this.erase(id)
      return
    }
    const from = link.target.rect
    const to = next.rect
    link.target = next
    link.seenAt = Date.now()
    if (
      from.x === to.x &&
      from.y === to.y &&
      from.width === to.width &&
      from.height === to.height
    ) {
      return
    }
    entry.ink = follow(entry.ink, from, to)
    entry.following = true
    this.sync()
  }

  /**
   * 鼠标在标记上就让页面露出 ×；只有真落在 × 上才把窗口改成能接点击。
   * 不装系统钩子：轮询鼠标位置就够，也不会被杀毒软件拦。
   */
  private point(now: number): void {
    const mouse = screen.getCursorScreenPoint()
    for (const layer of this.layers.values()) {
      if (layer.win.isDestroyed()) continue
      const { bounds } = layer.display
      const x = mouse.x - bounds.x
      const y = mouse.y - bounds.y
      const inside = contains(bounds, mouse.x, mouse.y)
      const current = layer.zones.find((zone) => zone.id === layer.hover?.id)
      const onClose = inside && !!current && contains(current.close, x, y)
      // 后画的在上面
      const under = onClose
        ? current
        : inside
          ? layer.zones.findLast((zone) => contains(zone.zone, x, y))
          : undefined
      const before = layer.hover?.id
      if (under) layer.hover = { id: under.id, until: now + HOVER_LINGER_MS }
      else if (layer.hover && (now > layer.hover.until || !current)) layer.hover = undefined
      if (before !== layer.hover?.id) {
        this.post(layer, 'sky-ink:hover', layer.hover?.id ?? null)
      }
      if (layer.clickable !== onClose) {
        layer.clickable = onClose
        layer.win.setIgnoreMouseEvents(!onClose)
      }
    }
  }

  private release(layer: Layer): void {
    layer.hover = undefined
    layer.zones = []
    if (!layer.clickable || layer.win.isDestroyed()) return
    layer.clickable = false
    layer.win.setIgnoreMouseEvents(true)
  }

  // ── 页面回来的消息。只认自己那几个窗口 ──

  private listen(): void {
    if (this.listening) return
    this.listening = true
    ipcMain.on('sky-ink:painted', this.onPainted)
    ipcMain.on('sky-ink:arrived', this.onArrived)
    ipcMain.on('sky-ink:close', this.onClose)
    screen.on('display-added', this.onDisplays)
    screen.on('display-removed', this.onDisplays)
    screen.on('display-metrics-changed', this.onDisplays)
  }

  private from(event: Electron.IpcMainEvent): Layer | undefined {
    return [...this.layers.values()].find((layer) => layer.win.webContents === event.sender)
  }

  private onPainted = (event: Electron.IpcMainEvent, seq: number, zones: InkZone[]): void => {
    const layer = this.from(event)
    if (!layer || !Array.isArray(zones)) return
    layer.zones = zones
    const drawn = new Set(zones.map((zone) => zone.id))
    for (const waiter of [...layer.waiters]) {
      if (waiter.seq > seq) continue
      layer.waiters.splice(layer.waiters.indexOf(waiter), 1)
      clearTimeout(waiter.timer)
      // 画到一半被擦了不算失败
      if (drawn.has(waiter.id) || !this.entries.has(waiter.id)) waiter.resolve()
      else waiter.reject(new Error('标记没有画出来'))
    }
  }

  private onArrived = (event: Electron.IpcMainEvent, seq: number): void => {
    const layer = this.from(event)
    if (layer && this.flight?.layer === layer && this.flight.seq === seq) this.flight.done()
  }

  private onClose = (event: Electron.IpcMainEvent, id: string): void => {
    const layer = this.from(event)
    if (layer?.clickable && layer.hover?.id === id) this.erase(id)
  }

  private onDisplays = (): void => {
    const displays = new Map(screen.getAllDisplays().map((display) => [display.id, display]))
    for (const layer of [...this.layers.values()]) {
      const display = displays.get(layer.display.id)
      if (!display) this.drop(layer)
      else {
        layer.display = display
        this.place(layer.win, display)
      }
    }
    this.sync()
  }
}
