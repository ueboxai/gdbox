import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSkyEye, framePermission, windowSource, type EyeChange, type EyeDeps } from './eye'

const getSources = vi.fn()
vi.mock('electron', () => ({
  desktopCapturer: { getSources: (...args: unknown[]) => getSources(...args) }
}))

const FULL = { x: 0, y: 0, width: 1, height: 1 }
const BOUNDS = { x: 0, y: 0, width: 2560, height: 1440 }
const change = (extra: Partial<EyeChange> = {}, size = 10): EyeChange => ({
  ratio: 0.1,
  area: { x: 0.2, y: 0.2, width: 0.3, height: 0.3 },
  jpeg: new Uint8Array(size),
  width: 1920,
  height: 1080,
  ...extra
})

type On = Parameters<EyeDeps['capture']>[1]

interface Setup {
  eye: ReturnType<typeof createSkyEye>
  opened: { displayId: number; on: On; stop: ReturnType<typeof vi.fn> }[]
  capture: ReturnType<typeof vi.fn<EyeDeps['capture']>>
  show: (id: number) => void
}

function setup(): Setup {
  let display = 1
  const opened: Setup['opened'] = []
  const capture = vi.fn<EyeDeps['capture']>(async (displayId, on) => {
    const stop = vi.fn()
    opened.push({ displayId, on, stop })
    on.change(change({ ratio: 1, area: FULL }))
    return { capture: { stop }, bounds: { ...BOUNDS, x: (displayId - 1) * 2560 } }
  })
  const eye = createSkyEye({ display: () => display, capture })
  return { eye, opened, capture, show: (id) => void (display = id) }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Sky 的眼睛', () => {
  it('仅请求对应的窗口源，窗口消失时拒绝桌面或同名替代窗口', async () => {
    getSources.mockResolvedValue([{ id: 'screen:32:0' }, { id: 'window:321:0' }])
    await expect(windowSource(32)).rejects.toThrow()
    expect(getSources).toHaveBeenCalledWith(expect.objectContaining({ types: ['window'] }))
    getSources.mockResolvedValue([{ id: 'window:32:0' }])
    await expect(windowSource(32)).resolves.toBe('window:32:0')
  })

  it('窗口丢失或停止查看立即清空所有帧，重开后旧画面也不可用', async () => {
    let source: number | undefined = 1
    const capture = setup().capture
    const eye = createSkyEye({ display: () => source, capture, windowOnly: true })
    await eye.start()
    const first = eye.latest()!
    source = undefined
    await vi.advanceTimersByTimeAsync(500)
    expect(eye.latest()).toBeUndefined()
    expect(eye.recent(10000)).toEqual([])
    expect(framePermission(first)?.aborted).toBe(true)
    source = 2
    await vi.advanceTimersByTimeAsync(500)
    const second = eye.latest()!
    eye.stop()
    expect(framePermission(second)?.aborted).toBe(true)
    expect(eye.viewSignal).toBeUndefined()
  })
  it('开始就有一帧，换屏时关掉旧的那路，旧路再来的画面不认', async () => {
    const { eye, opened, show } = setup()
    await eye.start()
    expect(eye.latest()).toMatchObject({ displayId: 1, bounds: BOUNDS, changed: 1 })

    show(2)
    await vi.advanceTimersByTimeAsync(500)
    expect(opened[0].stop).toHaveBeenCalledOnce()
    expect(eye.latest()).toMatchObject({ displayId: 2, bounds: { x: 2560 } })
    opened[0].on.change(change())
    expect(eye.latest()?.displayId).toBe(2)
    expect(eye.latest(1)?.displayId).toBe(1)
    eye.stop()
  })

  it('只留最近十秒，但最新一帧一直在；总量超了就丢旧的', async () => {
    const { eye, opened } = setup()
    await eye.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(eye.latest()).toBeDefined()
    expect(eye.recent(10_000)).toEqual([])

    opened[0].on.change(change())
    expect(eye.recent(20_000)).toHaveLength(1)

    for (let i = 0; i < 5; i++) opened[0].on.change(change({}, 10 * 1024 * 1024))
    expect(eye.recent(10_000)).toHaveLength(3)
    eye.stop()
  })

  it('采集断了隔一会儿重开，连着断就越等越久', async () => {
    const { eye, opened, capture } = setup()
    await eye.start()
    opened[0].on.lost('track ended')
    expect(opened[0].stop).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(499)
    expect(capture).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(capture).toHaveBeenCalledTimes(2)

    capture.mockRejectedValue(new Error('no source'))
    opened[1].on.lost('gone')
    await vi.advanceTimersByTimeAsync(500)
    expect(capture).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(999)
    expect(capture).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(capture).toHaveBeenCalledTimes(4)
    eye.stop()
  })

  it('停下后画面全清，也不再重开；还没开好就停，开好了也立刻关掉', async () => {
    const { eye, opened, capture } = setup()
    await eye.start()
    opened[0].on.lost('gone')
    eye.stop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(capture).toHaveBeenCalledTimes(1)
    expect(eye.running).toBe(false)
    expect(eye.latest()).toBeUndefined()

    const stop = vi.fn()
    let ready: (() => void) | undefined
    capture.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          ready = () => resolve({ capture: { stop }, bounds: BOUNDS })
        })
    )
    const starting = eye.start()
    await vi.advanceTimersByTimeAsync(0)
    eye.stop()
    ready?.()
    await starting
    expect(stop).toHaveBeenCalledOnce()
  })
})

describe('等画面稳定', () => {
  const settle = async (
    script: (on: On) => void,
    options: {
      timeoutMs?: number
      signal?: AbortSignal
      within?: { x: number; y: number; width: number; height: number }
    } = {}
  ): Promise<{ result: Awaited<ReturnType<Setup['eye']['settle']>>; took: number }> => {
    const { eye, opened } = setup()
    await eye.start()
    await vi.advanceTimersByTimeAsync(3_000)
    const since = Date.now()
    script(opened[0].on)
    let took = -1
    const waiting = eye.settle({ since, ...options }).then((result) => {
      took = Date.now() - since
      return result
    })
    waiting.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(10_000)
    const result = await waiting.finally(() => eye.stop())
    return { result, took }
  }
  const later = (ms: number, run: () => void): void => void setTimeout(run, ms)

  it('变过且安静了才算稳定', async () => {
    const { result, took } = await settle((on) => {
      later(300, () => on.change(change()))
      later(600, () => on.change(change({ ratio: 0.5 })))
    })
    expect(result).toMatchObject({ changed: true, frame: { changed: 0.5 } })
    expect(took).toBe(1_000)
  })

  it('光标闪和转圈不算反应：等满时间后回「没动」', async () => {
    const { result, took } = await settle((on) => {
      for (let t = 100; t < 5_000; t += 500) {
        later(t, () =>
          on.change({ ratio: 1e-5, area: { x: 0.5, y: 0.5, width: 0.002, height: 0.02 } })
        )
        later(t + 50, () => on.change(change({ busy: true })))
      }
    })
    expect(result.changed).toBe(false)
    expect(took).toBe(4_000)
  })

  it('只等一个窗口时，别处在动不算', async () => {
    const corner = { x: 0.9, y: 0.9, width: 0.05, height: 0.05 }
    const within = { x: 0, y: 0, width: 100, height: 100 }
    const elsewhere = await settle((on) => later(300, () => on.change(change({ area: corner }))), {
      within
    })
    expect(elsewhere.result.changed).toBe(false)
    const inside = await settle(
      (on) =>
        later(300, () =>
          on.change(change({ area: { x: 0.01, y: 0.01, width: 0.02, height: 0.02 } }))
        ),
      { within }
    )
    expect(inside.result.changed).toBe(true)
  })

  it('细条停住不动就算数', async () => {
    const thin = { x: 0.5, y: 0.5, width: 0.002, height: 0.02 }
    const { result } = await settle((on) =>
      later(1_000, () => on.change(change({ area: thin, lasting: true })))
    )
    expect(result.changed).toBe(true)
  })

  it('动作之前拍到、之后才送来的画面不算反应', async () => {
    const { result } = await settle((on) => {
      const at = Date.now() - 100
      later(50, () => on.change(change({ at })))
    })
    expect(result.changed).toBe(false)
  })

  it('一直变也不会没完没了；取消立刻抛出', async () => {
    const forever = (on: On): void => {
      for (let t = 100; t < 9_000; t += 200) later(t, () => on.change(change()))
    }
    expect(await settle(forever, { timeoutMs: 2_000 })).toMatchObject({
      result: { changed: true },
      took: 2_000
    })
    const abort = new AbortController()
    await expect(
      settle(() => later(200, () => abort.abort(new Error('停'))), { signal: abort.signal })
    ).rejects.toThrow('停')
  })
})

it('看不到的地方回「没看到」，马上回，不说没变：眼睛关着，或者动的是编辑器的对话框', async () => {
  const eye = createSkyEye({
    windowOnly: true,
    display: () => 1,
    capture: async () => ({ capture: { stop: () => undefined }, bounds: BOUNDS })
  })
  await eye.start()
  const since = Date.now()
  const dialog = { x: 900, y: 500, width: 300, height: 120 }
  await expect(eye.settle({ since, within: dialog })).resolves.toMatchObject({ blind: true })
  const main = eye.settle({ since, within: BOUNDS, timeoutMs: 500 })
  await vi.advanceTimersByTimeAsync(600)
  expect((await main).blind).toBeUndefined()
  eye.stop()
  await expect(eye.settle({ since })).resolves.toMatchObject({ changed: false, blind: true })
})
