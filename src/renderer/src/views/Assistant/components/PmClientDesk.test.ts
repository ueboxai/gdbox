import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'

import PmClientDesk from './PmClientDesk.vue'
import { agentV3API } from '@renderer/api/agentV3'
import { message } from '@renderer/utils/messageManager'
import type { PmBrief, PmContract } from '@core/shared/pmContract'
import zhCN from '@renderer/i18n/locales/zh-CN'
import { clearPmBriefDraft } from './pmBriefDraft'

vi.mock('@renderer/api/agentV3', () => ({
  agentV3API: { pmRespond: vi.fn() }
}))
vi.mock('@renderer/utils/messageManager', () => ({
  message: { error: vi.fn() }
}))

const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhCN } })

function brief(overrides: Partial<PmBrief> = {}): PmBrief {
  return {
    version: 1,
    createdAt: 1,
    status: 'confirmed',
    confirmedAt: 2,
    sources: [],
    commitments: ['能正常登入'],
    outOfScope: [],
    protectedPaths: [],
    stages: [{ index: 1, title: '启动与世界', deliverable: '能登入选角', signoff: false }],
    decisions: [
      {
        id: 'd1',
        question: '地图 69 没有出口，允许管理传送吗？',
        options: ['允许管理传送', '只走正常出口'],
        recommended: 0,
        affectsStages: [1]
      }
    ],
    changes: [],
    changeAffectsStages: [],
    ...overrides
  }
}

function contract(overrides: Partial<PmBrief> = {}): PmContract {
  return { briefs: [brief(overrides)], reports: [] }
}

type Wrapper = ReturnType<typeof mount<typeof PmClientDesk>>

function render(overrides: Partial<PmBrief> = {}): Wrapper {
  return mount(PmClientDesk, {
    props: { contract: contract(overrides), sessionId: 's1' },
    global: { plugins: [i18n] }
  })
}

describe('PmClientDesk 决定卡的自由文本出口', () => {
  beforeEach(() => {
    clearPmBriefDraft('s1', brief())
    vi.mocked(agentV3API.pmRespond).mockReset()
    vi.mocked(agentV3API.pmRespond).mockResolvedValue({ success: true })
  })

  it('选项之外恒定给一个「其他」输入框', () => {
    const wrapper = render()
    expect(wrapper.find('input.pm-custom-input').exists()).toBe(true)
  })

  it('写了字按回车，自定义答案原样回传并告知项目经理', async () => {
    const wrapper = render()
    const input = wrapper.find('input.pm-custom-input')

    await input.setValue('走正常出口，但把 69 的出口修出来')
    await input.trigger('keydown.enter')

    await vi.waitFor(() =>
      expect(agentV3API.pmRespond).toHaveBeenCalledWith('s1', {
        kind: 'answer',
        version: 1,
        decisionId: 'd1',
        answer: '走正常出口，但把 69 的出口修出来'
      })
    )
    expect(wrapper.emitted('send')?.[0]?.[0]).toContain('走正常出口，但把 69 的出口修出来')
  })

  it('空字不送，免得把空答案记进合同', async () => {
    const wrapper = render()
    const input = wrapper.find('input.pm-custom-input')

    await input.setValue('   ')
    await input.trigger('keydown.enter')
    await wrapper.vm.$nextTick()

    expect(agentV3API.pmRespond).not.toHaveBeenCalled()
  })

  it('输入法选字时按回车不发送', async () => {
    const wrapper = render()
    const input = wrapper.find('input.pm-custom-input')

    await input.setValue('zou zheng chang')
    await input.trigger('keydown', { key: 'Enter', isComposing: true })
    await wrapper.vm.$nextTick()

    expect(agentV3API.pmRespond).not.toHaveBeenCalled()
  })

  it('发出去后清空，新一版里编号相同的问题不带上一版写的字', async () => {
    const wrapper = render()
    await wrapper.find('input.pm-custom-input').setValue('旧回答')
    await wrapper.find('input.pm-custom-input').trigger('keydown.enter')
    await vi.waitFor(() => expect(wrapper.emitted('send')).toHaveLength(1))
    const value = (): string =>
      wrapper.find<HTMLInputElement>('input.pm-custom-input').element.value
    await wrapper.setProps({ contract: contract() })
    expect(value()).toBe('')

    await wrapper.find('input.pm-custom-input').setValue('没发出去的字')
    await wrapper.setProps({ contract: contract({ version: 2 }) })
    expect(value()).toBe('')
  })

  it('没发成功时保留写的字', async () => {
    vi.mocked(agentV3API.pmRespond).mockResolvedValue({ success: false, error: '已作废' })
    const wrapper = render()
    await wrapper.find('input.pm-custom-input').setValue('走正常出口')
    await wrapper.find('input.pm-custom-input').trigger('keydown.enter')
    await vi.waitFor(() => expect(message.error).toHaveBeenCalled())
    await wrapper.vm.$nextTick()

    const input = wrapper.find<HTMLInputElement>('input.pm-custom-input')
    expect(input.element.value).toBe('走正常出口')
    expect(wrapper.emitted('send')).toBeUndefined()
  })

  it('开工前的确认单也能自己写，点开工时一起交', async () => {
    const wrapper = render({ status: 'pending', confirmedAt: undefined })
    await wrapper.find('input.pm-custom-input').setValue('修好 69 的出口')
    expect(wrapper.find('.pm-option.is-picked').exists()).toBe(false)

    await wrapper.find('.pm-actions button:last-child').trigger('click')
    await vi.waitFor(() =>
      expect(agentV3API.pmRespond).toHaveBeenCalledWith('s1', {
        kind: 'confirmBrief',
        version: 1,
        answers: { d1: '修好 69 的出口' }
      })
    )
  })

  it.each([
    ['开工', { status: 'pending', confirmedAt: undefined }, '.pm-actions button:last-child'],
    ['回答', {}, '.pm-actions button']
  ] as const)('%s成功后卡片立刻收起，不等合同读回来', async (_name, overrides, button) => {
    const wrapper = render(overrides)
    await wrapper.find(button).trigger('click')
    await vi.waitFor(() => expect(wrapper.emitted('send')).toHaveLength(1))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.pm-card').exists()).toBe(false)

    await wrapper.setProps({ contract: contract({ version: 2 }) })
    expect(wrapper.find('.pm-card').exists()).toBe(true)
  })

  it('开工没成功时卡片和写的字都还在', async () => {
    vi.mocked(agentV3API.pmRespond).mockResolvedValue({ success: false, error: '已作废' })
    const wrapper = render({ status: 'pending', confirmedAt: undefined })
    await wrapper.find('input.pm-custom-input').setValue('修好 69 的出口')
    await wrapper.find('.pm-actions button:last-child').trigger('click')
    await vi.waitFor(() => expect(agentV3API.pmRespond).toHaveBeenCalled())
    await wrapper.vm.$nextTick()
    expect(wrapper.find<HTMLInputElement>('input.pm-custom-input').element.value).toBe(
      '修好 69 的出口'
    )
  })

  it('写了字又去点选项，以选项为准', async () => {
    const wrapper = render({ status: 'pending', confirmedAt: undefined })
    await wrapper.find('input.pm-custom-input').setValue('修好 69 的出口')
    await wrapper.findAll('.pm-option')[1].trigger('click')

    expect(wrapper.find<HTMLInputElement>('input.pm-custom-input').element.value).toBe('')
    expect(wrapper.find('.pm-option.is-picked').text()).toContain('只走正常出口')
  })
})
