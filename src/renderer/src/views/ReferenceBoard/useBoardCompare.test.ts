import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, type EffectScope } from 'vue'
import type { ReferencePlayer } from '@core/shared/referencePlayback'
import { useBoardCompare } from './useBoardCompare'

function fakePlayer(play = vi.fn(async () => undefined)): ReferencePlayer {
  return {
    currentTime: 0,
    duration: 30,
    readyState: 4,
    seeking: false,
    paused: true,
    play,
    pause: vi.fn()
  } as unknown as ReferencePlayer
}
let scope: EffectScope
beforeEach(() => {
  scope = effectScope()
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
})
afterEach(() => {
  scope.stop()
  vi.unstubAllGlobals()
})
function setup(
  a = fakePlayer(),
  b = fakePlayer()
): { a: ReferencePlayer; b: ReferencePlayer; pair: ReturnType<typeof useBoardCompare> } {
  const sides = computed(() => [
    { id: 'a', start: 10, end: 18 },
    { id: 'b', start: 2, end: 5 }
  ])
  const players = new Map([
    ['a', a],
    ['b', b]
  ])
  return { a, b, pair: scope.run(() => useBoardCompare(sides, players, { a: 30, b: 30 }))! }
}

describe('两段视频一起放', () => {
  it('各从自己的起点开始，短的放完就一起停在终点', async () => {
    const { a, b, pair } = setup()
    expect(pair.span.value).toBe(3)
    await pair.toggle()
    expect([a.currentTime, b.currentTime]).toEqual([10, 2])
    a.currentTime = 13.05
    pair.tick('a')
    expect(pair.playing.value).toBe(false)
    expect([a.currentTime, b.currentTime]).toEqual([13, 5])
    expect(a.pause).toHaveBeenCalled()
    expect(b.pause).toHaveBeenCalled()
    await pair.toggle()
    expect([a.currentTime, b.currentTime]).toEqual([10, 2])
  })
  it('走偏了拉回来，差一点点不动', async () => {
    const { a, b, pair } = setup()
    await pair.toggle()
    a.currentTime = 11
    b.currentTime = 3.05
    pair.tick('a')
    expect(b.currentTime).toBe(3.05)
    b.currentTime = 3.5
    pair.tick('a')
    expect(b.currentTime).toBe(3)
  })
  it('有一个放不了就都停下并说明', async () => {
    const { a, pair } = setup(
      fakePlayer(),
      fakePlayer(vi.fn(async () => Promise.reject(new Error('blocked'))))
    )
    await pair.toggle()
    expect(pair.playing.value).toBe(false)
    expect(pair.failed.value).toBe(true)
    expect(a.pause).toHaveBeenCalled()
  })
})
