import { mount, type VueWrapper } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { AgentModelGroup, AgentModelOption } from '../composables/agentModelSelection'

import AgentModelList from './AgentModelList.vue'

const option = (providerId: string, modelId: string): AgentModelOption => ({
  key: `${providerId}/${modelId}`,
  providerId,
  providerName: providerId,
  modelId,
  modelName: modelId.toUpperCase(),
  fullLabel: modelId
})
const group = (providerId: string, ...ids: string[]): AgentModelGroup => ({
  providerId,
  providerName: providerId,
  options: ids.map((id) => option(providerId, id))
})
const many = Array.from({ length: 13 }, (_, index) => `m${index}`)

function list(
  groups: AgentModelGroup[],
  selectedKey: string | null = null,
  verdictOf: () => 'fail' | null = () => null
): VueWrapper {
  return mount(AgentModelList, { props: { groups, selectedKey, verdictOf } })
}
const rows = (wrapper: VueWrapper): string[] =>
  wrapper.findAll('.option-name').map((row) => row.text())

describe('AgentModelList', () => {
  it('装了 Codex 才分栏，打开时停在选中的那一边', async () => {
    expect(
      list([group('openai', 'a')])
        .find('.app-segmented')
        .exists()
    ).toBe(false)
    const both = [group('openai', 'a'), group('codex-cli', 'x')]
    expect(rows(list(both, 'codex-cli/x'))).toEqual(['X'])
    const wrapper = list(both, 'openai/a')
    expect(rows(wrapper)).toEqual(['A'])
    await wrapper.findAll('.app-segmented__item')[1].trigger('click')
    expect(rows(wrapper)).toEqual(['X'])
  })

  it('聊过的 Codex 对话只剩一边，不分栏', () => {
    const wrapper = list([group('codex-cli', 'x')], 'codex-cli/x')
    expect(wrapper.find('.app-segmented').exists()).toBe(false)
    expect(rows(wrapper)).toEqual(['X'])
  })

  it('模型多了能搜，换栏时清掉', async () => {
    expect(
      list([group('openai', 'a')])
        .find('input')
        .exists()
    ).toBe(false)
    const wrapper = list([group('openai', ...many), group('codex-cli', 'x')])
    await wrapper.get('input').setValue('m12')
    expect(rows(wrapper)).toEqual(['M12'])
    await wrapper.get('input').setValue('zzz')
    expect(wrapper.find('.list-empty').exists()).toBe(true)
    const tabs = wrapper.findAll('.app-segmented__item')
    await tabs[1].trigger('click')
    await tabs[0].trigger('click')
    expect(rows(wrapper)).toHaveLength(13)
  })

  it('测过用不了的置灰并写明原因，但仍可点（点了会重测）', async () => {
    const wrapper = list([group('openai', 'a')], null, () => 'fail')
    const row = wrapper.get('.option')
    expect(row.classes()).toContain('unusable')
    expect(wrapper.find('.option-verdict').exists()).toBe(true)
    await row.trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual([option('openai', 'a')])
  })
})
