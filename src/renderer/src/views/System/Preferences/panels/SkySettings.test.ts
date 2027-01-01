import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SKY_SETTINGS } from '@core/shared/sky'
import { message } from '@renderer/utils/messageManager'
import SkySettings from './SkySettings.vue'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@renderer/utils/messageManager', () => ({ message: { error: vi.fn() } }))

const set = vi.fn()
const editMemory = vi.fn()
beforeEach(() => {
  set.mockReset().mockResolvedValue({ success: true })
  editMemory.mockReset().mockResolvedValue({ success: true, data: null })
  window.api = {
    appSettings: { get: vi.fn(async () => ({ sky: DEFAULT_SKY_SETTINGS })), set },
    aiProvider: {
      getSettings: vi.fn(async () => ({
        providers: [
          {
            id: 'plan',
            displayName: 'Plan',
            kind: 'chat',
            models: [{ id: 'see', supportsVision: true }, { id: 'blind' }]
          },
          { id: 'draw', displayName: '画图', kind: 'image', models: [{ id: 'paint' }] }
        ]
      }))
    },
    sky: {
      memory: vi.fn(async () => ({
        success: true,
        data: { memories: [{ id: 'm1', text: '单位用米' }], routines: [] }
      })),
      editMemory
    }
  } as unknown as typeof window.api
})

const open = async (): Promise<ReturnType<typeof mount>> => {
  const wrapper = mount(SkySettings, {
    global: {
      mocks: { $t: (key: string) => key },
      stubs: {
        ASelect: { name: 'ASelect', props: ['value', 'options'], template: '<i />' },
        AInput: { props: ['defaultValue'], template: '<input :value="defaultValue" />' }
      }
    }
  })
  await flushPromises()
  return wrapper
}

it('改一项只写那一项，存不下就改回去并说明', async () => {
  const wrapper = await open()
  const mic = wrapper.get('[aria-label="profile.voice.sky.mic"]')
  await mic.findAll('button')[1].trigger('click')
  await flushPromises()
  expect(set).toHaveBeenLastCalledWith({ sky: { micMode: 'hold' } })
  set.mockResolvedValue({ success: false, error: '磁盘已满' })
  await mic.findAll('button')[0].trigger('click')
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('磁盘已满')
  expect(mic.findAll('button')[1].attributes('aria-pressed')).toBe('true')
})

it('记住的事可以改、可以删', async () => {
  const wrapper = await open()
  const input = wrapper.get('input')
  await input.setValue('单位用厘米')
  await input.trigger('blur')
  await flushPromises()
  expect(editMemory).toHaveBeenLastCalledWith('m1', '单位用厘米')
  await wrapper.get('.item button').trigger('click')
  expect(editMemory).toHaveBeenLastCalledWith('m1', '')
})

it('两个模型分开选，看屏幕的只列看得懂图的，选回自动就清掉', async () => {
  const wrapper = await open()
  const [look, work] = wrapper.findAllComponents({ name: 'ASelect' })
  expect(JSON.stringify(look.props('options'))).not.toContain('blind')
  expect(JSON.stringify(work.props('options'))).toContain('plan::blind')
  expect(JSON.stringify(work.props('options'))).not.toContain('paint')
  look.vm.$emit('update:value', 'plan::see')
  await flushPromises()
  expect(set).toHaveBeenLastCalledWith({
    sky: { lookModel: { providerId: 'plan', modelId: 'see' } }
  })
  look.vm.$emit('update:value', '')
  await flushPromises()
  expect(set).toHaveBeenLastCalledWith({ sky: { lookModel: null } })
})
