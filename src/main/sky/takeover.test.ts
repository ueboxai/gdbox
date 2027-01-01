import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSkyTakeover, distanceToSegment } from './takeover'

describe('用户接手', () => {
  let at = { x: 100, y: 100 }
  const take = vi.fn()
  const release = vi.fn()
  /** 正在操作的窗口占着左边 1000 像素 */
  const over = vi.fn(async (point: { x: number }) => point.x < 1000)
  const make = (): ReturnType<typeof createSkyTakeover> => {
    const takeover = createSkyTakeover({ cursor: () => ({ ...at }), over })
    takeover.onTake(take)
    takeover.onRelease(release)
    takeover.start()
    takeover.guard({ pid: 1, windowId: 2 })
    return takeover
  }

  beforeEach(() => {
    vi.useFakeTimers()
    at = { x: 100, y: 100 }
    take.mockReset()
    release.mockReset()
  })
  afterEach(() => vi.useRealTimers())

  it('用户动鼠标 100 毫秒内让出，停一秒才还回来，只各通知一次', async () => {
    const takeover = make()
    at = { x: 180, y: 130 }
    await vi.advanceTimersByTimeAsync(100)
    expect(take).toHaveBeenCalledOnce()
    expect(takeover.userActive).toBe(true)
    at = { x: 400, y: 300 }
    await vi.advanceTimersByTimeAsync(900)
    expect(release).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(300)
    expect(release).toHaveBeenCalledOnce()
    expect(takeover.userActive).toBe(false)
    await vi.advanceTimersByTimeAsync(5000)
    expect(take).toHaveBeenCalledOnce()
    takeover.stop()
  })

  it('手抖不算，持续慢慢推算', async () => {
    const takeover = make()
    for (const x of [102, 99, 103, 100]) {
      at = { x, y: 101 }
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(take).not.toHaveBeenCalled()
    for (let i = 0; i < 10; i++) {
      at = { x: at.x + 2, y: at.y }
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(take).toHaveBeenCalledOnce()
    takeover.stop()
  })

  it('Sky 报备过的点击、拖拽途中和还原原位都不当成用户', async () => {
    const takeover = make()
    takeover.expect({ x: 500, y: 500 })
    takeover.expect({ x: 900, y: 500 })
    for (const point of [
      { x: 500, y: 501 },
      { x: 700, y: 500 },
      { x: 900, y: 500 },
      { x: 100, y: 100 }
    ]) {
      at = point
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(take).not.toHaveBeenCalled()
    at = { x: 700, y: 800 }
    await vi.advanceTimersByTimeAsync(50)
    expect(take).toHaveBeenCalledOnce()
    takeover.stop()
  })

  it('报备过期后同一个落点算用户', async () => {
    const takeover = make()
    takeover.expect({ x: 500, y: 500 })
    await vi.advanceTimersByTimeAsync(3200)
    at = { x: 500, y: 500 }
    await vi.advanceTimersByTimeAsync(50)
    expect(take).toHaveBeenCalledOnce()
    takeover.stop()
  })

  it('在别的窗口里移动不算接手，进了正在操作的窗口才算', async () => {
    const takeover = make()
    at = { x: 1500, y: 100 }
    await vi.advanceTimersByTimeAsync(100)
    at = { x: 1700, y: 300 }
    await vi.advanceTimersByTimeAsync(100)
    expect(take).not.toHaveBeenCalled()
    at = { x: 900, y: 300 }
    await vi.advanceTimersByTimeAsync(100)
    expect(take).toHaveBeenCalledOnce()
    takeover.stop()
  })

  it('要用前台时等手停下，一直不停就回 false', async () => {
    const takeover = make()
    at = { x: 1500, y: 100 }
    await vi.advanceTimersByTimeAsync(50)
    const idle = takeover.idle()
    await vi.advanceTimersByTimeAsync(600)
    expect(await idle).toBe(true)
    const wiggle = setInterval(() => (at = { x: at.x + 5, y: at.y }), 50)
    await vi.advanceTimersByTimeAsync(100)
    const never = takeover.idle()
    await vi.advanceTimersByTimeAsync(6000)
    clearInterval(wiggle)
    expect(await never).toBe(false)
    takeover.stop()
  })

  it('停掉以后不再轮询', async () => {
    const takeover = make()
    takeover.stop()
    at = { x: 900, y: 900 }
    await vi.advanceTimersByTimeAsync(1000)
    expect(take).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('点到线段的距离', async () => {
    expect(distanceToSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(3)
    expect(distanceToSegment({ x: 14, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(5)
  })
})
