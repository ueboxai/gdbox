/**
 * 点「修改」之后按下的组合键必须真的录进去。
 *
 * 「修改」点完会被「取消」换掉，焦点随之落回 body。监听挂在表格行上时一个键都收不到，
 * 所有快捷键都改不了 —— 所以这里从 body 派发按键，不从行里派发。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import zhCN from '@renderer/i18n/locales/zh-CN'
import ProfileShortcuts from './ProfileShortcuts.vue'

const invoke = vi.fn()
let wrapper: VueWrapper | null = null

const row = {
  id: 1,
  action_key: 'voice.spotlight_dictate',
  accelerator: 'Alt+Q',
  type: 'global',
  enabled: true,
  description: '语音输入',
  is_locked: false,
  updated_at: ''
}

async function mountPanel(): Promise<VueWrapper> {
  const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhCN } })
  wrapper = mount(ProfileShortcuts, { attachTo: document.body, global: { plugins: [i18n] } })
  await flushPromises()
  return wrapper
}

function buttonOf(panel: VueWrapper, label: string): ReturnType<VueWrapper['findAll']>[number] {
  const found = panel.findAll('.shortcut-record button').find((b) => b.text() === label)
  if (!found) throw new Error(`没有「${label}」按钮`)
  return found
}

function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  document.body.dispatchEvent(event)
  return event
}

const updates = (): unknown[][] => invoke.mock.calls.filter((c) => c[0] === 'db:shortcut:update')

beforeEach(() => {
  setActivePinia(createPinia())
  invoke.mockReset()
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'db:shortcut:getAll') return { success: true, data: [{ ...row }] }
    if (channel === 'db:shortcut:getRegistrationStatus') return { success: true, data: [] }
    return { success: true, data: true }
  })
  vi.stubGlobal('electron', { ipcRenderer: { invoke } })
  vi.stubGlobal('api', { platform: 'win32' })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
})

describe('ProfileShortcuts 录制', () => {
  it('点「修改」后焦点不在行里，按下的组合键照样保存', async () => {
    const panel = await mountPanel()
    const change = buttonOf(panel, '修改')
    ;(change.element as HTMLElement).focus()
    await change.trigger('click')
    expect(document.activeElement).toBe(document.body)

    const event = press({ key: 'j', ctrlKey: true, altKey: true })
    await flushPromises()

    expect(event.defaultPrevented).toBe(true)
    expect(updates()).toEqual([
      ['db:shortcut:update', 'voice.spotlight_dictate', { accelerator: 'CommandOrControl+Alt+J' }]
    ])
    expect(panel.find('.recording-cell').exists()).toBe(false)
    expect(panel.find('.shortcut-keys').text()).toContain('J')
  })

  it('没在录制、按 Esc 取消之后、离开页面之后，都不截按键', async () => {
    const panel = await mountPanel()
    expect(press({ key: 'j', ctrlKey: true }).defaultPrevented).toBe(false)

    await buttonOf(panel, '修改').trigger('click')
    press({ key: 'Escape' })
    await flushPromises()
    expect(panel.find('.recording-cell').exists()).toBe(false)
    expect(press({ key: 'j', ctrlKey: true }).defaultPrevented).toBe(false)

    await buttonOf(panel, '修改').trigger('click')
    panel.unmount()
    wrapper = null
    expect(press({ key: 'j', ctrlKey: true }).defaultPrevented).toBe(false)
    expect(updates()).toHaveLength(0)
  })

  it.each(['pointerdown', 'focusin'])('录制时 %s 落到别处：不再截按键', async (type) => {
    const panel = await mountPanel()
    const search = document.body.appendChild(document.createElement('input'))
    await buttonOf(panel, '修改').trigger('click')
    // 点在自己这一行里不算离开
    panel.get('.recording-cell').element.dispatchEvent(new Event(type, { bubbles: true }))
    await flushPromises()
    expect(panel.find('.recording-cell').exists()).toBe(true)

    search.dispatchEvent(new Event(type, { bubbles: true }))
    await flushPromises()
    search.remove()
    expect(panel.find('.recording-cell').exists()).toBe(false)
    expect(press({ key: 'j', ctrlKey: true }).defaultPrevented).toBe(false)
    expect(updates()).toHaveLength(0)
  })

  it('全局热键不收复制粘贴这类编辑键，说明原因后接着录', async () => {
    const panel = await mountPanel()
    await buttonOf(panel, '修改').trigger('click')
    press({ key: 'v', ctrlKey: true })
    await flushPromises()
    expect(panel.get('.recording-error').text()).toBe(zhCN.profile.shortcuts.editingKey)
    expect(updates()).toHaveLength(0)
  })
})
