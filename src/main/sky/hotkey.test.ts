/** @vitest-environment node */
import { expect, it, vi } from 'vitest'
import { HoldKey } from './hotkey'

it('按住时的自动重复不算第二次按下，松手很快就知道', () => {
  vi.useFakeTimers()
  const press = vi.fn()
  const release = vi.fn()
  const key = new HoldKey({ press, release })
  key.fire()
  vi.advanceTimersByTime(1_000)
  for (let i = 0; i < 20; i++) {
    key.fire()
    vi.advanceTimersByTime(31)
  }
  expect(press).toHaveBeenCalledOnce()
  expect(release).not.toHaveBeenCalled()
  vi.advanceTimersByTime(200)
  expect(release).toHaveBeenCalledOnce()
  key.fire()
  expect(press).toHaveBeenCalledTimes(2)
  vi.useRealTimers()
})
