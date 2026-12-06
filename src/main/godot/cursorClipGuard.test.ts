import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CursorClipGuard, parseStateLine, shouldReleaseClip, type Rect } from './cursorClipGuard'

const SCREEN: Rect = { l: 0, t: 0, r: 2560, b: 1440 }

function fakeHelper(): {
  child: ChildProcessWithoutNullStreams
  written: string[]
  say: (line: string) => void
  ended: () => boolean
} {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const written: string[] = []
  stdin.on('data', (chunk) => written.push(String(chunk)))
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr: new PassThrough()
  }) as unknown as ChildProcessWithoutNullStreams
  return {
    child,
    written,
    say: (line) => stdout.write(`${line}\n`),
    ended: () => stdin.writableEnded
  }
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r))

afterEach(() => {
  vi.useRealTimers()
})

describe('shouldReleaseClip', () => {
  it('限制区正好是后台 Godot 窗口夹进屏幕的那一块：撤', () => {
    // 窗口一部分在屏幕外，系统把限制区夹在屏幕以内
    const window = { l: 2308, t: 1281, r: 3460, b: 1929 }
    expect(shouldReleaseClip({ l: 2308, t: 1281, r: 2560, b: 1440 }, SCREEN, [window])).toBe(true)
  })

  it('别的程序的限制区落在铺满屏幕的后台窗口里：不撤', () => {
    const fullscreen = { l: 0, t: 0, r: 2560, b: 1440 }
    expect(shouldReleaseClip({ l: 100, t: 100, r: 900, b: 700 }, SCREEN, [fullscreen])).toBe(false)
  })

  it('没有限制：不撤', () => {
    expect(shouldReleaseClip(SCREEN, SCREEN, [{ l: 0, t: 0, r: 400, b: 300 }])).toBe(false)
  })

  it('边上差两像素以内也算同一块', () => {
    const window = { l: 1000, t: 500, r: 1400, b: 800 }
    expect(shouldReleaseClip({ l: 1001, t: 502, r: 1399, b: 800 }, SCREEN, [window])).toBe(true)
    expect(shouldReleaseClip({ l: 1004, t: 500, r: 1400, b: 800 }, SCREEN, [window])).toBe(false)
  })

  it('窗口整个在屏幕外：不撤', () => {
    expect(
      shouldReleaseClip({ l: 2559, t: 1439, r: 2560, b: 1440 }, SCREEN, [
        { l: 3000, t: 2000, r: 3400, b: 2300 }
      ])
    ).toBe(false)
  })
})

describe('parseStateLine', () => {
  it('读出限制区、屏幕和窗口', () => {
    expect(parseStateLine('state 1,2,3,4 0,0,2560,1440 5,6,7,8 9,10,11,12')).toEqual({
      clip: { l: 1, t: 2, r: 3, b: 4 },
      screen: SCREEN,
      windows: [
        { l: 5, t: 6, r: 7, b: 8 },
        { l: 9, t: 10, r: 11, b: 12 }
      ]
    })
  })

  it('别的行不认', () => {
    expect(parseStateLine('ready')).toBeUndefined()
    expect(parseStateLine('state x 0,0,1,1')).toBeUndefined()
  })
})

describe('CursorClipGuard', () => {
  it('不是 Windows 就什么都不起', async () => {
    const spawnHelper = vi.fn()
    const guard = new CursorClipGuard({ platform: 'linux', spawnHelper })
    guard.warm()
    await guard.whenReady(10)
    guard.watch(123)()
    expect(spawnHelper).not.toHaveBeenCalled()
  })

  it('子进程报 ready 后 whenReady 才返回', async () => {
    const helper = fakeHelper()
    const guard = new CursorClipGuard({ platform: 'win32', spawnHelper: () => helper.child })
    let resolved = false
    const waiting = guard.whenReady(60_000).then(() => (resolved = true))
    await tick()
    expect(resolved).toBe(false)
    helper.say('ready')
    await waiting
    expect(resolved).toBe(true)
  })

  it('子进程一直不就绪，等到时限也照常返回', async () => {
    const helper = fakeHelper()
    const guard = new CursorClipGuard({ platform: 'win32', spawnHelper: () => helper.child })
    await expect(guard.whenReady(5)).resolves.toBeUndefined()
  })

  it('把要盯的进程交给子进程，多次运行共用一个子进程', async () => {
    const helper = fakeHelper()
    const spawnHelper = vi.fn(() => helper.child)
    const guard = new CursorClipGuard({ platform: 'win32', spawnHelper })
    guard.warm()
    guard.watch(111)
    guard.watch(222)
    await tick()
    expect(spawnHelper).toHaveBeenCalledTimes(1)
    expect(helper.written.join('')).toBe('watch 111\nwatch 222\n')
  })

  it('报上来的限制区是后台窗口的才让撤，并带上当时的限制区', async () => {
    const helper = fakeHelper()
    const guard = new CursorClipGuard({ platform: 'win32', spawnHelper: () => helper.child })
    guard.watch(111)
    helper.say('state 100,100,900,700 0,0,2560,1440 0,0,2560,1440')
    helper.say('state 2308,1281,2560,1440 0,0,2560,1440 2308,1281,3460,1929')
    await tick()
    expect(helper.written.join('')).toBe('watch 111\nrelease 2308,1281,2560,1440\n')
  })

  it('进程都退出、闲置一段时间后让子进程退出', () => {
    vi.useFakeTimers()
    const helper = fakeHelper()
    const guard = new CursorClipGuard({ platform: 'win32', spawnHelper: () => helper.child })
    const done = guard.watch(111)
    vi.advanceTimersByTime(10 * 60_000)
    expect(helper.ended()).toBe(false)
    done()
    vi.advanceTimersByTime(3_000 + 120_000)
    expect(helper.ended()).toBe(true)
  })

  it('子进程起不来时 Godot 照常跑', async () => {
    const guard = new CursorClipGuard({
      platform: 'win32',
      spawnHelper: () => {
        throw new Error('no powershell')
      }
    })
    await expect(guard.whenReady(10)).resolves.toBeUndefined()
    expect(() => guard.watch(111)()).not.toThrow()
  })
})
