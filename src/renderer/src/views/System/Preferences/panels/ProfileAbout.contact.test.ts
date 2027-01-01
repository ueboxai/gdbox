import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { message } from '@renderer/utils/messageManager'
import ProfileAbout from './ProfileAbout.vue'

vi.mock('@renderer/utils/messageManager', () => ({
  message: { success: vi.fn(), error: vi.fn(), info: vi.fn() }
}))

const writeText = vi.fn()

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
  window.api = {
    system: { getInfo: vi.fn().mockResolvedValue({ appVersion: '1.0.0' }) }
  } as unknown as typeof window.api
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function mountAbout(): ReturnType<typeof mount> {
  return mount(ProfileAbout, {
    global: { plugins: [createPinia()], mocks: { $t: (key: string) => key } }
  })
}

function clickButton(wrapper: ReturnType<typeof mount>, text: string): Promise<void> {
  const button = wrapper.findAll('button').find((item) => item.text() === text)
  if (!button) throw new Error(`找不到按钮：${text}`)
  return button.trigger('click')
}

it('copies the contact email', async () => {
  const wrapper = mountAbout()
  await clickButton(wrapper, 'admin@uebox.ai')
  await flushPromises()
  expect(writeText).toHaveBeenCalledWith('admin@uebox.ai')
  expect(message.success).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})

it('reports a failed copy', async () => {
  writeText.mockRejectedValue(new Error('denied'))
  const wrapper = mountAbout()
  await clickButton(wrapper, 'admin@uebox.ai')
  await flushPromises()
  expect(message.success).not.toHaveBeenCalled()
  expect(message.error).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})

it('opens the issue chooser', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const wrapper = mountAbout()
  await clickButton(wrapper, 'profile.about.reportIssue')
  expect(open).toHaveBeenCalledWith('https://github.com/ueboxai/uebox/issues/new/choose', '_blank')
  wrapper.unmount()
})
