/** @vitest-environment node */
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { InkScene } from '../../preload/skyInk'
import type { SkyInk, SkyRect, SkyTarget } from '../../shared/sky'

const { FakeWindow, windows, ipc, screen, state } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { EventEmitter: Emitter } = require('node:events') as typeof import('node:events')
  type Rect = { x: number; y: number; width: number; height: number }
  const windows: FakeWindow[] = []
  class FakeWindow extends Emitter {
    webContents = Object.assign(new Emitter(), {
      send: vi.fn(),
      setWindowOpenHandler: vi.fn()
    })
    visible = false
    dead = false
    setIgnoreMouseEvents = vi.fn()
    setAlwaysOnTop = vi.fn()
    setContentProtection = vi.fn()
    loadFile = vi.fn(async () => undefined)
    loadURL = vi.fn(async () => undefined)
    constructor(public options: Rect & Record<string, unknown>) {
      super()
      windows.push(this)
    }
    setBounds = vi.fn((rect: Rect) => Object.assign(this.options, rect))
    getBounds = (): Rect => this.options
    isDestroyed = (): boolean => this.dead
    isVisible = (): boolean => this.visible
    showInactive = vi.fn(() => {
      this.visible = true
    })
    hide = vi.fn(() => {
      this.visible = false
    })
    destroy = vi.fn(() => {
      this.dead = true
    })
  }
  const state = {
    mouse: { x: 0, y: 0 },
    displays: [] as { id: number; bounds: Rect; workArea: Rect; physical: Rect }[]
  }
  const screen = Object.assign(new Emitter(), {
    getCursorScreenPoint: () => state.mouse,
    getAllDisplays: () => state.displays,
    dipToScreenRect: (_win: unknown, rect: Rect) =>
      state.displays.find((d) => d.bounds.x === rect.x && d.bounds.y === rect.y)!.physical
  })
  return { FakeWindow, windows, ipc: new Emitter(), screen, state }
})

vi.mock('electron', () => ({ BrowserWindow: FakeWindow, ipcMain: ipc, screen, ipcRenderer: {} }))

import { arrowPath, placeText, ringBox } from '../../preload/skyInk'
import { ScreenPen, follow } from './pen'

const rect = (x: number, y: number, width: number, height: number): SkyRect => ({
  x,
  y,
  width,
  height
})
const target = (at: SkyRect): SkyTarget => ({
  id: 't',
  source: 'ue',
  name: '碰撞预设',
  role: 'combo',
  rect: at
})
const box = (id: string, at: SkyRect, more: Partial<SkyInk> = {}): SkyInk => ({
  id,
  kind: 'box',
  rect: at,
  ...more
})

/** 主屏 150% 缩放；右边一块 100%，在物理像素里从 2880 开始 */
const left = {
  id: 1,
  bounds: rect(0, 0, 1920, 1080),
  workArea: rect(0, 0, 1920, 1040),
  physical: rect(0, 0, 2880, 1620)
}
const right = {
  id: 2,
  bounds: rect(1920, 0, 1920, 1080),
  workArea: rect(1920, 0, 1920, 1040),
  physical: rect(2880, 0, 1920, 1080)
}

const original = process.platform
let pen: ScreenPen
let track: ReturnType<typeof vi.fn<(target: SkyTarget) => Promise<SkyTarget | undefined>>>

type Win = InstanceType<typeof FakeWindow>
const at = (x: number): Win => windows.findLast((win) => win.options.x === x && !win.dead)!
const sent = (win: Win, channel: string): unknown[] =>
  win.webContents.send.mock.calls.filter(([name]) => name === channel).map(([, data]) => data)
const scene = (win: Win): InkScene => sent(win, 'sky-ink:scene').at(-1) as InkScene

/** 扮演页面：照着最新的清单回执 */
async function paint(win: Win, sender: unknown = win.webContents): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
  const { seq, items } = scene(win)
  const zones = items.map((item) => ({
    id: item.id,
    zone: item.rect,
    close: rect(item.rect.x + item.rect.width, item.rect.y - 20, 20, 20)
  }))
  ipc.emit('sky-ink:painted', { sender }, seq, zones)
}
async function draw(ink: SkyInk, on?: SkyTarget, x = 0): Promise<void> {
  const drawing = pen.draw(ink, on)
  await paint(at(x))
  await drawing
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'win32' })
  windows.length = 0
  state.displays = [left, right]
  state.mouse = { x: 5, y: 5 }
  track = vi.fn(async (item: SkyTarget) => item)
  pen = new ScreenPen({ track })
})
afterEach(() => {
  pen.dispose()
  Object.defineProperty(process, 'platform', { value: original })
  vi.useRealTimers()
})

it('窗口穿透、不抢焦点、不进任务栏、截图看不到，只建用得上的那块屏', async () => {
  await draw(box('a', rect(300, 300, 150, 30)))
  expect(windows).toHaveLength(1)
  expect(windows[0].options).toMatchObject({
    transparent: true,
    focusable: false,
    skipTaskbar: true
  })
  expect(windows[0].setIgnoreMouseEvents).toHaveBeenCalledWith(true)
  expect(windows[0].setContentProtection).toHaveBeenCalledWith(true)
})

it('物理像素按各自屏幕的缩放换成窗口坐标', async () => {
  await draw(box('a', rect(300, 150, 150, 30)))
  expect(scene(at(0)).items[0].rect).toEqual(rect(200, 100, 100, 20))
  await draw(box('b', rect(2980, 50, 100, 20)), undefined, 1920)
  expect(scene(at(1920)).items[0].rect).toEqual(rect(100, 50, 100, 20))
})

it('跨屏的标记两边都画，文字只写在占得多的那边', async () => {
  await draw(box('a', rect(2820, 100, 360, 40), { text: '跨屏' }), undefined, 1920)
  const [one, two] = [scene(at(0)).items[0], scene(at(1920)).items[0]]
  expect(one.rect.x).toBeCloseTo(1880)
  expect(one.textHere).toBe(false)
  expect(two.rect).toEqual(rect(-60, 100, 360, 40))
  expect(two.textHere).toBe(true)
})

it('不在任何屏幕上、手绘不够两个点都报错，不留空记录', async () => {
  await expect(pen.draw(box('a', rect(-900, -900, 10, 10)))).rejects.toThrow('屏幕')
  await expect(
    pen.draw({ id: 'p', kind: 'pen', rect: rect(0, 0, 1, 1), points: [{ x: 1, y: 1 }] })
  ).rejects.toThrow('两个点')
  expect(pen.list()).toEqual([])
})

it('同一个编号再画是挪过去；10 秒后收走，keep 的留着', async () => {
  await draw(box('a', rect(300, 300, 150, 30)))
  await draw(box('a', rect(600, 300, 150, 30)))
  await draw(box('b', rect(300, 600, 150, 30), { keep: true }))
  expect(pen.list().map((ink) => ink.id)).toEqual(['a', 'b'])
  await vi.advanceTimersByTimeAsync(10_100)
  expect(pen.list().map((ink) => ink.id)).toEqual(['b'])
  pen.clear()
  await vi.advanceTimersByTimeAsync(0)
  expect(scene(at(0)).items).toEqual([])
  await vi.advanceTimersByTimeAsync(500)
  expect(at(0).hide).toHaveBeenCalledOnce()
})

it('跟着目标走并保留留边，目标没了就擦掉', async () => {
  await draw(box('a', rect(295, 295, 160, 40)), target(rect(300, 300, 150, 30)))
  track.mockImplementation(async (item) => ({ ...item, rect: rect(330, 360, 180, 30) }))
  await vi.advanceTimersByTimeAsync(200)
  expect(pen.list()[0].rect).toEqual(rect(325, 355, 190, 40))
  expect(scene(at(0)).items[0].following).toBe(true)
  track.mockResolvedValue(undefined)
  await vi.advanceTimersByTimeAsync(200)
  expect(pen.list()).toEqual([])
})

it('上一次查询没回来不叠加；等的时候重画了，旧结果作废', async () => {
  let answer: (value: SkyTarget | undefined) => void = () => undefined
  track.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  await draw(box('a', rect(300, 300, 150, 30)), target(rect(300, 300, 150, 30)))
  await vi.advanceTimersByTimeAsync(1_000)
  expect(track).toHaveBeenCalledOnce()
  await draw(box('a', rect(600, 600, 150, 30)))
  answer(undefined)
  await vi.advanceTimersByTimeAsync(0)
  expect(pen.list()[0].rect).toEqual(rect(600, 600, 150, 30))
})

it('查询偶尔出错不擦，一直出错说明位置不可信，擦掉', async () => {
  await draw(box('a', rect(300, 300, 150, 30), { keep: true }), target(rect(300, 300, 150, 30)))
  track.mockRejectedValue(new Error('断了'))
  await vi.advanceTimersByTimeAsync(1_000)
  expect(pen.list()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(3_000)
  expect(pen.list()).toHaveLength(0)
})

it('跟随时手绘的点一起平移', () => {
  const ink: SkyInk = {
    id: 'p',
    kind: 'pen',
    rect: rect(10, 10, 20, 20),
    points: [
      { x: 10, y: 10 },
      { x: 30, y: 30 }
    ]
  }
  expect(follow(ink, rect(0, 0, 50, 50), rect(5, -5, 50, 50)).points).toEqual([
    { x: 15, y: 5 },
    { x: 35, y: 25 }
  ])
})

it('只认自己窗口的回执，画不出来就报错并收走', async () => {
  const drawing = pen.draw(box('a', rect(300, 300, 150, 30)))
  const failed = expect(drawing).rejects.toThrow('没有画出来')
  await paint(at(0), new EventEmitter())
  await vi.advanceTimersByTimeAsync(3_100)
  await failed
  expect(pen.list()).toEqual([])
})

it('鼠标落在 × 上那一刻才接收点击，点了擦掉', async () => {
  await draw(box('a', rect(300, 300, 150, 30), { keep: true }))
  const win = at(0)
  win.setIgnoreMouseEvents.mockClear()
  // 没停在标记上：伪造的关闭不算数
  ipc.emit('sky-ink:close', { sender: win.webContents }, 'a')
  expect(pen.list()).toHaveLength(1)

  state.mouse = { x: 210, y: 210 }
  await vi.advanceTimersByTimeAsync(60)
  expect(sent(win, 'sky-ink:hover')).toEqual(['a'])
  expect(win.setIgnoreMouseEvents).not.toHaveBeenCalled()

  state.mouse = { x: 310, y: 190 }
  await vi.advanceTimersByTimeAsync(60)
  expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false)
  ipc.emit('sky-ink:close', { sender: new EventEmitter() }, 'a')
  expect(pen.list()).toHaveLength(1)
  ipc.emit('sky-ink:close', { sender: win.webContents }, 'a')
  expect(pen.list()).toHaveLength(0)
  expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true)
})

it('鼠标停在标记上时不过期，移开才收', async () => {
  await draw(box('a', rect(300, 300, 150, 30)))
  state.mouse = { x: 210, y: 210 }
  await vi.advanceTimersByTimeAsync(12_000)
  expect(pen.list()).toHaveLength(1)
  state.mouse = { x: 5, y: 5 }
  await vi.advanceTimersByTimeAsync(1_500)
  expect(pen.list()).toHaveLength(0)
})

it('小光标到位才算飞完；没回执也不超过 600 毫秒；改道时前一段立刻放行', async () => {
  const done = vi.fn()
  void pen.fly(rect(300, 300, 150, 30), '点这里').then(done)
  await vi.advanceTimersByTimeAsync(100)
  expect(done).not.toHaveBeenCalled()
  const win = at(0)
  const move = sent(win, 'sky-ink:cursor')[0] as { seq: number; fresh: boolean }
  expect(move.fresh).toBe(true)
  ipc.emit('sky-ink:arrived', { sender: new EventEmitter() }, move.seq)
  await vi.advanceTimersByTimeAsync(0)
  expect(done).not.toHaveBeenCalled()
  ipc.emit('sky-ink:arrived', { sender: win.webContents }, move.seq)
  await vi.advanceTimersByTimeAsync(0)
  expect(done).toHaveBeenCalledOnce()

  const second = vi.fn()
  const third = vi.fn()
  void pen.fly(rect(600, 300, 150, 30)).then(second)
  void pen.fly(rect(3000, 300, 150, 30)).then(third)
  await vi.advanceTimersByTimeAsync(0)
  expect(second).toHaveBeenCalledOnce()
  expect(third).not.toHaveBeenCalled()
  // 飞去另一块屏：原来那块上的收掉
  expect(sent(win, 'sky-ink:cursor').at(-1)).toBeNull()
  await vi.advanceTimersByTimeAsync(600)
  expect(third).toHaveBeenCalledOnce()
})

it('拔掉一块屏关掉那块的窗口，缩放变了按新比例重画', async () => {
  await draw(box('a', rect(2980, 50, 100, 20), { keep: true }), undefined, 1920)
  await draw(box('b', rect(300, 150, 150, 30), { keep: true }))
  const second = at(1920)
  state.displays = [{ ...left, physical: rect(0, 0, 1920, 1080) }]
  screen.emit('display-removed')
  expect(second.destroy).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(0)
  expect(scene(at(0)).items.map((item) => item.rect)).toEqual([rect(300, 150, 150, 30)])
})

it('退出后窗口和监听都不留', async () => {
  await draw(box('a', rect(300, 300, 150, 30)))
  pen.dispose()
  expect(windows[0].destroy).toHaveBeenCalled()
  expect(ipc.eventNames()).toEqual([])
  expect(screen.eventNames()).toEqual([])
})

it('文字不出屏、不盖目标，下面放不下就换到上面', () => {
  const area = rect(0, 0, 1000, 600)
  const size = { width: 200, height: 30 }
  const hits = (a: SkyRect, b: SkyRect): boolean =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
  for (const at of [
    rect(0, 0, 60, 20),
    rect(940, 580, 60, 20),
    rect(400, 300, 100, 20),
    rect(0, 560, 1000, 40)
  ]) {
    const spot = placeText(at, size, area, [])
    expect(hits(spot, at)).toBe(false)
    expect(spot.x).toBeGreaterThanOrEqual(0)
    expect(spot.x + spot.width).toBeLessThanOrEqual(1000)
    expect(spot.y).toBeGreaterThanOrEqual(0)
    expect(spot.y + spot.height).toBeLessThanOrEqual(600)
  }
  const first = placeText(rect(400, 300, 100, 20), size, area, [])
  expect(hits(placeText(rect(400, 300, 100, 20), size, area, [first]), first)).toBe(false)
})

it('圈包住目标的四个角，宽条不侵占上下行；箭头尖停在目标外', () => {
  const square = ringBox(rect(100, 100, 20, 20))
  expect(square.width).toBe(square.height)
  const row = ringBox(rect(100, 100, 300, 24))
  expect(row.height).toBeLessThanOrEqual(24 + 12)
  const { d } = arrowPath(rect(100, 100, 80, 20), { width: 1000, height: 600 })
  const [, tipY] = d.split('M')[1].split(' ').slice(-2).map(Number)
  expect(tipY).toBeGreaterThan(120)
})
