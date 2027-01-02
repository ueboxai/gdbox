import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import type { ReferenceCandidate } from '@core/shared/referenceBoard'
import { useAgentStreamStore } from '@renderer/store/modules/agentStream'
import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import { useReferenceWorkspace } from '@renderer/store/modules/referenceWorkspace'
import BoardCanvas from './BoardCanvas.vue'
import BoardMenu from './BoardMenu.vue'
import page from './index.vue'

const { route, reply } = vi.hoisted(() => ({
  route: { query: {} as Record<string, string> },
  reply: vi.fn()
}))
vi.mock('@renderer/views/Assistant/composables/agentEventDispatcher', () => ({
  answerAgentQuestion: reply
}))
vi.mock('vue-i18n', async (actual) => ({
  ...(await actual<object>()),
  useI18n: () => ({ t: (key: string) => key.split('.').at(-1) })
}))
vi.mock('vue-router', async (actual) => ({
  ...(await actual<object>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useRoute: () => route
}))
vi.mock('@renderer/api/referenceWorkspace', () => ({
  referenceWorkspaceAPI: { run: async () => ({}), onClip: () => () => undefined }
}))

const media: ReferenceCandidate = {
  id: 'I1',
  source: 'C:/photo.jpg',
  title: 'A',
  kind: 'image',
  origin: 'local'
}
let wrapper: VueWrapper
const notice = (): string => wrapper.find('.notice').text()
async function open(): Promise<VueWrapper> {
  wrapper = shallowMount(page)
  await flushPromises()
  return wrapper
}
beforeEach(async () => {
  setActivePinia(createPinia())
  route.query = {}
  reply.mockReset()
  await open()
})

it('一项都没加进个人板时，不说已加入', async () => {
  const canvas = wrapper.getComponent(BoardCanvas)
  canvas.vm.$emit('copy', [media])
  await flushPromises()
  expect(notice()).toContain('copied')
  canvas.vm.$emit('copy', [media])
  await flushPromises()
  expect(notice()).toContain('already')
  useReferenceWorkspace().active.items = Array.from({ length: 300 }, (_, n) => ({
    ...media,
    id: String(n),
    source: `C:/${n}.jpg`
  }))
  canvas.vm.$emit('copy', [{ ...media, source: 'C:/new.jpg' }])
  await flushPromises()
  expect(notice()).toContain('full')
})
it('删掉的板放不回去时说明原因，腾出位置还能再撤销', async () => {
  const undo = vi.fn<() => boolean>().mockReturnValueOnce(false).mockReturnValue(true)
  wrapper.getComponent(BoardMenu).vm.$emit('removed', '机库', undo)
  await flushPromises()
  const press = async (): Promise<void> => {
    await wrapper.get('.notice').findComponent({ name: 'AppButton' }).trigger('click')
    await flushPromises()
  }
  await press()
  expect(notice()).toContain('boardsFull')
  await press()
  expect(undo).toHaveBeenCalledTimes(2)
  expect(wrapper.find('.notice').exists()).toBe(false)
})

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
        referenceBoard: { title: '山谷', items: [media] }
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
const decision = { action: 'confirm', note: '', picks: [] }

it('独立窗口里发起的那一轮，在主窗口的参考板上也能回答', async () => {
  say(ask())
  useAgentStreamStore().setBusyElsewhere(['chat'])
  route.query = { call: 'call' }
  const card = (await open()).getComponent(BoardCanvas)
  expect(card.props('question')?.toolCallId).toBe('call')
  card.vm.$emit('answer', decision)
  await flushPromises()
  expect(reply).toHaveBeenCalledWith('agent', 'call', 'accept', [JSON.stringify(decision)])
})

it('那一轮已经停止，参考板锁住，不再送出选择', async () => {
  say(ask())
  useAgentStreamStore().setBusyElsewhere(['chat'])
  useReferenceWorkspace().openQuestion(ask(), 'chat')
  const page = await open()
  const card = page.getComponent(BoardCanvas)
  expect(card.props('question')?.action).toBeUndefined()

  useAgentStreamStore().setBusyElsewhere([])
  await flushPromises()
  expect(card.props('question')?.action).toBe('cancel')
  card.vm.$emit('answer', decision)
  await flushPromises()
  expect(reply).not.toHaveBeenCalled()

  // 在手机上答过的，按答过的显示
  say({ ...ask(), action: 'accept', answers: ['x'] })
  await flushPromises()
  expect(card.props('question')).toMatchObject({ action: 'accept', answers: ['x'] })
})

it('存盘时跳过了坏项，页面上说一次', async () => {
  const desk = useReferenceWorkspace()
  desk.saving = true
  await flushPromises()
  desk.skipped = 2
  desk.saving = false
  await flushPromises()
  expect(notice()).toContain('skipped')
  expect(desk.skipped).toBe(0)
})
