import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOLD_TAP_THRESHOLD_MS, useHoldWatch } from './useHoldWatch'

describe('useHoldWatch', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const setup = (): {
    onRelease: ReturnType<typeof vi.fn>
    onKeyUp: ReturnType<typeof vi.fn>
    watch: ReturnType<typeof useHoldWatch>
  } => {
    const onRelease = vi.fn()
    const onKeyUp = vi.fn()
    return { onRelease, onKeyUp, watch: useHoldWatch({ onRelease, onKeyUp }) }
  }
  const keyUp = (): boolean => window.dispatchEvent(new KeyboardEvent('keyup', { key: 'q' }))

  it('松手报按了多久，一次按住只报一次', () => {
    const { watch, onRelease, onKeyUp } = setup()
    watch.start()
    vi.advanceTimersByTime(800)
    keyUp()
    keyUp()
    expect(onRelease).toHaveBeenCalledExactlyOnceWith(800)
    expect(onKeyUp).toHaveBeenCalledOnce()
    expect(watch.holding.value).toBe(false)
  })

  // 收不到 keyup 时按最后一次「还按着」算按了多久，不然一次轻点会被当成按住说话
  it('收不到 keyup：轻点仍按轻点算，不算上兜底等的那段时间', () => {
    const { watch, onRelease } = setup()
    watch.start()
    vi.advanceTimersByTime(5_000)
    expect(onRelease).toHaveBeenCalledOnce()
    expect(onRelease.mock.calls[0][0]).toBeLessThan(HOLD_TAP_THRESHOLD_MS)
  })

  it('收不到 keyup：一直报「还按着」就不算松手，停了才算', () => {
    const { watch, onRelease } = setup()
    watch.start()
    for (let i = 0; i < 100; i += 1) {
      vi.advanceTimersByTime(31)
      watch.signal()
    }
    expect(onRelease).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_300)
    expect(onRelease).toHaveBeenCalledExactlyOnceWith(3_100)
  })

  it('取消之后不报松手', () => {
    const { watch, onRelease } = setup()
    watch.start()
    watch.cancel()
    keyUp()
    vi.advanceTimersByTime(5_000)
    expect(onRelease).not.toHaveBeenCalled()
  })
})
