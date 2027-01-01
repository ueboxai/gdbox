import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { RealtimeVoiceState } from '../composables/useRealtimeVoice'
import type { SettingsView } from '@core/shared/aiProvider'
import { useAIConfigStore } from '@renderer/store/modules/aiConfig'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'

const mocks = vi.hoisted(() => ({ settings: vi.fn(), push: vi.fn(), info: vi.fn() }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('@/api/aiProvider', () => ({ aiProviderAPI: { getSettings: mocks.settings } }))
vi.mock('@/api/agentV3', () => ({
  agentV3API: { thinkingLevels: async () => null, listSkills: async () => ({ skills: [] }) }
}))
vi.mock('@/utils/messageManager', () => ({ message: { info: mocks.info } }))
vi.mock('../composables/voiceAssistant', () => ({ startVoiceIn: vi.fn() }))

import InputComposer from './InputComposer.vue'

const ready: SettingsView = {
  providers: [
    {
      id: 'local',
      displayName: 'Local',
      kind: 'chat',
      protocol: 'openai-completions',
      baseUrl: 'http://localhost/v1',
      apiKey: { kind: 'none' },
      models: [{ id: 'test' }]
    }
  ],
  roles: { agent: { providerId: 'local', modelId: 'test' } },
  configured: true,
  encryptionAvailable: true,
  path: ''
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.settings.mockResolvedValue(ready)
  setActivePinia(createPinia())
})

async function composer(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = shallowMount(InputComposer, {
    attachTo: document.body,
    props: {
      isAgentMode: true,
      voice: {
        active: ref(false),
        connecting: ref(false),
        phase: ref('idle'),
        outputLevel: ref(0)
      } as RealtimeVoiceState,
      ...props
    },
    global: {
      stubs: {
        'a-textarea': {
          props: ['value'],
          emits: ['update:value'],
          template:
            '<textarea :value="value" @input="$emit(\'update:value\', $event.target.value)" />'
        },
        AppButton: { template: '<button><slot /></button>' },
        AppTooltip: { template: '<span><slot /></span>' }
      }
    }
  })
  await flushPromises()
  return wrapper
}

describe('运行中的停止键', () => {
  it('未确认停止的任务在输出结束后仍可重试，释放后隐藏', async () => {
    const wrapper = await composer({ isGenerating: false, stopPending: true })
    await wrapper.get('.stop-btn').trigger('click')
    expect(wrapper.emitted('stop')).toHaveLength(1)
    await wrapper.setProps({ stopPending: false })
    expect(wrapper.find('.stop-btn').exists()).toBe(false)
    wrapper.unmount()
  })

  it('输入框为空时只有停止键', async () => {
    const wrapper = await composer({ isGenerating: true })
    expect(wrapper.find('.stop-btn').exists()).toBe(true)
    expect(wrapper.find('.send-btn').exists()).toBe(false)
    wrapper.unmount()
  })

  it('输入框有字时停止键仍在，排在发送键左边', async () => {
    const wrapper = await composer({ isGenerating: true })
    await wrapper.get('textarea').setValue('接着做这个')
    const buttons = wrapper.findAll('.stop-btn, .send-btn').map((b) => b.classes())
    expect(buttons).toHaveLength(2)
    expect(buttons[0]).toContain('stop-btn')
    expect(buttons[1]).toContain('send-btn')
    wrapper.unmount()
  })

  it('空闲时没有停止键', async () => {
    const wrapper = await composer()
    expect(wrapper.find('.stop-btn').exists()).toBe(false)
    expect(wrapper.find('.send-btn').exists()).toBe(true)
    wrapper.unmount()
  })

  it('运行中在输入框按 Esc 停止', async () => {
    const wrapper = await composer({ isGenerating: true })
    await wrapper.get('textarea').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('stop')).toHaveLength(1)
    wrapper.unmount()
  })

  it('空闲时按 Esc 不发停止', async () => {
    const wrapper = await composer()
    await wrapper.get('textarea').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('stop')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('中文输入法选字', () => {
  it.each([
    ['isComposing', { key: 'Enter', isComposing: true }],
    ['keyCode 229', { key: 'Enter', keyCode: 229 }]
  ])('%s 时回车不发送', async (_label, init) => {
    const wrapper = await composer()
    await wrapper.get('textarea').setValue('nihao')
    wrapper.get('textarea').element.dispatchEvent(new KeyboardEvent('keydown', init))
    await flushPromises()
    expect(wrapper.emitted('send')).toBeUndefined()
    wrapper.unmount()
  })

  it('选完字的回车照常发送', async () => {
    const wrapper = await composer()
    await wrapper.get('textarea').setValue('你好')
    await wrapper.get('textarea').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')?.[0]?.[0]).toMatchObject({ content: '你好' })
    wrapper.unmount()
  })
})

describe('输入框的追问建议', () => {
  const followUpSuggestion = '打开刚保存的诗'

  function pressTab(wrapper: VueWrapper, init: KeyboardEventInit = {}): boolean {
    const event = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true, ...init })
    wrapper.get('textarea').element.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('灰字不进草稿，Tab 只填入，编辑后再按回车发送', async () => {
    const wrapper = await composer({ chatSid: 'poem', followUpSuggestion })
    const input = wrapper.get('textarea')
    const sessions = useChatSessionsStore()
    expect(input.attributes('placeholder')).toBe(followUpSuggestion)
    expect(wrapper.get('.inline-suggestion').attributes('aria-hidden')).toBe('true')
    expect(wrapper.get('.inline-suggestion kbd').text()).toBe('Tab')
    expect(input.attributes('aria-keyshortcuts')).toBe('Tab')
    expect(input.element.value).toBe('')
    expect(sessions.getDraft('poem')).toBe('')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toBeUndefined()

    expect(pressTab(wrapper)).toBe(true)
    await flushPromises()
    expect(wrapper.find('.inline-suggestion').exists()).toBe(false)
    expect(input.attributes('aria-keyshortcuts')).toBeUndefined()
    expect(input.element.value).toBe(followUpSuggestion)
    expect(sessions.getDraft('poem')).toBe(followUpSuggestion)
    expect(wrapper.emitted('send')).toBeUndefined()
    expect(pressTab(wrapper)).toBe(false)

    await input.setValue('用记事本打开刚保存的诗')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')?.[0]?.[0]).toMatchObject({ content: '用记事本打开刚保存的诗' })
    wrapper.unmount()
  })

  it('预览被窗口裁掉时，Tab 不接受看不全的指令', async () => {
    const wrapper = await composer({ chatSid: 'narrow', followUpSuggestion })
    const preview = wrapper.get('.inline-suggestion').element
    Object.defineProperties(preview, {
      scrollHeight: { value: 180 },
      clientHeight: { value: 152 }
    })
    expect(pressTab(wrapper)).toBe(false)
    expect(useChatSessionsStore().getDraft('narrow')).toBe('')
    expect(wrapper.get('textarea').element.value).toBe('')
    wrapper.unmount()
  })

  it('建议晚到时保留手写草稿和折成标签的命令', async () => {
    const wrapper = await composer()
    const input = wrapper.get('textarea')
    await input.setValue('换个标题')
    await wrapper.setProps({ followUpSuggestion })
    expect(wrapper.find('.inline-suggestion').exists()).toBe(false)
    expect(pressTab(wrapper)).toBe(false)
    expect(input.element.value).toBe('换个标题')
    await input.setValue('/goal ')
    expect(input.element.value).toBe('')
    expect(input.attributes('placeholder')).not.toBe(followUpSuggestion)
    expect(pressTab(wrapper)).toBe(false)
    wrapper.unmount()
  })

  it('不接管带修饰键的 Tab 和输入法选字', async () => {
    const wrapper = await composer({ followUpSuggestion })
    for (const init of [
      { shiftKey: true },
      { ctrlKey: true },
      { altKey: true },
      { metaKey: true },
      { isComposing: true }
    ]) {
      expect(pressTab(wrapper, init)).toBe(false)
    }
    expect(wrapper.get('textarea').element.value).toBe('')
    wrapper.unmount()
  })

  it('没有建议、生成中、生图模式或关掉建议时，保留原提示和 Tab 行为', async () => {
    const wrapper = await composer()
    const input = wrapper.get('textarea')
    const original = input.attributes('placeholder')
    expect(wrapper.find('.inline-suggestion').exists()).toBe(false)
    expect(pressTab(wrapper)).toBe(false)
    await wrapper.setProps({ followUpSuggestion, isGenerating: true })
    expect(input.attributes('placeholder')).not.toBe(followUpSuggestion)
    expect(pressTab(wrapper)).toBe(false)
    await wrapper.setProps({ isGenerating: false, isImageGenerationMode: true })
    expect(input.attributes('placeholder')).not.toBe(followUpSuggestion)
    expect(pressTab(wrapper)).toBe(false)
    await wrapper.setProps({ isImageGenerationMode: false })
    expect(input.attributes('placeholder')).toBe(followUpSuggestion)
    expect(wrapper.find('.inline-suggestion kbd').exists()).toBe(true)
    useAIConfigStore().setFollowUpSuggestionsEnabled(false)
    await flushPromises()
    expect(input.attributes('placeholder')).toBe(original)
    expect(wrapper.find('.inline-suggestion').exists()).toBe(false)
    expect(pressTab(wrapper)).toBe(false)
    wrapper.unmount()
  })
})

describe('运行中的占位符', () => {
  it('排队档：本轮结束后发送', async () => {
    useAIConfigStore().setFollowUpBehavior('queue')
    const wrapper = await composer({ isGenerating: true })
    expect(wrapper.get('textarea').attributes('placeholder')).toBe('本轮结束后发送')
    wrapper.unmount()
  })

  it('插话档：发送后插入当前任务', async () => {
    useAIConfigStore().setFollowUpBehavior('steer')
    const wrapper = await composer({ isGenerating: true })
    expect(wrapper.get('textarea').attributes('placeholder')).toBe('发送后插入当前任务')
    wrapper.unmount()
  })
})

describe('页面调用的输入方法', () => {
  it('restoreText 把字接在已有草稿前面', async () => {
    const wrapper = await composer()
    await wrapper.get('textarea').setValue('正在写的')
    ;(wrapper.vm as unknown as { restoreText: (text: string) => void }).restoreText('排着的')
    await flushPromises()
    expect(wrapper.get('textarea').element.value).toBe('排着的\n\n正在写的')
    wrapper.unmount()
  })

  it('submitText 走同一条发送路径', async () => {
    vi.useFakeTimers()
    const wrapper = await composer()
    ;(wrapper.vm as unknown as { submitText: (text: string) => void }).submitText('建议卡片')
    vi.runAllTimers()
    vi.useRealTimers()
    expect(wrapper.emitted('send')?.[0]?.[0]).toMatchObject({ content: '建议卡片' })
    wrapper.unmount()
  })

  it('submitText 在没选模型时保留草稿、不发送', async () => {
    mocks.settings.mockResolvedValue({ ...ready, configured: false, providers: [], roles: {} })
    vi.useFakeTimers()
    const wrapper = await composer()
    ;(wrapper.vm as unknown as { submitText: (text: string) => void }).submitText('建议卡片')
    vi.runAllTimers()
    vi.useRealTimers()
    await flushPromises()
    expect(wrapper.emitted('send')).toBeUndefined()
    expect(wrapper.get('textarea').element.value).toBe('建议卡片')
    wrapper.unmount()
  })

  it('submitText 遇到已有草稿时不发送、不覆盖，接到草稿前面', async () => {
    vi.useFakeTimers()
    const wrapper = await composer()
    await wrapper.get('textarea').setValue('正在写的')
    ;(wrapper.vm as unknown as { submitText: (text: string) => void }).submitText('建议卡片')
    vi.runAllTimers()
    vi.useRealTimers()
    await flushPromises()
    expect(wrapper.emitted('send')).toBeUndefined()
    expect(wrapper.get('textarea').element.value).toBe('建议卡片\n\n正在写的')
    wrapper.unmount()
  })
})
