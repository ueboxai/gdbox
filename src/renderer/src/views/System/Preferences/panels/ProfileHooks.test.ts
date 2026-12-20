/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import ProfileHooks from './ProfileHooks.vue'

const overview = vi.fn()
const openPersonal = vi.fn()
const forgetTrust = vi.fn()
const messageError = vi.fn()

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))
vi.mock('@renderer/utils/messageManager', () => ({
  message: { error: (...args: unknown[]) => messageError(...args) }
}))

function mountPanel(): ReturnType<typeof mount> {
  return mount(ProfileHooks, { global: { mocks: { $t: (key: string) => key } } })
}

beforeEach(() => {
  vi.clearAllMocks()
  ;(window as unknown as { api: unknown }).api = {
    hooks: { overview, openPersonal, forgetTrust }
  }
})

describe('设置 · Hook', () => {
  it('列出个人 hook 和写错的地方；没有工程记录就不显示工程那块', async () => {
    overview.mockResolvedValue({
      personalPath: 'C:/u/hooks.json',
      hooks: [{ event: 'PreToolUse', matcher: 'write_local_file', command: 'python p4.py' }],
      errors: ['hooks.json：不支持的事件 Foo'],
      projects: []
    })
    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.find('.hook-command').text()).toBe('python p4.py')
    expect(wrapper.find('.hook-matcher').text()).toBe('write_local_file')
    expect(wrapper.find('.hook-errors').text()).toContain('不支持的事件')
    expect(wrapper.text()).not.toContain('profile.ai.hooks.projects')
    wrapper.unmount()
  })

  it('撤销把那个工程交给主进程并从列表里拿掉', async () => {
    overview.mockResolvedValue({
      personalPath: '',
      hooks: [],
      errors: [],
      projects: [{ projectRoot: 'd:\\game', trust: 'trusted' }]
    })
    forgetTrust.mockResolvedValue({ success: true })
    const wrapper = mountPanel()
    await flushPromises()
    const reset = wrapper
      .findAll('button')
      .find((button) => button.text() === 'profile.ai.hooks.forget')
    await reset!.trigger('click')
    await flushPromises()
    expect(forgetTrust).toHaveBeenCalledWith('d:\\game')
    expect(wrapper.text()).not.toContain('d:\\game')
    wrapper.unmount()
  })

  it('打开失败要报出来，打开后重读一次', async () => {
    overview.mockResolvedValue({ personalPath: '', hooks: [], errors: [], projects: [] })
    openPersonal.mockResolvedValue({ success: false, error: 'no app' })
    const wrapper = mountPanel()
    await flushPromises()
    const open = wrapper
      .findAll('button')
      .find((button) => button.text() === 'profile.ai.hooks.openPersonal')
    await open!.trigger('click')
    await flushPromises()
    expect(messageError).toHaveBeenCalledTimes(1)
    expect(overview).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
})
