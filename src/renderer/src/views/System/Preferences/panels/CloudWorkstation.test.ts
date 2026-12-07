import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'

import type { WorkstationState } from '@core/shared/workstation'
import { workstationAPI } from '@renderer/api/workstation'
import { confirmDialog } from '@renderer/utils/dialog'
import CloudWorkstation from './CloudWorkstation.vue'

vi.mock('@renderer/api/workstation', () => ({
  workstationAPI: {
    state: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    setPermission: vi.fn(),
    remove: vi.fn(),
    revokeDevice: vi.fn()
  }
}))
vi.mock('@renderer/utils/dialog', () => ({ confirmDialog: vi.fn() }))
vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, te: (key: string) => key.endsWith('.badInvite') })
}))

const offline: WorkstationState = {
  connected: false,
  serverUrl: '',
  deviceName: '',
  workstations: [],
  devices: []
}

const online: WorkstationState = {
  connected: true,
  serverUrl: 'https://ws.example.com',
  deviceName: 'pc',
  workstations: [
    {
      id: 'w1',
      name: '跳跃小游戏',
      permission: 'yolo',
      archived: false,
      state: 'running',
      created: 1
    }
  ],
  devices: [
    { id: 'd1', name: 'pc', current: true, seen: 1 },
    { id: 'd2', name: 'phone', current: false, seen: 1 }
  ]
}

function mountPanel(): VueWrapper {
  return mount(CloudWorkstation, { global: { stubs: { 'a-select': true } } })
}

it('connects with an address and invite, and shows why it failed', async () => {
  vi.mocked(workstationAPI.state).mockResolvedValue(offline)
  vi.mocked(workstationAPI.connect).mockResolvedValueOnce({ ...offline, error: 'badInvite' })
  const panel = mountPanel()
  await flushPromises()
  const button = panel.get('.app-button')
  expect(button.attributes('disabled')).toBeDefined()
  await panel.get('#workstation-server').setValue('https://ws.example.com')
  await panel.get('#workstation-invite').setValue('code-123')
  await button.trigger('click')
  await flushPromises()
  expect(workstationAPI.connect).toHaveBeenCalledWith('https://ws.example.com', 'code-123')
  expect(panel.text()).toContain('profile.workstation.errors.badInvite')

  vi.mocked(workstationAPI.connect).mockResolvedValueOnce(online)
  await panel.get('.app-button').trigger('click')
  await flushPromises()
  expect(panel.text()).toContain('https://ws.example.com')
  expect(panel.text()).toContain('跳跃小游戏')
  expect(panel.text()).toContain('运行中')
  expect(panel.text()).toContain('这个工作台不会请求批准')
  panel.unmount()
})

it('only offers revoke for other devices, and confirms before deleting a workstation', async () => {
  vi.mocked(workstationAPI.state).mockResolvedValue(online)
  vi.mocked(workstationAPI.revokeDevice).mockResolvedValue(online)
  const panel = mountPanel()
  await flushPromises()
  const labels = panel.findAll('.app-button').map((b) => b.text())
  expect(labels.filter((l) => l === '吊销')).toHaveLength(1)
  await panel
    .findAll('.app-button')
    .find((b) => b.text() === '吊销')!
    .trigger('click')
  expect(workstationAPI.revokeDevice).toHaveBeenCalledWith('d2')
  await flushPromises()
  await panel
    .findAll('.app-button')
    .find((b) => b.text() === '删除')!
    .trigger('click')
  expect(workstationAPI.remove).not.toHaveBeenCalled()
  expect(confirmDialog).toHaveBeenCalledWith(expect.objectContaining({ focusCancel: true }))
  panel.unmount()
})
