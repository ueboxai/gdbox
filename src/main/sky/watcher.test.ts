/** @vitest-environment node */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SkyFrame, SkyTarget } from '../../shared/sky'
import { SkyWatcher, type Verdict } from './watcher'

const target = {
  id: 'a',
  source: 'ue',
  name: '碰撞',
  role: 'group',
  rect: { x: 0, y: 0, width: 9, height: 9 }
} as SkyTarget

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function setup() {
  let frame = 1
  let answer: Verdict = 'no'
  const deps = {
    pen: { draw: vi.fn(async () => undefined), erase: vi.fn() },
    latest: () => ({ id: frame }) as SkyFrame,
    check: vi.fn(async () => answer),
    notice: vi.fn(async (_text: string, wanted: () => boolean) => wanted()),
    say: vi.fn()
  }
  return {
    deps,
    watcher: new SkyWatcher(deps),
    change: () => void frame++,
    answer: (next: Verdict) => (answer = next)
  }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('教一步：圈着等，做到了擦掉标记并叫快脑教下一步', async () => {
  const s = setup()
  await s.watcher.teach('展开碰撞分组', '碰撞分组已经展开', target)
  expect(s.deps.say).toHaveBeenCalledWith('展开碰撞分组')
  expect(s.deps.pen.draw).toHaveBeenCalledWith(expect.objectContaining({ keep: true }), target)
  await vi.advanceTimersByTimeAsync(3_000)
  // 画面没动就不花钱问
  expect(s.deps.check).not.toHaveBeenCalled()
  s.answer('yes')
  s.change()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(s.deps.pen.erase).toHaveBeenCalledOnce()
  expect(s.deps.notice).toHaveBeenCalledOnce()
  expect(s.deps.notice.mock.calls[0][0]).toContain('教下一步')
  expect(s.watcher.lesson).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})

it('不盯了：说得出是哪件就放那件，不说就全放', () => {
  const s = setup()
  s.watcher.watch('编译完成', '叫我')
  s.watcher.watch('烘焙完成', '叫我')
  expect(s.watcher.unwatch('打包完成')).toMatchObject({
    ok: false,
    detail: expect.stringContaining('编译完成')
  })
  expect(s.watcher.unwatch('编译完成').ok).toBe(true)
  expect(s.watcher.list().map((item) => item.condition)).toEqual(['烘焙完成'])
  expect(s.watcher.unwatch().ok).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('画面上一直看不出来：说一声，不再问', async () => {
  const s = setup()
  s.watcher.watch('编译完成', '叫我')
  s.answer('unsure')
  await vi.advanceTimersByTimeAsync(180_000)
  expect(s.deps.say).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(s.deps.say).toHaveBeenCalledOnce()
  expect(s.watcher.list()).toHaveLength(0)
})

it('一直没做到：越问越稀，人走开了不会一直花钱', async () => {
  const s = setup()
  await s.watcher.teach('点编译', '编译完成', undefined)
  const during = async (seconds: number): Promise<number> => {
    const before = s.deps.check.mock.calls.length
    for (let i = 0; i < seconds; i++) {
      if (i % 2 === 0) s.change()
      await vi.advanceTimersByTimeAsync(1_000)
    }
    return s.deps.check.mock.calls.length - before
  }
  expect(await during(60)).toBeGreaterThan(8)
  await during(300)
  expect(await during(60)).toBeLessThanOrEqual(3)
  s.watcher.clear()
})

it('动过又停下还没做到：只提醒一次', async () => {
  const s = setup()
  await s.watcher.teach('点编译', '编译完成', undefined)
  s.change()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(s.deps.notice).toHaveBeenCalledOnce()
  expect(s.deps.notice.mock.calls[0][0]).toContain('差在哪')
  s.watcher.clear()
})

it('盯着的事不靠画面也会隔一阵查一次，用户另起话题不影响它', async () => {
  const s = setup()
  s.watcher.watch('编译完成', '告诉用户')
  s.watcher.endLesson()
  s.answer('yes')
  await vi.advanceTimersByTimeAsync(11_000)
  expect(s.deps.notice.mock.calls[0][0]).toContain('告诉用户')
  expect(s.watcher.list()).toHaveLength(0)
})

it('一直判断不了就说出来，不让用户以为还在盯', async () => {
  const s = setup()
  s.deps.check.mockRejectedValue(new Error('断网'))
  s.watcher.watch('烘焙完成', '叫我')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(s.deps.say).toHaveBeenCalledWith(expect.stringContaining('烘焙完成'))
  expect(s.watcher.list()).toHaveLength(0)
})
