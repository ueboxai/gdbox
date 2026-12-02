import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import zhCN from '@renderer/i18n/locales/zh-CN'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import TopNav from './TopNav.vue'

const passthrough = { template: '<div><slot /><slot name="overlay" /></div>' }
const menuItem = {
  props: { disabled: Boolean },
  emits: ['click'],
  template:
    '<button class="menu-item" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>'
}

function mountTopNav(props: Record<string, unknown> = {}): ReturnType<typeof mount> {
  return mount(TopNav, {
    props,
    global: {
      stubs: {
        SessionProjectChip: true,
        AppDropdown: passthrough,
        AppMenu: passthrough,
        AppMenuItem: menuItem,
        AppMenuDivider: true
      }
    }
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
})

function seedContext(tokens: number, contextWindow = 100_000): void {
  const store = useChatSessionsStore()
  store.sessions = [
    { id: 'chat-1', title: '', createdAt: 0, updatedAt: 0 }
  ] as unknown as typeof store.sessions
  store.setContextUsage('chat-1', { tokens, contextWindow })
}

describe('TopNav', () => {
  it('「更多」是带名字的按钮', () => {
    const more = mountTopNav().get('.more-btn')
    expect(more.element.tagName).toBe('BUTTON')
    expect(more.attributes('aria-label')).toBe('更多')
    expect(more.attributes('title')).toBe('更多')
  })

  it('空对话、也没有上下文用量时不显示「更多」', () => {
    expect(mountTopNav({ empty: true }).find('.more-btn').exists()).toBe(false)
  })

  it('菜单里没有清空和导出', () => {
    const texts = mountTopNav()
      .findAll('.menu-item')
      .map((item) => item.text())
    expect(texts).toEqual([zhCN.assistant.sideQuestion.open])
  })

  it('有上下文用量时显示用量和压缩', () => {
    seedContext(8_300)
    const wrapper = mountTopNav({ chatSid: 'chat-1' })
    expect(wrapper.get('.context-head').text()).toContain('8.3k / 100k')
    expect(wrapper.get('.context-head').text()).toContain('8%')
    const texts = wrapper.findAll('.menu-item').map((item) => item.text())
    expect(texts).toContain(zhCN.assistant.topNav.compact)
    expect(wrapper.find('.more-dot').exists()).toBe(false)
  })

  it('上下文用到 80% 在「更多」上亮点', () => {
    seedContext(85_000)
    expect(mountTopNav({ chatSid: 'chat-1' }).find('.more-dot').exists()).toBe(true)
  })

  it('正在生成时压缩置灰', () => {
    seedContext(8_300)
    const compact = mountTopNav({ chatSid: 'chat-1', running: true })
      .findAll('.menu-item')
      .find((item) => item.text() === zhCN.assistant.topNav.compact)
    expect(compact?.attributes('disabled')).toBeDefined()
  })

  it('点击「侧边问一句」会发出 side-question', async () => {
    const wrapper = mountTopNav()
    const sideQuestion = wrapper
      .findAll('.menu-item')
      .find((item) => item.text() === zhCN.assistant.sideQuestion.open)

    expect(sideQuestion).toBeDefined()
    await sideQuestion!.trigger('click')
    expect(wrapper.emitted('side-question')).toHaveLength(1)
  })

  it('把 chatSid 透传给 SessionProjectChip', () => {
    const chipStub = {
      name: 'SessionProjectChip',
      props: { chatSid: { type: String, default: '' } },
      template: '<div />'
    }
    const wrapper = mount(TopNav, {
      props: { chatSid: 'chat-7' },
      global: {
        stubs: {
          SessionProjectChip: chipStub,
          AppDropdown: passthrough,
          AppMenu: passthrough,
          AppMenuItem: menuItem,
          AppMenuDivider: true
        }
      }
    })

    expect(wrapper.findComponent(chipStub).props('chatSid')).toBe('chat-7')
  })
})
