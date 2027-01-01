import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import i18n from '@renderer/i18n'
import type { VisualPackStatus } from '@core/shared/visualPack'

const mocks = vi.hoisted(() => ({
  api: { visualPack: vi.fn(), onVisualPackChanged: vi.fn() },
  message: { success: vi.fn(), error: vi.fn() }
}))
vi.mock('@renderer/api/assetDiscovery', () => ({ discoveryAPI: mocks.api }))
vi.mock('@renderer/utils/messageManager', () => ({ message: mocks.message }))

import VisualPackRow from './VisualPackRow.vue'

const t = i18n.global.t
const GB = 1024 ** 3
const pack = (extra: Partial<VisualPackStatus> = {}): VisualPackStatus => ({
  state: 'missing',
  totalBytes: 2 * GB,
  receivedBytes: 0,
  ...extra
})

let push: (status: VisualPackStatus) => void
async function show(status: VisualPackStatus): Promise<ReturnType<typeof mount>> {
  mocks.api.visualPack.mockResolvedValue(status)
  const wrapper = mount(VisualPackRow, {
    global: {
      plugins: [i18n],
      stubs: { AppDropdown: { template: '<div><slot /><slot name="overlay" /></div>' } }
    }
  })
  await flushPromises()
  return wrapper
}
const items = (wrapper: ReturnType<typeof mount>): string[] =>
  wrapper.findAll('[role="menuitem"]').map((item) => item.text())

beforeEach(() => {
  vi.clearAllMocks()
  mocks.api.onVisualPackChanged.mockImplementation((handler) => {
    push = handler
    return () => undefined
  })
})

describe('侧边栏底部的图文搜索下载', () => {
  it('没在装就不出现，哪怕有没下完的', async () => {
    const wrapper = await show(pack({ receivedBytes: GB }))
    expect(wrapper.find('[data-testid="visual-pack-row"]').exists()).toBe(false)
  })

  it('下载时报进度，点开能看速度、换线路、取消；装好提示一次并消失', async () => {
    const downloading = pack({
      state: 'downloading',
      receivedBytes: GB,
      speed: 1024 * 1024,
      canSwitch: true
    })
    const wrapper = await show(downloading)
    expect(wrapper.get('[data-testid="visual-pack-row"]').text()).toContain('50%')
    expect(wrapper.text()).toContain('1 GB / 2 GB · 1 MB/s')
    expect(items(wrapper)).toEqual([
      t('assetDiscovery.switchSource'),
      t('assetDiscovery.cancelDownload')
    ])
    await wrapper.findAll('[role="menuitem"]')[0].trigger('click')
    expect(mocks.api.visualPack).toHaveBeenLastCalledWith('', 'switch')

    push(pack({ state: 'installing', receivedBytes: 2 * GB }))
    await flushPromises()
    expect(items(wrapper)).toEqual([])
    push(pack({ state: 'ready', receivedBytes: 2 * GB }))
    await flushPromises()
    expect(mocks.message.success).toHaveBeenCalledOnce()
    expect(wrapper.find('[data-testid="visual-pack-row"]').exists()).toBe(false)
  })

  it('失败了留在那里说明原因，可以继续下或关掉', async () => {
    const wrapper = await show(pack({ state: 'downloading' }))
    push(pack({ error: 'network', receivedBytes: GB }))
    await flushPromises()
    expect(mocks.message.error).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain(t('assetDiscovery.installError.network'))
    expect(items(wrapper)).toEqual([
      t('assetDiscovery.resumeDownload'),
      t('assetDiscovery.dismiss')
    ])
  })

  it('自己取消的不算失败，也不提示', async () => {
    const wrapper = await show(pack({ state: 'downloading' }))
    push(pack({ receivedBytes: GB }))
    await flushPromises()
    expect(mocks.message.error).not.toHaveBeenCalled()
    expect(mocks.message.success).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="visual-pack-row"]').exists()).toBe(false)
  })
})
