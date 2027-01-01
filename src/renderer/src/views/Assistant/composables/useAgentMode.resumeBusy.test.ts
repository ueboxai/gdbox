import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref } from 'vue'
import { mount } from '@vue/test-utils'

import { useAgentStreamStore } from '@renderer/store/modules/agentStream'
import { useAgentMode } from './useAgentMode'

/**
 * 「接着跑」的忙闸看 `isBusy`，不看 `isStreaming`。
 *
 * 界面停了、主进程还没 `released` 的空档里点续跑，主进程会拒掉；被拒后的
 * `abandon()` 会把上一轮留下的「等释放」标记一起摘掉，排队的下一条就提前出队、
 * 被顶回来丢掉。所以这个空档里根本不该发出去。
 */
const messageCalls = vi.hoisted(() => ({
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  success: vi.fn()
}))

vi.mock('@renderer/utils/messageManager', () => ({ message: messageCalls }))

const agentV3 = vi.hoisted(() => ({ continue: vi.fn(), stop: vi.fn() }))

function mountAgentMode(): ReturnType<typeof useAgentMode> {
  let api!: ReturnType<typeof useAgentMode>
  const Host = defineComponent({
    setup() {
      api = useAgentMode({
        sid: ref('chat-1'),
        messages: computed(() => []),
        chatStore: {
          getModel: vi.fn(() => undefined),
          getProject: vi.fn(() => undefined),
          getAgentSessionId: vi.fn(() => 'agent-1')
        },
        chatMsgStore: { replaceTyping: vi.fn(), getMessages: vi.fn(() => []), pushUser: vi.fn() },
        tabsStore: {},
        route: { path: '/', query: {} },
        scrollToBottomIfNeeded: vi.fn(),
        pushUser: vi.fn(),
        pushAssistantTyping: vi.fn(() => 'typing-1'),
        currentAgentProcess: ref([])
      })
      return () => h('div')
    }
  })
  mount(Host)
  return api
}

beforeEach(() => {
  window.api.agentV3 = agentV3 as unknown as typeof window.api.agentV3
  agentV3.continue.mockReset()
  agentV3.stop.mockReset()
})

describe('没有本地控制器时按会话停止', () => {
  it('报错清流后仍可再次停止，只针对原会话，释放后清除', async () => {
    const api = mountAgentMode()
    const stream = useAgentStreamStore()
    stream.initStream('chat-1', 'agent-1', 'typing-1')
    stream.markAwaitingRelease('chat-1', 'agent-1')
    stream.markStopPending('agent-1')
    stream.cleanupStream('agent-1')
    expect(stream.pendingStopFor('chat-2')).toBeUndefined()
    agentV3.stop.mockResolvedValueOnce({ success: false, drained: false })
    expect(await api.stopAgent()).toBe(false)
    expect(agentV3.stop).toHaveBeenCalledWith({ sessionId: 'agent-1', pendingOnly: true })
    expect(stream.pendingStopFor('chat-1')).toBe('agent-1')
    stream.clearAwaitingRelease('agent-1')
    expect(stream.pendingStopFor('chat-1')).toBeUndefined()
    expect(stream.isBusy('chat-1')).toBe(false)
  })

  it('停止未确认时保留原轮，确认后才清理', async () => {
    const api = mountAgentMode()
    const stream = useAgentStreamStore()
    stream.initStream('chat-1', 'agent-1', 'typing-1')
    api.currentSessionId.value = 'agent-1'
    agentV3.stop.mockResolvedValueOnce({ success: false, drained: false })
    expect(await api.stopAgent()).toBe(false)
    expect(stream.isStreaming('chat-1')).toBe(true)

    agentV3.stop.mockResolvedValueOnce({ success: true, drained: true })
    expect(await api.stopAgent()).toBe(true)
    expect(stream.isStreaming('chat-1')).toBe(false)
  })

  it('原轮的停止回执不能清掉同一会话的新一轮', async () => {
    const api = mountAgentMode()
    const stream = useAgentStreamStore()
    stream.initStream('chat-1', 'agent-1', 'typing-1')
    api.currentSessionId.value = 'agent-1'
    agentV3.stop.mockResolvedValueOnce({ success: true, drained: true })
    const stopped = api.stopAgent()
    stream.cleanupStream('agent-1')
    stream.initStream('chat-1', 'agent-1', 'typing-2')
    expect(await stopped).toBe(true)
    expect(stream.getTypingId('chat-1')).toBe('typing-2')
  })
})

describe('resumeAgent 的忙闸', () => {
  it('续跑已经报错但停止未确认，排队消息仍需等 released', async () => {
    const api = mountAgentMode()
    const stream = useAgentStreamStore()
    agentV3.continue.mockImplementationOnce(async () => {
      // 模拟错误事件先于 invoke 的返回值到达，消息已收尾、后台仍被占用。
      stream.cleanupStream('agent-1')
      return { success: false, error: '停止未确认', pendingStop: true }
    })
    await api.resumeAgent('agent-1')
    expect(stream.isBusy('chat-1')).toBe(true)
    stream.clearAwaitingRelease('agent-1')
    expect(stream.isBusy('chat-1')).toBe(false)
  })

  it('上一轮还没等到 released：不发续跑，也不摘「等释放」标记', async () => {
    const api = mountAgentMode()
    const stream = useAgentStreamStore()
    stream.markAwaitingRelease('chat-1', 'agent-1')

    await api.resumeAgent('agent-1')

    expect(agentV3.continue).not.toHaveBeenCalled()
    expect(stream.isBusy('chat-1')).toBe(true)
    expect(messageCalls.info).toHaveBeenCalledWith(expect.stringContaining('仍有一轮任务在运行'))
  })

  it('空出来了照常续跑', async () => {
    const api = mountAgentMode()
    agentV3.continue.mockResolvedValue({ success: true })

    await api.resumeAgent('agent-1')

    expect(agentV3.continue).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'agent-1' }))
  })
})
