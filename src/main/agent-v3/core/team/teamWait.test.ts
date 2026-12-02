import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TeamLive } from './teamLive'
import type { TeamStore } from './teamStore'
import { awaitTeamWork } from './teamWait'

function fakeTeam(): {
  team: { live: TeamLive; store: TeamStore }
  settle: () => void
  takeInbox: ReturnType<typeof vi.fn>
} {
  let pending = [{ member: '美术', startedAt: 0 }]
  let waiters: Array<() => void> = []
  const live = {
    pendingJobs: () => pending,
    nextSettle: (ms: number) =>
      new Promise<boolean>((resolve) => {
        if (pending.length === 0) return resolve(true)
        const timer = setTimeout(() => resolve(false), ms)
        waiters.push(() => {
          clearTimeout(timer)
          resolve(true)
        })
      })
  } as unknown as TeamLive
  const takeInbox = vi.fn(async () => [])
  return {
    team: { live, store: { takeInbox } as unknown as TeamStore },
    settle: () => {
      pending = []
      const list = waiters
      waiters = []
      for (const w of list) w()
    },
    takeInbox
  }
}

describe('awaitTeamWork', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('后台的活一直没交回：一直等，不定时叫醒制作人', async () => {
    const { team, settle } = fakeTeam()
    let result: unknown
    void awaitTeamWork(team).then((r) => (result = r))

    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
    expect(result).toBeUndefined()

    settle()
    await vi.advanceTimersByTimeAsync(0)
    expect(result).toEqual({ continued: true })
  })

  it('等的时候制作人队列里插进来话：马上放行，让内核去取', async () => {
    const { team } = fakeTeam()
    let news = false
    let result: unknown
    void awaitTeamWork(team, undefined, () => news).then((r) => (result = r))

    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(result).toBeUndefined()

    news = true
    await vi.advanceTimersByTimeAsync(1_000)
    expect(result).toEqual({ continued: true })
  })

  it('等的时候点停止：随中止信号结束', async () => {
    const { team } = fakeTeam()
    const live = team.live as unknown as { nextSettle: TeamLive['nextSettle'] }
    const controller = new AbortController()
    live.nextSettle = (_ms, signal) =>
      new Promise((_, reject) =>
        signal?.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
      )
    const waiting = awaitTeamWork(team, controller.signal)
    controller.abort()
    await expect(waiting).rejects.toThrow('stopped')
  })

  it('没有后台的活也没有留言：不拦', async () => {
    const { team, settle, takeInbox } = fakeTeam()
    settle()
    takeInbox.mockResolvedValueOnce([])
    expect(await awaitTeamWork(team)).toBeNull()
  })
})
