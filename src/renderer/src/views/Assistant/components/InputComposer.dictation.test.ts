import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { ref, type Ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { RealtimeVoiceState } from '../composables/useRealtimeVoice'
import type { VoiceDictationOptions } from '@renderer/composables/useVoiceDictation'
import type { SettingsView } from '@core/shared/aiProvider'

/** 输入框的麦克风是听写：字实时进草稿、不自动发，按发送时等最后一句 */

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  push: vi.fn(),
  message: { info: vi.fn(), warning: vi.fn(), error: vi.fn(), destroy: vi.fn() },
  startVoiceIn: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  finish: vi.fn(),
  setReady: vi.fn(),
  offer: vi.fn(),
  hotkey: { toggle: null as null | (() => void) },
  hidden: null as null | (() => void)
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('@/api/aiProvider', () => ({ aiProviderAPI: { getSettings: mocks.settings } }))
vi.mock('@/api/agentV3', () => ({
  agentV3API: { thinkingLevels: async () => null, listSkills: async () => ({ skills: [] }) }
}))
vi.mock('@/utils/messageManager', () => ({ message: mocks.message }))
vi.mock('../composables/voiceAssistant', () => ({ startVoiceIn: mocks.startVoiceIn }))
vi.mock('../composables/useReadAloud', () => ({ stopReadAloud: vi.fn() }))
vi.mock('@renderer/api/composerDictation', () => ({
  composerDictationAPI: {
    setReady: mocks.setReady,
    released: vi.fn(),
    onToggle: (handler: () => void) => {
      mocks.hotkey.toggle = handler
      return () => {
        mocks.hotkey.toggle = null
      }
    },
    onHold: () => () => {},
    onHidden: (handler: () => void) => {
      mocks.hidden = handler
      return () => {
        mocks.hidden = null
      }
    }
  }
}))

vi.mock('@renderer/composables/builtinSttDownload', () => ({ offerBuiltinStt: mocks.offer }))

let options: VoiceDictationOptions
let state: Ref<string>
vi.mock('@renderer/composables/useVoiceDictation', () => ({
  useVoiceDictation: (given: VoiceDictationOptions) => {
    options = given
    state = ref('idle')
    return {
      state,
      level: ref(0),
      start: async () => {
        const failure = mocks.start() ?? null
        if (!failure) state.value = 'listening'
        return failure
      },
      stop: async () => {
        mocks.stop()
        state.value = 'idle'
      },
      finish: async () => {
        state.value = 'finishing'
        const complete = await mocks.finish()
        state.value = 'idle'
        return complete
      }
    }
  }
}))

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

let wrapper: VueWrapper
let connecting: Ref<boolean>

async function composer(): Promise<void> {
  connecting = ref(false)
  wrapper = shallowMount(InputComposer, {
    attachTo: document.body,
    props: {
      isAgentMode: true,
      voice: {
        active: ref(false),
        connecting,
        phase: ref('idle'),
        outputLevel: ref(0)
      } as unknown as RealtimeVoiceState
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
}

const text = (): string => wrapper.get('textarea').element.value

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.start.mockReturnValue(null)
  mocks.finish.mockResolvedValue(true)
  mocks.settings.mockResolvedValue(ready)
  setActivePinia(createPinia())
  await composer()
})
afterEach(() => wrapper.unmount())

describe('输入框听写', () => {
  it('点麦克风开始听写，不会接通语音通话；边说边进草稿，不自动发送', async () => {
    await wrapper.get('.dictate-btn').trigger('click')
    await flushPromises()
    expect(mocks.start).toHaveBeenCalledOnce()
    expect(mocks.startVoiceIn).not.toHaveBeenCalled()

    options.onInterim?.('打开主')
    await flushPromises()
    expect(text()).toBe('打开主')
    options.onText('打开主菜单蓝图。')
    await flushPromises()
    expect(text()).toBe('打开主菜单蓝图。')
    expect(wrapper.emitted('send')).toBeUndefined()

    await wrapper.get('.dictate-btn').trigger('click')
    expect(mocks.finish).toHaveBeenCalledOnce()
  })

  it('听写中按回车：等最后一句写进来再发，只发一次', async () => {
    let release = (): void => {}
    mocks.finish.mockReturnValue(new Promise<boolean>((resolve) => (release = () => resolve(true))))
    await wrapper.get('.dictate-btn').trigger('click')
    options.onText('先编译')
    await wrapper.get('textarea').trigger('keydown', { key: 'Enter' })
    await wrapper.get('textarea').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toBeUndefined()

    options.onText('，再保存')
    release()
    await flushPromises()
    const sent = wrapper.emitted('send') as Array<[{ content: string }]>
    expect(sent).toHaveLength(1)
    expect(sent[0][0].content).toBe('先编译，再保存')
    expect(mocks.finish).toHaveBeenCalledOnce()
  })

  it('最后一句没识别出来：草稿留着，不发送', async () => {
    mocks.finish.mockResolvedValue(false)
    await wrapper.get('.dictate-btn').trigger('click')
    options.onText('先编译')
    await wrapper.get('textarea').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.emitted('send')).toBeUndefined()
    expect(text()).toBe('先编译')
  })

  it('点麦克风之后焦点在输入框里，回车按的是发送', async () => {
    const mousedown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    wrapper.get('.dictate-btn').element.dispatchEvent(mousedown)
    expect(mousedown.defaultPrevented).toBe(true)
    await wrapper.get('.dictate-btn').trigger('click')
    expect(document.activeElement).toBe(wrapper.get('textarea').element)
  })

  it('等最后一句时按 Esc：停下，不发送', async () => {
    let release = (): void => {}
    mocks.finish.mockReturnValue(new Promise<boolean>((resolve) => (release = () => resolve(true))))
    await wrapper.get('.dictate-btn').trigger('click')
    options.onText('先别发')
    await wrapper.get('textarea').trigger('keydown', { key: 'Enter' })
    await wrapper.get('textarea').trigger('keydown', { key: 'Escape' })
    release()
    await flushPromises()
    expect(mocks.stop).toHaveBeenCalled()
    expect(wrapper.emitted('send')).toBeUndefined()
    expect(wrapper.emitted('stop')).toBeUndefined()
    expect(text()).toBe('先别发')
  })

  it('换对话立刻停，字不会落进另一条', async () => {
    await wrapper.get('.dictate-btn').trigger('click')
    await wrapper.setProps({ chatSid: 'another' })
    expect(mocks.stop).toHaveBeenCalled()
  })

  it('开始语音通话时让出麦克风，听写按钮收起', async () => {
    await wrapper.get('.dictate-btn').trigger('click')
    connecting.value = true
    await flushPromises()
    expect(mocks.stop).toHaveBeenCalled()
    expect(wrapper.find('.dictate-btn').exists()).toBe(false)
  })

  it.each(['unconfigured', 'vendor-unsupported', 'model-missing', 'model-downloading'])(
    '没有能用的识别模型（%s）：去问要不要下载内置的',
    async (failure) => {
      mocks.start.mockReturnValue(failure)
      mocks.offer.mockResolvedValue(false)
      await wrapper.get('.dictate-btn').trigger('click')
      await flushPromises()
      expect(mocks.offer).toHaveBeenCalledOnce()
      expect(mocks.start).toHaveBeenCalledOnce()
    }
  )

  it('内置的模型其实已经在：选上之后直接接着听写', async () => {
    mocks.start.mockReturnValueOnce('unconfigured')
    mocks.offer.mockResolvedValue(true)
    await wrapper.get('.dictate-btn').trigger('click')
    await flushPromises()
    expect(mocks.start).toHaveBeenCalledTimes(2)
    expect(state.value).toBe('listening')
  })

  it('窗口藏起来就关麦克风，说完的那句照样进草稿；没在听写时不动', async () => {
    mocks.hidden?.()
    expect(mocks.finish).not.toHaveBeenCalled()
    await wrapper.get('.dictate-btn').trigger('click')
    mocks.finish.mockImplementation(async () => options.onText('打开关卡'))
    mocks.hidden?.()
    await flushPromises()
    expect(mocks.finish).toHaveBeenCalledOnce()
    expect(state.value).toBe('idle')
    expect(text()).toBe('打开关卡')
  })

  it('热键走同一条路；卸载后不再占着热键', async () => {
    expect(mocks.setReady).toHaveBeenLastCalledWith(true)
    mocks.hotkey.toggle?.()
    await flushPromises()
    expect(mocks.start).toHaveBeenCalledOnce()
    wrapper.unmount()
    expect(mocks.setReady).toHaveBeenLastCalledWith(false)
    expect(mocks.stop).toHaveBeenCalled()
  })
})
