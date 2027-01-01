import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref, toRaw } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

import { useAgentStreamStore } from '@renderer/store/modules/agentStream'
import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import { initAgentEventDispatcher } from './agentEventDispatcher'
import { AGENT_RESUME_ACTION } from './agentHandlerShared'
import { useAgentMode } from './useAgentMode'

/** 一轮从准备到收尾：同一条内核 session 上，前一轮迟到的回执不能碰后一轮 */

vi.mock('@renderer/utils/messageManager', () => ({
  message: { info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn() }
}))

const rag = vi.hoisted(() => ({ build: vi.fn() }))
vi.mock('./notebookRagContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./notebookRagContext')>()),
  buildNotebookRagContext: rag.build
}))

type Result = { success: boolean; error?: string }

const SID = 'chat-1'
const AGENT = 'agent-1'
const events = vi.hoisted(() => new Map<string, (data: unknown) => void>())
const agentV3 = vi.hoisted(() => ({
  execute: vi.fn(),
  continue: vi.fn(),
  stop: vi.fn(),
  sessionModel: vi.fn(async () => null)
}))

function emit(channel: string, data: object): void {
  events.get(channel)?.({ sessionId: AGENT, ...data })
}

function setup(): ReturnType<typeof useAgentMode> {
  const chatStore = useChatSessionsStore()
  const chatMsgStore = useChatMessagesStore()
  chatStore.createSession(SID, '对话')
  chatStore.setAgentSessionId(SID, AGENT)
  let api!: ReturnType<typeof useAgentMode>
  mount(
    defineComponent({
      setup() {
        api = useAgentMode({
          sid: ref(SID),
          messages: computed(() => chatMsgStore.getMessages(SID)),
          chatStore,
          chatMsgStore,
          tabsStore: { updateTabTitleByPath: vi.fn() },
          route: { path: '/', query: {} },
          scrollToBottomIfNeeded: vi.fn(),
          pushUser: vi.fn(),
          pushAssistantTyping: (at) => chatMsgStore.pushAssistantTyping(SID, at),
          currentAgentProcess: ref([])
        })
        return () => h('div')
      }
    })
  )
  return api
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(window.api, {
    agentV3,
    on: (channel: string, listener: (data: unknown) => void) => events.set(channel, listener),
    aiProvider: { getSettings: vi.fn(async () => ({ providers: [], roles: {} })) }
  })
  initAgentEventDispatcher()
  rag.build.mockReset()
})

describe('运行中报错，invoke 随后也返回失败', () => {
  it('排队的下一轮已经开跑：新气泡和新的流不受影响', async () => {
    const api = setup()
    const stream = useAgentStreamStore()
    const first = Promise.withResolvers<Result>()
    agentV3.execute.mockReturnValueOnce(first.promise).mockReturnValueOnce(new Promise(() => {}))

    await api.executeAgent('第一件')
    emit('agent-v3:error', { message: 'boom' })
    await flushPromises()
    stream.clearAwaitingRelease(AGENT)
    await api.executeAgent('第二件')
    first.resolve({ success: false, error: 'boom' })
    await flushPromises()

    const last = useChatMessagesStore().getMessages(SID).at(-1)
    expect(last?.status).toBe('typing')
    expect(stream.getTypingId(SID)).toBe(last?.id)
    expect(stream.isBusy(SID)).toBe(true)
  })

  it('后面没有排队：保留说明和「接着跑」，不用原文盖掉', async () => {
    const api = setup()
    const run = Promise.withResolvers<Result>()
    agentV3.execute.mockReturnValueOnce(run.promise)
    await api.executeAgent('第一件')
    emit('agent-v3:error', { message: 'fetch failed', code: 'NETWORK_ERROR' })
    await flushPromises()
    const settled = structuredClone(toRaw(useChatMessagesStore().getMessages(SID).at(-1)))
    run.resolve({ success: false, error: 'fetch failed' })
    await flushPromises()

    expect(useChatMessagesStore().getMessages(SID).at(-1)).toEqual(settled)
    expect(settled?.actionButtons?.[0].action).toBe(AGENT_RESUME_ACTION)
  })

  it('续跑也一样', async () => {
    const api = setup()
    const stream = useAgentStreamStore()
    const resumed = Promise.withResolvers<Result>()
    agentV3.continue.mockReturnValueOnce(resumed.promise)
    agentV3.execute.mockReturnValueOnce(new Promise(() => {}))

    const resuming = api.resumeAgent(AGENT)
    emit('agent-v3:error', { message: 'boom' })
    await flushPromises()
    stream.clearAwaitingRelease(AGENT)
    await api.executeAgent('第二件')
    resumed.resolve({ success: false, error: 'boom' })
    await resuming

    expect(stream.isStreaming(SID)).toBe(true)
    expect(stream.isBusy(SID)).toBe(true)
  })

  it('一开始就没跑起来的照旧报错收尾', async () => {
    const api = setup()
    agentV3.execute.mockResolvedValueOnce({ success: false, error: '起不来' })
    await api.executeAgent('第一件')
    await flushPromises()
    const last = useChatMessagesStore().getMessages(SID).at(-1)
    expect(last).toMatchObject({ status: 'done', outcome: 'error' })
    expect(last?.content).toContain('起不来')
    expect(useAgentStreamStore().isBusy(SID)).toBe(false)
  })
})

describe('准备期间按停止', () => {
  it('查知识库时停下：这一轮不发出去，气泡停在「已停止」，对话立刻空出来', async () => {
    const api = setup()
    useChatSessionsStore().setBoundNotebook(SID, { notebookId: 'nb', title: '设定集' })
    const search = Promise.withResolvers<{ citations: [] }>()
    rag.build.mockReturnValueOnce(search.promise)
    const onFinished = vi.fn()

    const running = api.executeAgent('问一句', undefined, { onFinished })
    await vi.waitFor(() => expect(rag.build).toHaveBeenCalled())
    expect(await api.stopAgent()).toBe(true)
    expect(useAgentStreamStore().isBusy(SID)).toBe(false)
    const stopped = structuredClone(toRaw(useChatMessagesStore().getMessages(SID).at(-1)))
    expect(stopped).toMatchObject({ status: 'done', outcome: 'stopped' })

    search.resolve({ citations: [] })
    await running
    expect(agentV3.execute).not.toHaveBeenCalled()
    expect(useChatMessagesStore().getMessages(SID).at(-1)).toEqual(stopped)
    expect(onFinished).toHaveBeenCalledWith({ status: 'stopped', text: '' })
  })

  it('停下后马上又发一条：旧的那轮准备完也不会跑，新的照常跑', async () => {
    const api = setup()
    useChatSessionsStore().setBoundNotebook(SID, { notebookId: 'nb', title: '设定集' })
    const search = Promise.withResolvers<{ citations: [] }>()
    rag.build.mockReturnValueOnce(search.promise).mockResolvedValueOnce({ citations: [] })
    agentV3.execute.mockReturnValue(new Promise(() => {}))

    const running = api.executeAgent('旧的')
    await vi.waitFor(() => expect(rag.build).toHaveBeenCalled())
    await api.stopAgent()
    await api.executeAgent('新的')
    search.resolve({ citations: [] })
    await running

    expect(agentV3.execute).toHaveBeenCalledOnce()
    expect(agentV3.execute.mock.calls[0][0].prompt).toContain('新的')
    expect(useAgentStreamStore().isBusy(SID)).toBe(true)
  })
})
