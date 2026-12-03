import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'

import type { RemoteAccessState } from '@core/shared/remoteAccess'

import AppSwitch from '@renderer/components/AppSwitch.vue'

import RemoteAccess from './RemoteAccess.vue'

/**
 * 第一次打开远程控制要顺带开中转。旧实现分两次 apply：开关的结果一写回，补配对码先占了 busy，
 * 随后的开中转被挡掉，用户只得到局域网。
 */

let enabled = false
let relayEnabled = false
let pairings: RemoteAccessState['pairings'] = []

function snapshot(): RemoteAccessState {
  return {
    enabled,
    running: enabled,
    port: 17880,
    addresses: ['192.168.1.2'],
    devices: [],
    pairings,
    relay: { enabled: relayEnabled, status: 'off', customUrl: '', hasSecret: false }
  }
}

const setRelay = vi.fn(async (options: { enabled: boolean }) => {
  relayEnabled = options.enabled
  return snapshot()
})
const createPairing = vi.fn(async () => {
  pairings = [{ code: 'CODE', scope: 'operate', expiresAt: Date.now() + 600_000 }]
  return snapshot()
})

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@renderer/api/remote', () => ({
  remoteAPI: {
    state: vi.fn(async () => snapshot()),
    setEnabled: vi.fn(async (next: boolean) => {
      enabled = next
      return snapshot()
    }),
    setRelay: (options: { enabled: boolean }) => setRelay(options),
    createPairing: () => createPairing()
  }
}))

beforeEach(() => {
  enabled = false
  relayEnabled = false
  pairings = []
  setRelay.mockClear()
  createPairing.mockClear()
})

it('打开远程控制：中转和配对码都有', async () => {
  const wrapper = mount(RemoteAccess)
  await flushPromises()

  wrapper.findComponent(AppSwitch).vm.$emit('update:checked', true)
  await flushPromises()

  expect(setRelay).toHaveBeenCalledWith({ enabled: true })
  expect(relayEnabled).toBe(true)
  expect(createPairing).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})

it('关掉远程控制：中转一起关', async () => {
  enabled = true
  relayEnabled = true
  pairings = [{ code: 'CODE', scope: 'operate', expiresAt: Date.now() + 600_000 }]
  const wrapper = mount(RemoteAccess)
  await flushPromises()

  wrapper.findComponent(AppSwitch).vm.$emit('update:checked', false)
  await flushPromises()

  expect(setRelay).toHaveBeenCalledWith({ enabled: false })
  expect(relayEnabled).toBe(false)
  wrapper.unmount()
})
