import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { RemoteAccessState, RemotePairing, RemoteScope } from '@core/shared/remoteAccess'

import RemoteAccess from './RemoteAccess.vue'

/**
 * 配对码快过期时要自动换新。旧实现只靠 watch 补码：过期是在轮询那一拍发现的，
 * 同一拍的状态请求先占了 busy，补码被挡掉，此后没有东西再触发，二维码一直空白。
 */

const TTL_MS = 10 * 60_000
let pairings: RemotePairing[] = []

function snapshot(): RemoteAccessState {
  return {
    enabled: true,
    running: true,
    port: 17880,
    addresses: ['192.168.1.2'],
    devices: [],
    pairings: pairings.filter((item) => item.expiresAt > Date.now()),
    relay: { enabled: false, status: 'off', customUrl: '', hasSecret: false }
  }
}

const createPairing = vi.fn(async (scope: RemoteScope) => {
  pairings.push({ code: `CODE${pairings.length}`, scope, expiresAt: Date.now() + TTL_MS })
  return snapshot()
})

vi.mock('@renderer/api/remote', () => ({
  remoteAPI: {
    state: vi.fn(async () => snapshot()),
    createPairing: (scope: RemoteScope) => createPairing(scope)
  }
}))

beforeEach(() => {
  vi.useFakeTimers()
  pairings = []
  createPairing.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

it('配对码快过期时换一张新的二维码', async () => {
  const wrapper = mount(RemoteAccess)
  await flushPromises()
  expect(createPairing).toHaveBeenCalledTimes(1)
  const first = wrapper.find('svg.qr path').attributes('d')
  expect(first).toBeTruthy()

  // 直接跳到码只剩半分钟的时刻再走几拍轮询；一拍拍走满十分钟要好几秒，全量跑时会超时
  vi.setSystemTime(Date.now() + TTL_MS - 30_000)
  await vi.advanceTimersByTimeAsync(9000)
  await flushPromises()

  expect(createPairing).toHaveBeenCalledTimes(2)
  const second = wrapper.find('svg.qr path').attributes('d')
  expect(second).toBeTruthy()
  expect(second).not.toBe(first)
  wrapper.unmount()
})
