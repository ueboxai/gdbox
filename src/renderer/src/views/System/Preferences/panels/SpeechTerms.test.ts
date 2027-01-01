import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import i18n from '@renderer/i18n'

const mocks = vi.hoisted(() => ({
  api: { getSpeechCorrection: vi.fn(), setSpeechTerms: vi.fn(), setSpeechGodotTerms: vi.fn() },
  error: vi.fn()
}))
vi.mock('@renderer/api/appSettings', () => ({ appSettingsAPI: mocks.api }))
vi.mock('@renderer/utils/messageManager', () => ({ message: { error: mocks.error } }))

import SpeechTerms from './SpeechTerms.vue'

/** 和 antd 一样：每敲一下都触发 change */
const AInput = {
  props: ['value'],
  emits: ['update:value', 'change', 'blur'],
  template: `<input :value="value" @input="$emit('update:value', $event.target.value); $emit('change')" @blur="$emit('blur')" />`
}

async function show(): Promise<VueWrapper> {
  const wrapper = mount(SpeechTerms, {
    global: { plugins: [i18n], stubs: { 'a-input': AInput } }
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.api.getSpeechCorrection.mockResolvedValue({
    terms: [{ term: 'Niagara', heard: ['niagra', '尼亚加拉'] }],
    godotTerms: true
  })
})

describe('SpeechTerms', () => {
  it('加一行：中英文逗号、顿号都能隔开', async () => {
    const wrapper = await show()
    await wrapper.get('[data-testid="add-term"]').trigger('click')
    const inputs = wrapper.findAll('input')
    await inputs[2].setValue('李雷')
    await inputs[3].setValue('里雷,离雷，李磊、力雷')
    expect(mocks.api.setSpeechTerms).not.toHaveBeenCalled()
    await inputs[3].trigger('blur')
    expect(mocks.api.setSpeechTerms).toHaveBeenCalledOnce()
    expect(mocks.api.setSpeechTerms).toHaveBeenLastCalledWith([
      { term: 'Niagara', heard: ['niagra', '尼亚加拉'] },
      { term: '李雷', heard: ['里雷', '离雷', '李磊', '力雷'] }
    ])
  })

  it('没离开输入框就关掉页面，改的也存下来', async () => {
    const wrapper = await show()
    await wrapper.findAll('input')[0].setValue('Nanite')
    wrapper.unmount()
    expect(mocks.api.setSpeechTerms).toHaveBeenCalledOnce()
  })

  it('删掉就存', async () => {
    const wrapper = await show()
    await wrapper.get('.term button').trigger('click')
    expect(mocks.api.setSpeechTerms).toHaveBeenLastCalledWith([])
    expect(wrapper.find('.term').exists()).toBe(false)
  })

  it('开关没存上就弹回去，并说一声', async () => {
    mocks.api.setSpeechGodotTerms.mockRejectedValue(new Error('disk full'))
    const wrapper = await show()
    const toggle = wrapper.get('[role="switch"]')
    await toggle.trigger('click')
    await flushPromises()
    expect(toggle.attributes('aria-checked')).toBe('true')
    expect(mocks.error).toHaveBeenCalledOnce()
  })
})
