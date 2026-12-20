import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { PhListChecks } from '@phosphor-icons/vue'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import { useActivityPanel } from '../composables/useActivityPanel'
import TopNav from './TopNav.vue'

function mountTopNav(props: Record<string, unknown> = {}): ReturnType<typeof mount> {
  return mount(TopNav, { props, global: { stubs: { PlayGameButton: true } } })
}

function seedContext(tokens: number, contextWindow = 100_000, compactAt?: number): void {
  const store = useChatSessionsStore()
  store.sessions = [
    { id: 'chat-1', title: '', createdAt: 0, updatedAt: 0 }
  ] as unknown as typeof store.sessions
  store.setContextUsage('chat-1', { tokens, contextWindow, compactAt })
}

beforeEach(() => {
  setActivePinia(createPinia())
  // 开关状态是模块级的，每个用例从「开着」开始
  const { open } = useActivityPanel()
  open.value = true
})

describe('TopNav', () => {
  it('对话页用清单图标表示活动面板，按钮有名字和开关状态', () => {
    const wrapper = mountTopNav({ showActivityToggle: true })
    const toggle = wrapper.get('.panel-toggle')
    expect(wrapper.findComponent(PhListChecks).exists()).toBe(true)
    expect(wrapper.get('.top-nav').classes()).toContain('with-activity')
    expect(toggle.element.tagName).toBe('BUTTON')
    expect(toggle.attributes('aria-label')).toBe('活动面板')
    expect(toggle.attributes('aria-pressed')).toBe('true')
  })

  it('欢迎页不给开关', () => {
    const wrapper = mountTopNav()
    expect(wrapper.find('.panel-toggle').exists()).toBe(false)
    expect(wrapper.get('.top-nav').classes()).not.toContain('with-activity')
  })

  it('点开关收起面板，再点打开', async () => {
    const wrapper = mountTopNav({ showActivityToggle: true })
    const { open } = useActivityPanel()
    await wrapper.get('.panel-toggle').trigger('click')
    expect(open.value).toBe(false)
    await wrapper.get('.panel-toggle').trigger('click')
    expect(open.value).toBe(true)
  })

  // 原来「⋯」按钮上的那个点：面板开着时上下文块就在眼前，不用再提醒
  it('面板收起且上下文用到 80% 时，开关上亮点', async () => {
    seedContext(85_000)
    const wrapper = mountTopNav({ showActivityToggle: true, chatSid: 'chat-1' })
    expect(wrapper.find('.toggle-dot').exists()).toBe(false)
    await wrapper.get('.panel-toggle').trigger('click')
    expect(wrapper.find('.toggle-dot').exists()).toBe(true)
  })

  it('用量不高时收起也不亮点', async () => {
    seedContext(8_300)
    const wrapper = mountTopNav({ showActivityToggle: true, chatSid: 'chat-1' })
    await wrapper.get('.panel-toggle').trigger('click')
    expect(wrapper.find('.toggle-dot').exists()).toBe(false)
  })

  it('小窗口临近自动压缩线时，收起的开关也显示提醒', async () => {
    seedContext(15_000, 32_000, 16_000)
    const wrapper = mountTopNav({ showActivityToggle: true, chatSid: 'chat-1' })
    await wrapper.get('.panel-toggle').trigger('click')
    expect(wrapper.find('.toggle-dot').exists()).toBe(true)
  })

  it('顶栏不再有工程胶囊和「⋯」菜单', () => {
    const wrapper = mountTopNav({ showActivityToggle: true, chatSid: 'chat-1' })
    expect(wrapper.findComponent({ name: 'SessionProjectChip' }).exists()).toBe(false)
    expect(wrapper.find('.more-btn').exists()).toBe(false)
  })

  it('把 chatSid 透传给 PlayGameButton', () => {
    const playStub = {
      name: 'PlayGameButton',
      props: { chatSid: { type: String, default: '' } },
      template: '<div />'
    }
    const wrapper = mount(TopNav, {
      props: { chatSid: 'chat-7' },
      global: { stubs: { PlayGameButton: playStub } }
    })
    expect(wrapper.findComponent(playStub).props('chatSid')).toBe('chat-7')
  })
})
