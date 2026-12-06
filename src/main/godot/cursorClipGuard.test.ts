import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CursorClipGuard } from './cursorClipGuard'

function fakeHelper(): { child: ChildProcessWithoutNullStreams; written: string[]; ended: () => boolean } {
  const stdin = new PassThrough()
  const written: string[] = []
  stdin.on('data', (chunk) => written.push(String(chunk)))
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout: new PassThrough(),
    stderr: new PassThrough()
  }) as unknown as ChildProcessWithoutNullStreams
  return { child, written, ended: () => stdin.writableEnded }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('CursorClipGuard', () => {
  it('不是 Windows 就什么都不起', () => {
    const spawnHelper = vi.fn()
    const guard = new CursorClipGuard({ platform: 'linux', spawnHelper })
    guard.warm()
    guard.watch(123)()
    expect(spawnHelper).not.toHaveBeenCalled()
  })

  it('把要盯的进程交给子进程，多次运行共用一个子进程', async () => {
    const helper = fakeHelper()
    const spawnHelper = vi.fn(() => helper.child)
    const guard = new CursorClipGuard({ platform: 'win32', spawnHelper })
    guard.warm()
    guard.watch(111)
    guard.watch(222)
    await new Promise((r) => setImmediate(r))
    expect(spawnHelper).toHaveBeenCalledTimes(1)
    expect(helper.written.join('')).toBe('watch 111\nwatch 222\n')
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

  it('子进程起不来时 Godot 照常跑', () => {
    const guard = new CursorClipGuard({
      platform: 'win32',
      spawnHelper: () => {
        throw new Error('no powershell')
      }
    })
    expect(() => guard.watch(111)()).not.toThrow()
  })
})
