import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'

import { describe, expect, it, vi } from 'vitest'

import { HeldInput, virtualKey } from './heldInput'

/** 假的助手进程：记下收到的行，由测试决定回什么 */
function fakeHelper(): {
  child: ChildProcessWithoutNullStreams
  received: string[]
  reply: (line: string) => void
  die: () => void
} {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    kill: vi.fn()
  }) as unknown as ChildProcessWithoutNullStreams
  const received: string[] = []
  stdin.on('data', (chunk: Buffer) => received.push(...chunk.toString().trim().split('\n')))
  queueMicrotask(() => stdout.write('ready\n'))
  return {
    child,
    received,
    reply: (line) => stdout.write(`${line}\n`),
    die: () => child.emit('exit', 1)
  }
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5))

describe('按住输入助手', () => {
  it('键名认得常用键，方向键带扩展标记', () => {
    expect(virtualKey('W')).toEqual({ vk: 0x57, extended: false })
    expect(virtualKey('up')).toEqual({ vk: 0x26, extended: true })
    expect(virtualKey('f12')).toEqual({ vk: 0x7b, extended: false })
    expect(virtualKey('jump')).toBeUndefined()
  })

  it('按住：发一行命令，收回结果', async () => {
    const helper = fakeHelper()
    const input = new HeldInput({ releaseKeys: vi.fn(), spawnHelper: () => helper.child })
    const pending = input.hold(42, [virtualKey('w')!], ['left'], 1500)
    await tick()
    expect(helper.received).toEqual(['1\thold\t42\t87:0\tleft\t1500'])
    helper.reply('1\tdone\t1503\t\t0\t0\t0')
    await expect(pending).resolves.toEqual({ elapsedMs: 1503, releaseFailures: 0 })
  })

  it('叫停时发取消，助手松开后如实返回', async () => {
    const helper = fakeHelper()
    const input = new HeldInput({ releaseKeys: vi.fn(), spawnHelper: () => helper.child })
    const controller = new AbortController()
    const pending = input.hold(42, [virtualKey('w')!], [], 3000, controller.signal)
    await tick()
    controller.abort()
    await tick()
    expect(helper.received[1]).toBe('1\tcancel')
    helper.reply('1\tdone\t200\tcancelled\t0\t0\t0')
    await expect(pending).resolves.toMatchObject({ interrupted: 'cancelled' })
  })

  it('助手死在按住的半路：补发抬起，这次报错，下次重起', async () => {
    const first = fakeHelper()
    const second = fakeHelper()
    const spawnHelper = vi.fn().mockReturnValueOnce(first.child).mockReturnValueOnce(second.child)
    const releaseKeys = vi.fn()
    const input = new HeldInput({ releaseKeys, spawnHelper })
    const pending = input.hold(42, [virtualKey('w')!, virtualKey('space')!], [], 3000)
    await tick()
    first.die()
    await expect(pending).rejects.toMatchObject({ code: 'helper_failed' })
    expect(releaseKeys).toHaveBeenCalledWith([0x57, 0x20])

    const next = input.moveRelative(42, 10, 0, 0)
    await tick()
    second.reply('2\tdone\t0\t\t0\t10\t0')
    await expect(next).resolves.toMatchObject({ moved: { dx: 10, dy: 0 } })
    expect(spawnHelper).toHaveBeenCalledTimes(2)
  })
})
