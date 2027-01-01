import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Welcome from './Welcome.vue'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import { skyOpen } from './composables/voiceAssistant'
import {
  installObserverStubs,
  installWindowApiStub
} from '../../../../../tests/utils/componentMount'

/**
 * Welcome 的事件 / prop 连线断言：挂起来看编译后的监听器和 props，不再读源码。
 *
 * `tsconfig.web.json` 没开 `strictTemplates`，监听一个子组件没声明的事件、prop
 * 改名漏一边，类型检查都看不见 —— 这里断言的是解析后的函数和值，脚本里把处理
 * 函数改名、模板忘了跟着改，当场红。
 */

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {}, params: {}, path: '/', fullPath: '/', name: undefined, meta: {} }),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    currentRoute: { value: { path: '/', query: {} } }
  })
}))

const voice = vi.hoisted(() => ({
  launchSky: vi.fn(),
  startVoiceIn: vi.fn(),
  sendText: vi.fn(),
  active: { value: false }
}))

vi.mock('./composables/voiceAssistant', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./composables/voiceAssistant')>()
  return {
    ...actual,
    launchSky: voice.launchSky,
    startVoiceIn: voice.startVoiceIn,
    voiceChatSid: () => 'chat-1',
    useVoiceAssistant: () => ({
      ...actual.useVoiceAssistant(),
      active: voice.active,
      sendText: voice.sendText
    })
  }
})

const stubs = {
  // Welcome 的 watcher / onMounted 会调 chatLogRef 上的这些方法，桩必须 expose，
  // 缺一个挂在挂载期就抛「xxx is not a function」
  ChatLog: {
    name: 'ChatLog',
    setup(_props: unknown, { expose }: { expose: (exposed: object) => void }) {
      expose({
        getScrollElement: () => null,
        scrollToBottom: () => {},
        stopAutoScroll: () => {},
        isNearBottom: () => true,
        captureScrollAnchor: () => null,
        restoreScrollAnchor: () => false
      })
      return () => null
    }
  },
  TopNav: {
    name: 'TopNav',
    props: { chatSid: String },
    template: '<div />'
  },
  SessionProjectChip: {
    name: 'SessionProjectChip',
    props: { chatSid: String },
    template: '<div />'
  },
  AgentBrowserPane: {
    name: 'AgentBrowserPane',
    props: { sessionId: String },
    template: '<div />'
  },
  BrandSphere: true,
  VoiceOrb: true,
  InputComposer: true,
  SuggestionCards: true,
  FileReviewPane: true,
  TeamBoardPanel: true,
  AppButton: true
}

function mountWelcome(props: { forceChatView?: boolean } = {}): ReturnType<typeof mount> {
  return mount(Welcome, {
    props: { chatSid: 'chat-1', ...props },
    global: { stubs }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  voice.active.value = false
  skyOpen.value = false
  installWindowApiStub()
  installObserverStubs()
})

describe('Welcome 事件连线', () => {
  it('<ChatLog> 的 branch 接到处理函数', () => {
    // ChatLog 只在对话态渲染
    const chatLog = mountWelcome({ forceChatView: true }).findComponent({ name: 'ChatLog' })
    expect(chatLog.exists()).toBe(true)
    expect(typeof chatLog.vm.$attrs.onBranch).toBe('function')
  })

  // 侧边提问原来在顶栏「⋯」菜单里，现在在活动面板的上下文块里（GDBox 没有清空上下文）
  it('<ActivityPanel> 的 side-question 接到处理函数', () => {
    const panel = mountWelcome({ forceChatView: true }).findComponent({ name: 'ActivityPanel' })
    expect(panel.exists()).toBe(true)
    // 面板声明了这两个 emits，监听器不进 $attrs，从 vnode 上取
    const listeners = panel.vm.$.vnode.props ?? {}
    expect(typeof listeners.onSideQuestion).toBe('function')
  })

  it('欢迎页没有活动面板，顶栏也不给开关', () => {
    const wrapper = mountWelcome()
    expect(wrapper.findComponent({ name: 'ActivityPanel' }).exists()).toBe(false)
    const topNav = wrapper.findComponent({ name: 'TopNav' })
    expect(topNav.vm.$.vnode.props?.['show-activity-toggle']).toBe(false)
  })
})

describe('Welcome prop 连线', () => {
  it('<TopNav> 与 <SessionProjectChip> 的对话 id 走 chatSid', () => {
    // SessionProjectChip 在 hero 区（v-if="!conversationMode"），这次不压 forceChatView
    const wrapper = mountWelcome()
    const topNav = wrapper.findComponent({ name: 'TopNav' })
    const chip = wrapper.findComponent({ name: 'SessionProjectChip' })

    expect(topNav.props('chatSid')).toBe('chat-1')
    expect(chip.exists()).toBe(true)
    expect(chip.props('chatSid')).toBe('chat-1')
    expect(topNav.vm.$attrs.sessionId).toBeUndefined()
    expect(chip.vm.$attrs.sessionId).toBeUndefined()
  })

  it('<AgentBrowserPane> 的 sessionId 指内核会话，保持原名', () => {
    // AgentBrowserPane 只在有浏览器/审查上下文时渲染：browserSessionId 来自
    // chatStore.getAgentSessionId(sid)，播种一条挂了内核会话的对话
    const chatStore = useChatSessionsStore()
    chatStore.sessions = [
      {
        id: 'chat-1',
        title: '对话',
        createdAt: 1,
        updatedAt: 1,
        agentSessionId: 'engine-9'
      }
    ]

    const pane = mountWelcome().findComponent({ name: 'AgentBrowserPane' })
    expect(pane.exists()).toBe(true)
    expect(pane.props('sessionId')).toBe('engine-9')
  })
})

describe('Welcome 语音', () => {
  it('主窗口点球体打开 Sky；独立对话窗口没有 Sky，点了就在这条对话里通话', async () => {
    await mountWelcome().get('.hero-sphere-button').trigger('click')
    expect(voice.launchSky).toHaveBeenCalledWith('chat-1', undefined)
    expect(voice.startVoiceIn).not.toHaveBeenCalled()

    voice.launchSky.mockClear()
    window.location.hash = '#/chat-window?sid=chat-1'
    try {
      await mountWelcome().get('.hero-sphere-button').trigger('click')
    } finally {
      window.location.hash = ''
    }
    expect(voice.startVoiceIn).toHaveBeenCalledWith('chat-1')
    expect(voice.launchSky).not.toHaveBeenCalled()
  })

  it('普通通话时打的字归语音；Sky 开着时照常发进对话', async () => {
    voice.active.value = true
    const send = async (content: string): Promise<void> => {
      const composer = mountWelcome().findComponent({ name: 'InputComposer' })
      ;(composer.vm.$.vnode.props?.onSend as (payload: object) => void)({ content, images: [] })
      await flushPromises()
    }
    await send('对语音说的')
    expect(voice.sendText).toHaveBeenCalledWith('对语音说的')

    voice.sendText.mockClear()
    skyOpen.value = true
    await send('记进对话的')
    expect(voice.sendText).not.toHaveBeenCalled()
    expect(
      useChatMessagesStore()
        .getMessages('chat-1')
        .some((item) => item.role === 'user' && item.content === '记进对话的')
    ).toBe(true)
  })
})
