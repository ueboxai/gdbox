import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import i18n from '@renderer/i18n'
import type { BuiltinSttStatus } from '@core/shared/builtinStt'

const mocks = vi.hoisted(() => ({
  api: {
    status: vi.fn(),
    download: vi.fn(),
    cancel: vi.fn(),
    useFolder: vi.fn(),
    remove: vi.fn(),
    onChanged: vi.fn()
  },
  confirm: vi.fn(),
  warning: vi.fn()
}))
vi.mock('@renderer/api/builtinStt', () => ({ builtinSttAPI: mocks.api }))
vi.mock('@renderer/utils/dialog', () => ({ confirmDialog: mocks.confirm }))
vi.mock('@renderer/utils/messageManager', () => ({ message: { warning: mocks.warning } }))

import BuiltinSttModels from './BuiltinSttModels.vue'

const MB = 1024 * 1024
let push: (status: BuiltinSttStatus) => void
async function show(status: BuiltinSttStatus): Promise<ReturnType<typeof mount>> {
  mocks.api.status.mockResolvedValue(status)
  const wrapper = mount(BuiltinSttModels, { global: { plugins: [i18n] } })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.api.onChanged.mockImplementation((handler) => {
    push = handler
    return () => undefined
  })
})

describe('BuiltinSttModels', () => {
  it('没下载时写明大小；下载进度实时变，下完显示就绪', async () => {
    const wrapper = await show({ state: 'missing', totalBytes: 254 * MB, receivedBytes: 0 })
    const button = wrapper.get('[data-testid="builtin-stt-download"]')
    expect(button.text()).toContain('254 MB')
    await button.trigger('click')
    expect(mocks.api.download).toHaveBeenCalledOnce()

    push({ state: 'downloading', totalBytes: 100, receivedBytes: 43 })
    await flushPromises()
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('43')
    push({ state: 'ready', totalBytes: 0, receivedBytes: 0 })
    await flushPromises()
    expect(wrapper.attributes('data-state')).toBe('ready')
  })

  it('选的文件夹里没有能用的模型，说出来，状态不变', async () => {
    const wrapper = await show({ state: 'missing', totalBytes: 1, receivedBytes: 0 })
    mocks.api.useFolder.mockResolvedValue({ ok: false, reason: 'no-model' })
    await wrapper.get('[data-testid="builtin-stt-folder"]').trigger('click')
    await flushPromises()
    expect(mocks.warning).toHaveBeenCalledOnce()
    expect(wrapper.attributes('data-state')).toBe('missing')
  })

  it('删下载的模型要确认；不再用自己的文件夹不用', async () => {
    const own = await show({ state: 'ready', totalBytes: 0, receivedBytes: 0, folder: 'D:/m' })
    await own.get('[data-testid="builtin-stt-remove"]').trigger('click')
    expect(mocks.api.remove).toHaveBeenCalledOnce()
    const downloaded = await show({ state: 'ready', totalBytes: 0, receivedBytes: 0 })
    await downloaded.get('[data-testid="builtin-stt-remove"]').trigger('click')
    expect(mocks.api.remove).toHaveBeenCalledOnce()
    expect(mocks.confirm).toHaveBeenCalledOnce()
  })

  it('加载失败时不再说「已就绪」', async () => {
    const wrapper = await show({ state: 'ready', totalBytes: 0, receivedBytes: 0, error: 'load' })
    expect(wrapper.get('[role="alert"]').text()).toBe(i18n.global.t('builtinStt.error.load'))
    expect(wrapper.find('.ready').exists()).toBe(false)
  })
})
