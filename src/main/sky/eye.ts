import { randomUUID } from 'node:crypto'
import type { SkyFrame, SkyRect, SkyWindow } from '../../shared/sky'
import type { SkyEye } from './contracts'

/**
 * Sky 的眼睛：开着就一直看一块屏，只有画面变了才留一帧。
 *
 * 采集在一个不显示的窗口里做（和 `windowRecorder.ts` 同一套 Chromium 采集）。页面每秒
 * 看约 5 次缩小后的画面，和上次留下的那张比；没变就不编码、不传。**画面只在内存里**：
 * 页面用内存协议提供，连空白 HTML 都不落盘；主进程只留最近约 10 秒，另有总字节上限。
 *
 * 画面里带着鼠标指针，Chromium 去不掉（`cursor: 'never'` 不起作用，实测过）。所以把
 * 指针位置告诉页面，比较时挡掉它经过的地方，不然用户一动鼠标就算「画面变了」。
 */

const RING_MS = 10_000
const RING_BYTES = 32 * 1024 * 1024
/** 多久看一次该看哪块屏 */
const FOLLOW_MS = 500
const RETRY_MS = [500, 1_000, 2_000, 5_000]

const QUIET_MS = 400
const TIMEOUT_MS = 4_000
/** 多久看一次指针在哪 */
const CURSOR_MS = 50

/** 一次变化。有 jpeg 才成一帧 */
export interface EyeChange {
  /** 页面拿到这张画面的时刻。编码和传输要时间，不能按主进程收到时算 */
  at?: number
  /** 占屏幕多大（0~1） */
  ratio: number
  /** 在哪一块（0~1）。有新动静时只框新动静，不含一直在动的地方 */
  area: SkyRect
  /** 只有一直在动的地方在动：转圈、视频、动图 */
  busy?: boolean
  /** 细条停住满一秒了，不是输入光标在闪 */
  lasting?: boolean
  jpeg?: Uint8Array
  width?: number
  height?: number
}

export interface EyeCapture {
  stop(): void
}

export interface EyeDeps {
  /** 现在该看哪块屏 */
  display: () => number | undefined | Promise<number | undefined>
  windowOnly?: boolean
  /** 开始采一块屏。`onLost`：采集断了，由这边决定重开 */
  capture: (
    displayId: number,
    on: { change: (change: EyeChange) => void; lost: (reason: string) => void }
  ) => Promise<{ capture: EyeCapture; bounds: SkyRect }>
  now?: () => number
}

type Seen = { at: number; displayId: number; change: EyeChange; bounds?: SkyRect }

/** 菜单、下拉框会伸到窗口外面 */
const SPILL_PX = 200

function touches({ change: { area }, bounds }: Seen, within: SkyRect | undefined): boolean {
  if (!within || !bounds) return true
  const x = bounds.x + area.x * bounds.width
  const y = bounds.y + area.y * bounds.height
  return (
    x < within.x + within.width + SPILL_PX &&
    y < within.y + within.height + SPILL_PX &&
    x + area.width * bounds.width > within.x - SPILL_PX &&
    y + area.height * bounds.height > within.y - SPILL_PX
  )
}

/** 细细一条、比一行字高不了多少：输入光标在闪 */
export function isCaret(area: SkyRect): boolean {
  return area.width <= 0.005 && area.height <= 0.05
}

/** 从 `since` 起真正算数的变化：不算输入光标闪烁和一直在动的地方 */
export function realChanges(seen: Seen[], since: number): Seen[] {
  return seen.filter(
    ({ at, change }) =>
      at >= since && !change.busy && (change.lasting === true || !isCaret(change.area))
  )
}

const sameRect = (a: SkyRect, b: SkyRect | undefined): boolean =>
  !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

const permissions = new WeakMap<SkyFrame, AbortSignal>()

export function framePermission(frame: SkyFrame): AbortSignal | undefined {
  return permissions.get(frame)
}

export function createSkyEye(deps: EyeDeps): SkyEye {
  let permission = new AbortController()
  const now = deps.now ?? Date.now
  const frames: SkyFrame[] = []
  let seen: Seen[] = []
  let bytes = 0
  let nextId = 1
  let running = false
  /** 每次开始、停止、换屏加一，旧的那路回来的东西一律不认 */
  let generation = 0
  let current: { capture: EyeCapture; displayId: number; bounds: SkyRect } | undefined
  let failures = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let follow: ReturnType<typeof setInterval> | undefined
  let opening: Promise<void> | undefined
  const watchers = new Set<() => void>()

  const trim = (): void => {
    const oldest = now() - RING_MS
    // 最新一帧永远留着：屏幕十秒没变，它就是现在的样子
    while (frames.length > 1 && (frames[0].at < oldest || bytes > RING_BYTES)) {
      bytes -= frames.shift()!.jpeg.byteLength
    }
    seen = seen.filter((item) => item.at >= oldest)
  }

  const onChange = (displayId: number, bounds: SkyRect, change: EyeChange): void => {
    const at = change.at ?? now()
    const { jpeg, ...rest } = change
    seen.push({ at, displayId, change: rest, bounds })
    if (jpeg && change.width && change.height) {
      bytes += jpeg.byteLength
      frames.push({
        id: nextId++,
        at,
        displayId,
        width: change.width,
        height: change.height,
        bounds,
        jpeg,
        changed: change.ratio
      })
    }
    if (jpeg && frames.length) permissions.set(frames[frames.length - 1], permission.signal)
    failures = 0
    trim()
    for (const wake of [...watchers]) wake()
  }

  const close = (): void => {
    generation++
    clearTimeout(retry)
    retry = undefined
    if (deps.windowOnly || !running) {
      permission.abort()
      permission = new AbortController()
      frames.length = 0
      seen = []
      bytes = 0
    }
    current?.capture.stop()
    current = undefined
  }

  async function open(displayId: number): Promise<void> {
    close()
    const mine = generation
    const lost = (reason: string): void => {
      if (!running || mine !== generation) return
      console.warn('[Sky][eye] 采集断了，重开:', reason)
      close()
      const again = generation
      retry = setTimeout(
        () => {
          if (running && again === generation) {
            retry = undefined
            void followDisplay().catch(() => undefined)
          }
        },
        RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]
      )
    }
    try {
      let bounds: SkyRect | undefined = undefined
      const early: EyeChange[] = []
      const opened = await deps.capture(displayId, {
        change: (change) => {
          if (mine !== generation) return
          if (bounds) onChange(displayId, bounds, change)
          else early.push(change)
        },
        lost
      })
      if (!running || mine !== generation) {
        opened.capture.stop()
        return
      }
      bounds = opened.bounds
      current = { capture: opened.capture, displayId, bounds }
      for (const change of early) onChange(displayId, bounds, change)
    } catch (error) {
      lost(error instanceof Error ? error.message : String(error))
    }
  }

  /** 换屏、断线重开都走同一个队，不会同时开两路 */
  const followDisplay = async (): Promise<void> => {
    if (!running || opening || retry) return
    const mine = generation
    opening = (async () => {
      const displayId = await deps.display()
      if (!running || mine !== generation) return
      if (displayId === undefined) {
        if (current) close()
        return
      }
      if (current?.displayId !== displayId) await open(displayId)
    })().finally(() => {
      opening = undefined
    })
    await opening
  }

  return {
    get viewSignal() {
      return running ? permission.signal : undefined
    },
    get running() {
      return running
    },
    async start() {
      if (running) return
      running = true
      failures = 0
      follow = setInterval(() => void followDisplay().catch(() => undefined), FOLLOW_MS)
      await followDisplay()
    },
    stop() {
      if (!running) return
      running = false
      clearInterval(follow)
      close()
      for (const wake of [...watchers]) wake()
    },
    latest(displayId) {
      return displayId === undefined
        ? frames.at(-1)
        : frames.filter((frame) => frame.displayId === displayId).at(-1)
    },
    recent(sinceMs) {
      trim()
      const from = now() - sinceMs
      return frames.filter((frame) => frame.at >= from)
    },
    async settle({ since, within, quietMs = QUIET_MS, timeoutMs = TIMEOUT_MS, signal }) {
      const deadline = now() + timeoutMs
      for (;;) {
        signal?.throwIfAborted()
        // 只拍编辑器窗口时，它弹出来的对话框是另一个窗口，不在画面里
        const elsewhere = deps.windowOnly && within && !sameRect(within, current?.bounds)
        if (!running || elsewhere) return { changed: false, blind: true, frame: frames.at(-1) }
        const real = realChanges(seen, since).filter((item) => touches(item, within))
        const last = real.at(-1)?.at
        const at = now()
        const quietAt = last === undefined ? Infinity : last + quietMs
        if (at >= deadline || at >= quietAt) {
          return { changed: last !== undefined, frame: frames.at(-1) }
        }
        await new Promise<void>((resolve) => {
          const done = (): void => {
            clearTimeout(timer)
            watchers.delete(done)
            signal?.removeEventListener('abort', done)
            resolve()
          }
          const timer = setTimeout(done, Math.max(1, Math.min(quietAt, deadline) - at))
          watchers.add(done)
          signal?.addEventListener('abort', done, { once: true })
        })
      }
    }
  }
}

/**
 * 页面里跑的采集。`window.__skyNext()` 回一批变化，没有就一直等着；
 * 轨道断了回 `{ lost }`。主进程取得慢时只保留最新一张图，旧的只留「变了哪儿」。
 */
export function eyePageScript(options: {
  fps: number
  longEdge: number
  /** 指针周围挡多大：半边长占屏幕宽的比例 */
  cursor: number
  windowOnly?: boolean
}): string {
  return `(async () => {
  const LONG = ${options.longEdge}, EVERY = ${Math.round(1000 / options.fps)}, COLS = 480
  const stream = await navigator.mediaDevices.getDisplayMedia({
    audio: false,
    video: { frameRate: { max: ${options.fps} } }
  })
  const track = stream.getVideoTracks()[0]
  if (${!!options.windowOnly} && track.getSettings().displaySurface !== 'window') {
    track.stop()
    throw new Error('Expected window capture')
  }
  const queue = []
  let wake, lost = '', base, basePts = [], prev, held, heldTicks = 0, sentAt = 0
  const push = (item) => {
    if (item.jpeg) for (const old of queue) delete old.jpeg
    queue.push(item)
    if (queue.length > 60) queue.shift()
    if (wake) { wake(); wake = undefined }
  }
  window.__skyNext = async () => {
    if (!queue.length && !lost) await new Promise((r) => { wake = r })
    return queue.length ? { items: queue.splice(0) } : { lost }
  }
  // 指针走过的地方，坐标是占屏幕的比例。画面比指针晚到一点，所以留最近 600 毫秒
  let trail = []
  window.__skyCursor = (x, y) => { trail.push({ t: performance.now(), x, y }) }
  const points = () => {
    const from = performance.now() - 600
    while (trail.length > 1 && trail[1].t < from) trail.shift()
    return trail.slice()
  }
  const still = (pts) => pts.every((p) => p.x === pts[0].x && p.y === pts[0].y)
  const maskOf = (pts, w, h) => {
    if (!pts.length || still(pts)) return undefined
    const mask = new Uint8Array(w * h), rx = ${options.cursor} * w, ry = rx
    const stamp = (cx, cy) => {
      const x1 = Math.min(w - 1, Math.ceil(cx + rx)), y1 = Math.min(h - 1, Math.ceil(cy + ry))
      for (let y = Math.max(0, Math.floor(cy - ry)); y <= y1; y++) for (let x = Math.max(0, Math.floor(cx - rx)); x <= x1; x++) mask[y * w + x] = 1
    }
    pts.forEach((p, i) => {
      const q = pts[i - 1] || p, steps = Math.ceil(Math.max(Math.abs(p.x - q.x) * w, Math.abs(p.y - q.y) * h) / Math.max(1, rx)) || 1
      for (let k = 1; k <= steps; k++) stamp((q.x + (p.x - q.x) * k / steps) * w, (q.y + (p.y - q.y) * k / steps) * h)
      if (!i) stamp(p.x * w, p.y * h)
    })
    return mask
  }
  const end = (why) => { lost = lost || why; if (wake) { wake(); wake = undefined } }
  track.onended = () => end('track ended')

  const small = new OffscreenCanvas(1, 1), large = new OffscreenCanvas(1, 1)
  const sc = small.getContext('2d', { willReadFrequently: true, alpha: false })
  const lc = large.getContext('2d', { alpha: false })
  const grey = (frame, w, h) => {
    if (small.width !== w || small.height !== h) { small.width = w; small.height = h; base = prev = undefined; tiles.clear(); sc.imageSmoothingQuality = 'high' }
    sc.drawImage(frame, 0, 0, w, h)
    const px = sc.getImageData(0, 0, w, h).data, out = new Uint8Array(w * h)
    for (let i = 0, p = 0; i < out.length; i++, p += 4) out[i] = (px[p] * 77 + px[p + 1] * 150 + px[p + 2] * 29) >> 8
    return out
  }
  // 每小格最近几次变化的时刻。三秒内变过三次、刚刚还在变，就是一直在动的地方
  const TILE = 8, tiles = new Map()
  const tileOf = (x, y) => (y >> 3) * 1000 + (x >> 3)
  const noteTiles = (a, b, w, h, mask) => {
    const t = performance.now(), wide = new Set(), thin = []
    const note = (key) => {
      const times = tiles.get(key) || []
      times.push(t); if (times.length > 3) times.shift()
      tiles.set(key, times)
    }
    for (let ty = 0; ty < h; ty += TILE) for (let tx = 0; tx < w; tx += TILE) {
      let l = 1e9, r = -1
      for (let y = ty; y < Math.min(h, ty + TILE); y++) for (let x = tx, i = y * w + tx; x < Math.min(w, tx + TILE); x++, i++) {
        const v = a[i] - b[i]
        if ((v > 10 || v < -10) && !(mask && mask[i])) { if (x < l) l = x; if (x > r) r = x }
      }
      if (r < 0) continue
      if (r - l < 2) thin.push(tileOf(tx, ty)); else wide.add(tileOf(tx, ty))
    }
    for (const key of wide) note(key)
    // 单独一条细的是输入光标，不算「一直在动」，不然在它旁边打字就看不见了；
    // 挨着大片变化的是那片的边
    for (const key of thin) if ([-1001, -1000, -999, -1, 1, 999, 1000, 1001].some((d) => wide.has(key + d))) note(key)
    for (const [key, times] of tiles) if (times[times.length - 1] < t - 1000) tiles.delete(key)
    const busy = new Set()
    for (const [key, times] of tiles) if (times.length === 3 && times[0] > t - 3000) busy.add(key)
    return busy
  }
  const box = () => ({ n: 0, l: 1e9, t: 1e9, r: -1, d: -1 })
  const grow = (b, x, y) => { b.n++; if (x < b.l) b.l = x; if (x > b.r) b.r = x; if (y < b.t) b.t = y; if (y > b.d) b.d = y }
  const diff = (a, b, w, h, mask, busy) => {
    const all = box(), fresh = box()
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
      const v = a[i] - b[i]
      if ((v <= 10 && v >= -10) || (mask && mask[i])) continue
      grow(all, x, y)
      if (!busy || !busy.has(tileOf(x, y))) grow(fresh, x, y)
    }
    if (!all.n) return undefined
    const o = fresh.n ? fresh : all
    return { ratio: all.n / a.length, busy: !fresh.n, area: { x: o.l / w, y: o.t / h, width: (o.r - o.l + 1) / w, height: (o.d - o.t + 1) / h } }
  }
  const encode = async (frame) => {
    const W = frame.displayWidth, H = frame.displayHeight, k = Math.min(1, LONG / Math.max(W, H))
    const w = Math.round(W * k), h = Math.round(H * k)
    if (large.width !== w || large.height !== h) { large.width = w; large.height = h }
    lc.drawImage(frame, 0, 0, w, h)
    const blob = await large.convertToBlob({ type: 'image/jpeg', quality: 0.8 })
    return { jpeg: new Uint8Array(await blob.arrayBuffer()), width: w, height: h }
  }
  const look = async (frame, at) => {
    const w = COLS, h = Math.max(1, Math.round(COLS * frame.displayHeight / frame.displayWidth))
    const now = grey(frame, w, h), pts = points(), before = prev
    prev = now
    const send = async (change) => {
      base = now; basePts = pts; held = undefined; heldTicks = 0; sentAt = performance.now()
      push({ at, ...change, ...(await encode(frame)) })
    }
    if (!base) return send({ ratio: 1, area: { x: 0, y: 0, width: 1, height: 1 } })
    // 指针没动过就不挡：它底下的勾选框变了也得看见
    const mask = maskOf(basePts.concat(pts), w, h)
    const busy = noteTiles(now, before, w, h, mask)
    const change = diff(now, base, w, h, mask, busy)
    if (!change) {
      held = undefined; heldTicks = 0
      if (still(pts)) { base = now; basePts = pts }
      return
    }
    // 光标闪、小转圈：变一次传一张不值得。只报位置，停住满一秒或离上一张满两秒才传
    const { area } = change, thin = area.width <= 0.005 && area.height <= 0.05
    if ((thin || change.busy) && change.ratio <= 0.003) {
      heldTicks = held && !diff(now, held, w, h) ? heldTicks + 1 : 1
      held = now
      change.lasting = thin && heldTicks * EVERY >= 1000
      if (!change.lasting && performance.now() - sentAt < 2000) {
        if (heldTicks === 1) push({ at, ...change })
        return
      }
    }
    await send(change)
  }

  const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader()
  let latest, latestAt = 0, dirty = false
  ;(async () => {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return end('stream ended')
      if (latest) latest.close()
      latest = value; latestAt = Date.now(); dirty = true
    }
  })().catch((e) => end(String(e)))
  ;(async () => {
    while (!lost) {
      const started = performance.now()
      // 细条要靠「一直没变回去」来确认，画面不再来新帧时也得接着数
      if (latest && (dirty || held)) { const at = latestAt; dirty = false; const frame = latest.clone(); try { await look(frame, at) } finally { frame.close() } }
      await new Promise((r) => setTimeout(r, Math.max(10, EVERY - (performance.now() - started))))
    }
    if (latest) latest.close()
  })().catch((e) => end(String(e)))
  return true
})()`
}

const PAGE = 'https://sky-eye.invalid/'

/**
 * 列一次显示器要 1~1.6 秒（实测），换屏和重开时不该再等。记住每块屏对应的源，
 * 采集失败就清掉重列。
 */
const sourceIds = new Map<number, string>()

async function screenSource(displayId: number): Promise<string> {
  const known = sourceIds.get(displayId)
  if (known) return known
  const { desktopCapturer } = await import('electron')
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 0, height: 0 }
  })
  sourceIds.clear()
  for (const item of sources) if (item.display_id) sourceIds.set(Number(item.display_id), item.id)
  // 有的机器不给 display_id，只有一块屏时不会认错
  if (sources.length === 1) sourceIds.set(displayId, sources[0].id)
  const id = sourceIds.get(displayId)
  if (!id) throw new Error(`采集不到显示器 ${displayId}`)
  return id
}

/** 真的去采：隐藏窗口 + 一次性的隔离会话 */
async function captureDisplay(
  displayId: number,
  on: Parameters<EyeDeps['capture']>[1],
  editor?: SkyWindow
): ReturnType<EyeDeps['capture']> {
  const { BrowserWindow, screen, session } = await import('electron')
  const display = editor
    ? {
        bounds:
          process.platform === 'win32' ? screen.screenToDipRect(null, editor.bounds) : editor.bounds
      }
    : screen.getAllDisplays().find((item) => item.id === displayId)
  if (!display) throw new Error(`显示器 ${displayId} 不在了`)
  const source = editor ? windowSource(editor.windowId) : screenSource(displayId)
  // 下面先开窗口再等它；窗口先失败时别留一个没人接的拒绝
  source.catch(() => undefined)

  // 不带 persist: 前缀的分区只在内存里
  const isolated = session.fromPartition(`sky-eye-${randomUUID()}`, { cache: false })
  isolated.setPermissionRequestHandler((_wc, permission, callback) =>
    callback(permission === 'media' || permission === 'display-capture')
  )
  isolated.setPermissionCheckHandler((_wc, permission) => permission === 'media')
  isolated.setDisplayMediaRequestHandler((_request, callback) => {
    void source.then(
      (id) => callback({ video: { id, name: 'screen' } }),
      () => callback({})
    )
  })
  // 只在安全上下文里才有 mediaDevices。拦下 https 自己回一个空页，不联网、不写临时文件
  isolated.protocol.handle('https', (request) =>
    request.url === PAGE
      ? new Response('<!doctype html><meta charset="utf-8"><title>eye</title>', {
          headers: { 'content-type': 'text/html' }
        })
      : new Response(null, { status: 404 })
  )

  const win = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    skipTaskbar: true,
    webPreferences: {
      session: isolated,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  let stopped = false
  let pointer: ReturnType<typeof setInterval> | undefined = undefined
  const stop = (): void => {
    if (stopped) return
    stopped = true
    clearInterval(pointer)
    // 销毁窗口就结束了渲染进程，采集轨道跟着释放
    if (!win.isDestroyed()) win.destroy()
    isolated.protocol.unhandle('https')
    isolated.setDisplayMediaRequestHandler(null)
    void isolated.clearStorageData().catch(() => undefined)
  }
  const lost = (reason: string): void => {
    if (stopped) return
    stop()
    sourceIds.delete(displayId)
    on.lost(reason)
  }
  win.webContents.on('render-process-gone', (_event, details) => lost(details.reason))
  win.once('closed', () => lost('window closed'))
  try {
    await win.loadURL(PAGE)
    await source
    await win.webContents.executeJavaScript(
      // 指针图最大 32 逻辑像素，热点可能在任意一角
      eyePageScript({
        fps: 5,
        longEdge: 1920,
        cursor: 32 / display.bounds.width,
        windowOnly: !!editor
      }),
      true
    )
  } catch (error) {
    stop()
    sourceIds.delete(displayId)
    throw error
  }
  let last = ''
  const tellPointer = (): void => {
    const at = screen.getCursorScreenPoint()
    const { x, y, width, height } = display.bounds
    const next = `${(at.x - x) / width},${(at.y - y) / height}`
    if (stopped || next === last) return
    last = next
    win.webContents.executeJavaScript(`window.__skyCursor(${next})`).catch(() => undefined)
  }
  tellPointer()
  pointer = setInterval(tellPointer, CURSOR_MS)
  void (async () => {
    while (!stopped) {
      const batch = (await win.webContents.executeJavaScript('window.__skyNext()')) as {
        items?: EyeChange[]
        lost?: string
      }
      if (stopped) return
      if (!batch.items) return lost(batch.lost || 'unknown')
      for (const item of batch.items) on.change(item)
    }
  })().catch((error) => lost(error instanceof Error ? error.message : String(error)))

  return {
    capture: { stop },
    bounds:
      editor?.bounds ??
      (process.platform === 'win32' ? screen.dipToScreenRect(null, display.bounds) : display.bounds)
  }
}

export async function windowSource(windowId: number): Promise<string> {
  const { desktopCapturer } = await import('electron')
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: 0, height: 0 }
  })
  const source = sources.find((item) => item.id.startsWith(`window:${windowId}:`))
  if (!source) throw new Error('Editor window unavailable')
  return source.id
}

export async function electronEye(editor?: () => Promise<SkyWindow | undefined>): Promise<SkyEye> {
  const { screen } = await import('electron')
  if (!editor)
    return createSkyEye({
      capture: captureDisplay,
      display: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id
    })

  let selected: SkyWindow | undefined
  let key = ''
  let revision = 0
  return createSkyEye({
    windowOnly: true,
    display: async () => {
      selected = await editor().catch(() => undefined)
      if (!selected || !selected.visible || selected.minimized || !selected.windowId)
        return undefined
      const next = JSON.stringify([selected.pid, selected.windowId, selected.bounds])
      if (next !== key) {
        key = next
        revision++
      }
      return revision
    },
    capture: (id, on) => {
      if (!selected || id !== revision) throw new Error('Editor window unavailable')
      return captureDisplay(id, on, selected)
    }
  })
}
