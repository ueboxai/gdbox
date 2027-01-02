import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'

import PmClientDesk from './PmClientDesk.vue'
import { agentV3API } from '@renderer/api/agentV3'
import type { PmBrief, PmContract } from '@core/shared/pmContract'
import zhCN from '@renderer/i18n/locales/zh-CN'

vi.mock('@renderer/api/agentV3', () => ({
  agentV3API: { pmRespond: vi.fn() }
}))
vi.mock('@renderer/utils/messageManager', () => ({
  message: { error: vi.fn() }
}))

const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhCN } })

function brief(): PmBrief {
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
    changeAffectsStages: []
  }
}

function contract(): PmContract {
  return { briefs: [brief()], reports: [] }
}

type Wrapper = ReturnType<typeof mount<typeof PmClientDesk>>

function render(): Wrapper {
  return mount(PmClientDesk, {
    props: { contract: contract(), sessionId: 's1' },
    global: { plugins: [i18n] }
  })
}

describe('PmClientDesk 决定卡的自由文本出口', () => {
  beforeEach(() => {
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
})
