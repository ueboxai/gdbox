import type { SkyWindow } from '../../shared/sky'
import type { SkyTakeover } from './contracts'

/**
 * 用户的鼠标进了 Sky 正在操作的窗口就让出来，停下来再继续。他在别的窗口里干活不受影响，
 * 也不打断 Sky —— 后台的点击不动真实鼠标，两边碰不到一起。
 *
 * 不装系统键鼠钩子：杀毒软件最爱拦的就是它。改成轮询光标位置 —— Sky 自己动真实鼠标前
 * 先报备（`expect`），位置变了又对不上报备的，就是用户在动。
 *
 * 只在 Sky 动手期间开着。**让出来以后不要 stop()**：停了就再也等不到 `onRelease`。
 */

type Point = { x: number; y: number }

const POLL_MS = 50
/** 手搭在鼠标上的抖动、感应器的漂移不算接手 */
const DRIFT_PX = 6
/** 光标停住这么久算用户放手 */
const REST_MS = 1_000
/** 报备过的落点多久内有效。驱动切前台、移动、点击、还原，最慢一两秒 */
const EXPECT_MS = 3_000
/** 离报备的点（或两点之间那条线）多近算 Sky 自己动的 */
const EXPECT_PX = 12
/** 用前台之前，鼠标停住这么久才动；最多等这么长 */
const IDLE_MS = 400
const IDLE_WAIT_MS = 5_000

type Guarded = Pick<SkyWindow, 'pid' | 'windowId'>

export interface TakeoverDeps {
  /** 这个点上露在最前面的是不是正在操作的窗口 */
  over: (point: Point, window: Guarded) => Promise<boolean>
  /** 光标位置，屏幕物理像素 */
  cursor: () => Point
  now?: () => number
  setInterval?: (run: () => void, ms: number) => unknown
  clearInterval?: (handle: unknown) => void
}

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y)

/** 点到线段的距离。拖拽时光标沿着起点到终点走，中途每一点都要认 */
export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = dx * dx + dy * dy
  if (!length) return distance(p, a)
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length))
  return distance(p, { x: a.x + t * dx, y: a.y + t * dy })
}

export function createSkyTakeover(deps: TakeoverDeps): SkyTakeover {
  const now = deps.now ?? Date.now
  const every = deps.setInterval ?? ((run, ms) => setInterval(run, ms))
  const cancel =
    deps.clearInterval ?? ((handle) => clearInterval(handle as ReturnType<typeof setInterval>))
  const takes = new Set<() => void>()
  const releases = new Set<() => void>()
  let timer: unknown
  /** 光标该在的地方。漂移不改它，慢慢推鼠标也会累积到超出容差 */
  let anchor: Point = { x: 0, y: 0 }
  let last: Point = anchor
  let movedAt = 0
  let active = false
  let guarded: Guarded | undefined
  let checking = false
  let expected: { path: Point[]; until: number } | undefined

  const subscribe = (set: Set<() => void>, listener: () => void): (() => void) => {
    set.add(listener)
    return () => set.delete(listener)
  }

  const ours = (point: Point): boolean => {
    if (!expected) return false
    if (now() > expected.until) {
      expected = undefined
      return false
    }
    const { path } = expected
    return path.some(
      (to, index) => distanceToSegment(point, path[Math.max(0, index - 1)], to) <= EXPECT_PX
    )
  }

  const poll = (): void => {
    const point = deps.cursor()
    const at = now()
    const moved = distance(point, last) > 1
    last = point
    if (active) {
      if (moved) {
        movedAt = at
      } else if (at - movedAt >= REST_MS) {
        active = false
        anchor = point
        for (const listener of [...releases]) listener()
      }
      return
    }
    if (moved) movedAt = at
    if (distance(point, anchor) <= DRIFT_PX) {
      // 停稳了才认新位置，不然连续的小步永远累积不起来
      if (at - movedAt >= REST_MS) anchor = point
      return
    }
    if (ours(point)) {
      anchor = point
      return
    }
    if (checking) return
    // 还没动过手，或者只是在别的窗口里移动：从新位置接着看
    if (!guarded) {
      anchor = point
      return
    }
    checking = true
    void deps
      .over(point, guarded)
      // 问不出来就当是，宁可多停一下
      .catch(() => true)
      .then((over) => {
        checking = false
        if (timer === undefined || active) return
        if (!over) {
          anchor = last
          return
        }
        active = true
        movedAt = now()
        expected = undefined
        for (const listener of [...takes]) listener()
      })
  }

  return {
    expect(point) {
      if (active) return
      const live = expected && now() <= expected.until ? expected.path : [deps.cursor()]
      expected = { path: [...live, point].slice(-8), until: now() + EXPECT_MS }
    },
    get userActive() {
      return active
    },
    guard(window) {
      guarded = window
    },
    async idle(signal) {
      const until = now() + IDLE_WAIT_MS
      while (timer !== undefined && now() - movedAt < IDLE_MS) {
        if (now() >= until) return false
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
        signal?.throwIfAborted()
      }
      return true
    },
    onTake: (listener) => subscribe(takes, listener),
    onRelease: (listener) => subscribe(releases, listener),
    start() {
      if (timer !== undefined) return
      anchor = last = deps.cursor()
      movedAt = 0
      timer = every(poll, POLL_MS)
    },
    stop() {
      if (timer !== undefined) cancel(timer)
      timer = undefined
      active = false
      guarded = undefined
      expected = undefined
    }
  }
}

/** 接上 Electron 的光标位置 */
export async function electronTakeover(over: TakeoverDeps['over']): Promise<SkyTakeover> {
  const { screen } = await import('electron')
  return createSkyTakeover({
    over,
    cursor: () => {
      const point = screen.getCursorScreenPoint()
      return process.platform === 'win32' ? screen.dipToScreenPoint(point) : point
    }
  })
}
