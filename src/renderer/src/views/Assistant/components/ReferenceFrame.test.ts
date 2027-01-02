import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { FrameCommand, FrameState, ReferencePlayer } from '@core/shared/referencePlayback'
import ReferenceFrame from './ReferenceFrame.vue'

const player = vi.hoisted(() => ({
  muted: true,
  commands: [] as (boolean | undefined)[],
  busy: false,
  delayed: undefined as Promise<null> | undefined,
  done: [] as string[]
}))
vi.mock('@renderer/api/agentV3', () => ({
  agentV3API: {
    referencePlayer: async ({ muted, action, time }: FrameCommand): Promise<FrameState | null> => {
      if (action === 'seek' && player.delayed) {
        const pending = player.delayed
        player.delayed = undefined
        return pending
      }
      if (player.busy) return null
      if (action !== 'read') player.done.push(action + (time === undefined ? '' : ' ' + time))
      player.commands.push(muted)
      if (muted !== undefined) player.muted = muted
      return {
        currentTime: 1,
        duration: 10,
        paused: false,
        ended: false,
        seeking: false,
        readyState: 4,
        muted: player.muted
      }
    }
  }
}))
beforeEach(() => {
  vi.useFakeTimers()
  player.muted = true
  player.commands = []
  player.busy = false
  player.delayed = undefined
  player.done = []
})
afterEach(() => vi.useRealTimers())

it('旧跳转晚到的失败不重试覆盖已经成功的新跳转', async () => {
  const wrapper = mount(ReferenceFrame, { props: { url: 'about:blank', title: '' } })
  await vi.advanceTimersByTimeAsync(170)
  const [control] = wrapper.emitted<[ReferencePlayer]>('ready')![0]
  let finish!: (reply: null) => void
  player.delayed = new Promise((resolve) => (finish = resolve))
  control.currentTime = 2
  await vi.advanceTimersByTimeAsync(40)
  control.currentTime = 7
  await vi.advanceTimersByTimeAsync(40)
  finish(null)
  await vi.advanceTimersByTimeAsync(500)
  expect(player.done).toEqual(['seek 7'])
  wrapper.unmount()
})

it('声音只在要改时下发一次，用户在播放器里改了就听用户的', async () => {
  const wrapper = mount(ReferenceFrame, {
    props: {
      url: 'about:blank',
      title: '',
      muted: false,
      'onUpdate:muted': (muted: boolean) => wrapper.setProps({ muted })
    }
  })
  await vi.advanceTimersByTimeAsync(600)
  expect(player.muted).toBe(false)
  expect(player.commands.filter((muted) => muted !== undefined)).toEqual([false])

  player.muted = true
  await vi.advanceTimersByTimeAsync(600)
  expect(wrapper.props('muted')).toBe(true)
  player.muted = false
  await vi.advanceTimersByTimeAsync(600)
  expect(wrapper.props('muted')).toBe(false)
  expect(player.muted).toBe(false)

  // 进入对比：外面要求静音，照做
  await wrapper.setProps({ muted: true })
  await vi.advanceTimersByTimeAsync(600)
  expect(player.muted).toBe(true)
  wrapper.unmount()
})

it('正在换片源时拖进度、暂停，等播放器有回应了再执行；一直没回应才算坏', async () => {
  const wrapper = mount(ReferenceFrame, { props: { url: 'about:blank', title: '' } })
  await vi.advanceTimersByTimeAsync(600)
  const [control] = wrapper.emitted<[ReferencePlayer]>('ready')![0]
  player.busy = true
  control.currentTime = 4
  await vi.advanceTimersByTimeAsync(300)
  control.pause()
  await vi.advanceTimersByTimeAsync(200)
  expect(wrapper.emitted('failed')).toBeUndefined()
  player.busy = false
  await vi.advanceTimersByTimeAsync(600)
  expect(player.done).toEqual(['pause 4'])

  player.busy = true
  control.pause()
  await vi.advanceTimersByTimeAsync(200)
  await control.play().catch(() => undefined)
  player.busy = false
  await vi.advanceTimersByTimeAsync(600)
  expect(player.done).toEqual(['pause 4'])

  player.busy = true
  await vi.advanceTimersByTimeAsync(6000)
  expect(wrapper.emitted('failed')).toHaveLength(1)
  wrapper.unmount()
})
