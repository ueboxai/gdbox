import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'

import type { RemoteAccessState } from '@core/shared/remoteAccess'

import RemoteAccess from './RemoteAccess.vue'

/**
 * 「外网」那一项常驻，走不通时给出下一步，否则用户根本不知道还能在外面连。
 * 免费账号收不收由中转配置决定（RELAY_FREE），客户端不按订阅状态拦。
 */

let plan: { connected: boolean; status?: string } = { connected: false }
let relayEnabled = false
let relayStatus: RemoteAccessState['relay']['status'] | null = null

function snapshot(): RemoteAccessState {
  return {
    enabled: true,
    running: true,
    port: 17880,
    addresses: ['192.168.1.2'],
    devices: [],
    pairings: [{ code: 'CODE', scope: 'operate', expiresAt: Date.now() + 600_000 }],
    relay: {
      enabled: relayEnabled,
      status: relayStatus ?? (relayEnabled ? 'online' : 'off'),
      customUrl: '',
      hasSecret: false,
      account: {
        connected: plan.connected,
        subscribed: plan.status === 'active',
        ...(plan.status ? { manageUrl: 'https://plan.example/manage' } : {})
      }
    }
  }
}

const push = vi.fn()
const setRelay = vi.fn<(options: { enabled: boolean }) => Promise<RemoteAccessState>>(async () =>
  snapshot()
)
const openAppPage = vi.fn()

vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
vi.mock('@renderer/api/remote', () => ({
  remoteAPI: {
    state: vi.fn(async () => snapshot()),
    createPairing: vi.fn(async () => snapshot()),
    setRelay: (options: { enabled: boolean }) => setRelay(options),
    openAppPage: (url: string) => openAppPage(url)
  }
}))

beforeEach(() => {
  push.mockClear()
  setRelay.mockClear()
  openAppPage.mockClear()
  relayStatus = null
})

async function mountPanel(): Promise<VueWrapper> {
  const wrapper = mount(RemoteAccess)
  await flushPromises()
  return wrapper
}

function routeButtons(wrapper: VueWrapper): string[] {
  return wrapper.findAll('.routes button').map((b) => b.text())
}

async function click(wrapper: VueWrapper, text: string): Promise<void> {
  const target = wrapper.findAll('.routes button').find((b) => b.text() === text)
  expect(target).toBeTruthy()
  await target!.trigger('click')
}

it('没连 Box Plan：显示外网，点按钮去模型页连接', async () => {
  plan = { connected: false }
  relayEnabled = false
  const wrapper = await mountPanel()

  expect(wrapper.find('.routes').text()).toContain('外网')
  await click(wrapper, '连接 Box Plan')
  // 先把中转记成要开，连上 Box Plan 后主进程自己连
  expect(setRelay).toHaveBeenCalledWith({ enabled: true })
  expect(push).toHaveBeenCalledWith({ path: '/preferences', query: { tab: 'models' } })
  wrapper.unmount()
})

it('中转不收没订阅的账号：点按钮去购买', async () => {
  plan = { connected: true, status: 'none' }
  relayEnabled = true
  relayStatus = 'unauthorized'
  const wrapper = await mountPanel()

  await click(wrapper, '购买套餐')
  expect(openAppPage).toHaveBeenCalledWith('https://plan.example/manage')
  wrapper.unmount()
})

it('连了账号、中转关着：不论订阅与否都给开启，收不收由中转决定', async () => {
  plan = { connected: true, status: 'none' }
  relayEnabled = false
  const wrapper = await mountPanel()

  await click(wrapper, '开启')
  expect(setRelay).toHaveBeenCalledWith({ enabled: true })
  wrapper.unmount()
})

it('中转在线：外网旁边不放按钮', async () => {
  plan = { connected: true, status: 'active' }
  relayEnabled = true
  const wrapper = await mountPanel()

  expect(routeButtons(wrapper)).toHaveLength(0)
  wrapper.unmount()
})
