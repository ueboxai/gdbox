import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import i18n from '@renderer/i18n'
import { parseAssetQuery, type DiscoveryStatus } from '@core/shared/assetDiscovery'
import type { VisualPackStatus } from '@core/shared/visualPack'

const mocks = vi.hoisted(() => ({
  api: { status: vi.fn(), visualPack: vi.fn(), onVisualPackChanged: vi.fn() },
  confirm: vi.fn(),
  info: vi.fn()
}))
vi.mock('@renderer/api/assetDiscovery', () => ({
  discoveryAPI: mocks.api,
  discoveryError: (error: unknown) => `assetDiscovery.${String(error)}`
}))
vi.mock('@renderer/utils/messageManager', () => ({ message: { info: mocks.info } }))
vi.mock('@renderer/utils/dialog', () => ({ confirmDialog: mocks.confirm }))

import AssetDiscoveryBar from './AssetDiscoveryBar.vue'

const GB = 1024 ** 3
const index = (extra: Partial<DiscoveryStatus> = {}): DiscoveryStatus => ({
  pending: 0,
  measured: 0,
  images: 0,
  missing: 0,
  running: false,
  paused: false,
  visual: false,
  installed: false,
  ...extra
})
const pack = (extra: Partial<VisualPackStatus> = {}): VisualPackStatus => ({
  state: 'missing',
  totalBytes: 2 * GB,
  receivedBytes: 0,
  ...extra
})

let push: (status: VisualPackStatus) => void
async function open(
  status: DiscoveryStatus,
  packed: VisualPackStatus
): Promise<ReturnType<typeof mount>> {
  mocks.api.status.mockResolvedValue(status)
  mocks.api.visualPack.mockResolvedValue(packed)
  const wrapper = mount(AssetDiscoveryBar, {
    props: { vault: 'v', keyword: '', reference: '', summary: '' },
    global: {
      plugins: [i18n],
      stubs: { AppModal: { props: ['open'], template: '<div :data-open="open"><slot /></div>' } }
    }
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.api.onVisualPackChanged.mockImplementation((handler) => {
    push = handler
    return () => undefined
  })
})

it('点第二个同名的上限只删长度，之后再删宽度下限仍按宽度搜索', async () => {
  const wrapper = await open(index(), pack())
  await wrapper.setProps({ keyword: '宽度大于1米，小于2米，长度大于1米，小于2米的门' })
  const limits = wrapper.findAll('button').filter((button) => button.text() === '小于2米')
  expect(limits).toHaveLength(2)
  await limits[1].trigger('click')
  const [first] = wrapper.emitted('remove')![0] as [string]
  expect(parseAssetQuery(first).constraints).toMatchObject([
    { field: 'xCm', op: '>' },
    { field: 'xCm', op: '<' },
    { field: 'yCm', op: '>' }
  ])
  await wrapper.setProps({ keyword: first })
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '宽度大于1米')!
    .trigger('click')
  const [second] = wrapper.emitted('remove')![1] as [string]
  expect(parseAssetQuery(second).constraints).toMatchObject([
    { field: 'xCm', op: '<' },
    { field: 'yCm', op: '>' }
  ])
  wrapper.unmount()
})

describe('图文搜索一键安装', () => {
  it('没装时写明大小，点了弹窗就关、在后台下，装好后刷新索引', async () => {
    const wrapper = await open(index(), pack())
    await wrapper.get('.right button').trigger('click')
    expect(wrapper.find('[data-open="true"]').exists()).toBe(true)
    const button = wrapper.get('[data-testid="visual-install"]')
    expect(button.text()).toContain('2 GB')
    mocks.api.visualPack.mockResolvedValue(pack({ state: 'downloading', canSwitch: true }))
    await button.trigger('click')
    expect(mocks.api.visualPack).toHaveBeenLastCalledWith('v', 'install')

    expect(wrapper.find('[data-open="true"]').exists()).toBe(false)
    expect(mocks.info).toHaveBeenCalledOnce()

    push(pack({ state: 'downloading', receivedBytes: GB }))
    await flushPromises()
    expect(wrapper.get('.right').text()).toContain('50%')

    mocks.api.status.mockResolvedValue(index({ installed: true, visual: true, images: 3 }))
    push(pack({ state: 'ready', receivedBytes: 2 * GB }))
    await flushPromises()
    expect(wrapper.emitted('installed')).toHaveLength(1)
    expect(wrapper.find('[data-testid="visual-install"]').exists()).toBe(false)
    expect(wrapper.text()).toContain(i18n.global.t('assetDiscovery.imageCount', { n: 3 }))
  })

  it('上次没下完的写剩下多少，失败了说原因', async () => {
    const wrapper = await open(index(), pack({ receivedBytes: GB, error: 'network' }))
    expect(wrapper.get('[data-testid="visual-install"]').text()).toContain('1 GB')
    expect(wrapper.text()).toContain(i18n.global.t('assetDiscovery.installError.network'))
  })

  it('没有安装包可下，或者已经用脚本装过，都不出现安装按钮', async () => {
    const none = await open(index(), pack({ state: 'unsupported' }))
    expect(none.find('[data-testid="visual-install"]').exists()).toBe(false)
    const scripted = await open(index({ installed: true }), pack())
    expect(scripted.find('[data-testid="visual-install"]').exists()).toBe(false)
  })

  it('取消下载后留下的文件可以删掉，没有就不出现', async () => {
    const empty = await open(index(), pack())
    expect(empty.find('[data-testid="visual-discard"]').exists()).toBe(false)
    const wrapper = await open(index(), pack({ receivedBytes: GB }))
    await wrapper.get('[data-testid="visual-discard"]').trigger('click')
    expect(mocks.api.visualPack).not.toHaveBeenCalledWith('v', 'remove')
    await mocks.confirm.mock.calls[0][0].onOk()
    expect(mocks.api.visualPack).toHaveBeenLastCalledWith('v', 'remove')
  })

  it('卸载前要确认', async () => {
    const wrapper = await open(index({ installed: true, visual: true }), pack({ state: 'ready' }))
    await wrapper.get('[data-testid="visual-uninstall"]').trigger('click')
    expect(mocks.api.visualPack).not.toHaveBeenCalledWith('v', 'remove')
    await mocks.confirm.mock.calls[0][0].onOk()
    expect(mocks.api.visualPack).toHaveBeenLastCalledWith('v', 'remove')
  })
})
