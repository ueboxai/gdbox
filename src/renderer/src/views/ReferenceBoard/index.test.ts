import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { reactive } from 'vue'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import { useAgentStreamStore } from '@renderer/store/modules/agentStream'
import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import { useReferenceWorkspace } from '@renderer/store/modules/referenceWorkspace'
import ReferenceBoardCard from '@renderer/views/Assistant/components/ReferenceBoardCard.vue'
import ReferenceBoard from './index.vue'

const { route, push, reply } = vi.hoisted(() => ({
  route: { query: {} as Record<string, string> },
  push: vi.fn(),
  reply: vi.fn()
}))
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push, replace: vi.fn() })
}))
vi.mock('@renderer/api/referenceWorkspace', () => ({
  referenceWorkspaceAPI: { run: vi.fn().mockResolvedValue({}), onProgress: vi.fn() }
}))
vi.mock('@renderer/views/Assistant/composables/agentEventDispatcher', () => ({
  answerAgentQuestion: reply
}))

const item = {
  id: 'I1',
  title: 'A',
  kind: 'image' as const,
  origin: 'local' as const,
  source: 'C:/a.png'
}
function ask(): AgentQuestionItem {
  return {
    toolCallId: 'call',
    sessionId: 'agent',
    questions: [
      {
        header: '',
        question: '',
        options: [],
        multiSelect: true,
        referenceBoard: { title: '山谷', items: [item] }
      }
    ]
  }
}
/** 对话里留着的那条消息 */
function say(q: AgentQuestionItem): void {
  useChatMessagesStore().messagesBySid = reactive({
    chat: [
      {
        id: 'm',
        role: 'assistant',
        content: '',
        agentProcess: [{ type: 'question', data: q, timestamp: 1 }]
      }
    ]
  }) as never
}
async function open(): Promise<VueWrapper> {
  const page = shallowMount(ReferenceBoard, { global: { stubs: { AInput: true } } })
  await flushPromises()
  return page
}
beforeEach(() => {
  setActivePinia(createPinia())
  route.query = {}
  reply.mockReset()
})

it('独立窗口里发起的那一轮，在主窗口的参考板上也能回答', async () => {
  say(ask())
  useAgentStreamStore().setBusyElsewhere(['chat'])
  route.query = { call: 'call' }
  const card = (await open()).getComponent(ReferenceBoardCard)
  expect(card.props('board').title).toBe('山谷')
  card.vm.$emit('answer', '{"action":"confirm"}')
  await flushPromises()
  expect(reply).toHaveBeenCalledWith('agent', 'call', 'accept', ['{"action":"confirm"}'])
})

it('那一轮已经停止，参考板锁住，不再送出选择', async () => {
  say(ask())
  useAgentStreamStore().setBusyElsewhere(['chat'])
  useReferenceWorkspace().openQuestion(ask(), 'chat')
  const page = await open()
  const card = page.getComponent(ReferenceBoardCard)
  expect(card.props('question')?.action).toBeUndefined()

  useAgentStreamStore().setBusyElsewhere([])
  await flushPromises()
  expect(card.props('question')?.action).toBe('cancel')
  card.vm.$emit('answer', '{"action":"confirm"}')
  await flushPromises()
  expect(reply).not.toHaveBeenCalled()

  // 在手机上答过的，按答过的显示
  say({ ...ask(), action: 'accept', answers: ['x'] })
  await flushPromises()
  expect(card.props('question')).toMatchObject({ action: 'accept', answers: ['x'] })
})

it('放大时移出最后一项，页面回到空白参考板', async () => {
  const desk = useReferenceWorkspace()
  desk.add([item])
  const page = await open()
  const card = page.getComponent(ReferenceBoardCard)
  card.vm.$emit('focus', true)
  await flushPromises()
  expect(page.find('header').exists()).toBe(false)
  card.vm.$emit('remove', desk.active.items[0].id)
  await flushPromises()
  expect(page.find('header').exists()).toBe(true)
})
