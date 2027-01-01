import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import type { SubtaskEvent } from '@core/shared/agentProgress'

import type { AgentProcessItem } from './AgentProcessLog.types'
import AgentStepGroup from './AgentStepGroup.vue'
import { buildSubtaskView } from './agentSubtasks'
import SubtaskPane from './SubtaskPane.vue'
import { provideOpenSubtask } from '../composables/useSubtaskTabs'
import { defineComponent, h } from 'vue'

vi.mock('@renderer/services/imageViewer', () => ({ openImageViewer: vi.fn() }))

const stubs = {
  MarkdownRenderer: { props: ['content'], template: '<div class="md">{{ content }}</div>' },
  FileChangeCard: true
}

const call: AgentProcessItem = {
  type: 'tool-call',
  data: { id: 'sub', function: { name: 'task', arguments: '{"prompt":"检查点光源半径"}' } },
  timestamp: 1000
}

function step(event: SubtaskEvent, timestamp: number, message = ''): AgentProcessItem {
  return {
    type: 'notify-users',
    data: { message, notifyType: 'progress', toolCallId: 'sub', toolName: 'task', event },
    timestamp
  }
}

const running: AgentProcessItem[] = [
  call,
  step({ kind: 'say', text: '先看**全部**灯光' }, 1100, '子任务：先看**全部**灯光'),
  step(
    { kind: 'call', id: 'a', toolName: 'ue_get_actor', args: { name: 'Lamp_1' }, model: 'm-1' },
    1200,
    '子任务：调用 ue_get_actor Lamp_1'
  ),
  step(
    {
      kind: 'result',
      id: 'a',
      toolName: 'ue_get_actor',
      isError: false,
      text: '半径 800',
      tokens: 4200
    },
    1300
  )
]

describe('子任务面板', () => {
  it('按顺序显示它说的话和每一步，点开一步看得到返回', async () => {
    const lane = buildSubtaskView(running).lanes[0]
    expect(lane.steps).toBe(1)
    const wrapper = mount(SubtaskPane, { props: { lane }, global: { stubs } })

    expect(wrapper.find('.subtask-meta').text()).toContain('m-1')
    expect(wrapper.find('.subtask-meta').text()).toContain('4.2k')
    expect(wrapper.find('.md').text()).toBe('先看**全部**灯光')
    expect(wrapper.find('.step-summary').exists()).toBe(false)
    expect(wrapper.find('.step-target').text()).toBe('Lamp_1')
    await wrapper.find('.step-row-head').trigger('click')
    expect(wrapper.find('.step-raw').text()).toContain('半径 800')
    wrapper.unmount()
  })

  it('被停下时还没回来的那一步记成失败，不一直转圈', () => {
    const items = [
      call,
      step({ kind: 'call', id: 'b', toolName: 'ue_save', args: {} }, 1200, '子任务：调用 ue_save'),
      {
        type: 'tool-result' as const,
        data: { toolName: 'task', toolCallId: 'sub', isError: true, result: '已停止' },
        timestamp: 1500
      }
    ]
    const wrapper = mount(SubtaskPane, {
      props: { lane: buildSubtaskView(items).lanes[0] },
      global: { stubs }
    })
    expect(wrapper.find('.step-spin').exists()).toBe(false)
    expect(wrapper.find('.step-row.is-failed').exists()).toBe(true)
    expect(wrapper.text()).toContain('已停止')
  })

  it('早先的消息没有细节，照样列得出每一步', () => {
    const lane = buildSubtaskView([
      call,
      {
        type: 'notify-users',
        data: { message: '子任务：调用 ue_get_actor Lamp_1', toolCallId: 'sub', toolName: 'task' },
        timestamp: 1200
      }
    ]).lanes[0]
    const wrapper = mount(SubtaskPane, { props: { lane }, global: { stubs } })
    expect(wrapper.find('.step-target').text()).toBe('Lamp_1')
  })

  it('对话里不用展开就列着每一路，点一下交给右侧面板', async () => {
    const open = vi.fn()
    const Host = defineComponent({
      setup() {
        provideOpenSubtask(open)
        return () =>
          h(AgentStepGroup, { live: true, parts: [{ kind: 'process', key: 'p', items: running }] })
      }
    })
    const wrapper = mount(Host, { global: { stubs } })
    expect(wrapper.find('.step-lane-title').text()).toBe('检查点光源半径')
    await wrapper.find('.step-row-head').trigger('click')
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: 'sub@1000' }))
    expect(wrapper.find('.step-detail').exists()).toBe(false)
    wrapper.unmount()
  })
})
