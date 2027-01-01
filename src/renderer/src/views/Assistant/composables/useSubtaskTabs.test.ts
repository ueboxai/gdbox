import { describe, expect, it } from 'vitest'
import { nextTick, ref, type Ref } from 'vue'

import type { AgentProcessItem } from '../components/AgentProcessLog.types'
import { useSubtaskTabs } from './useSubtaskTabs'

let nextSid = 0

function task(callId: string, prompt: string, timestamp: number): AgentProcessItem {
  return {
    type: 'tool-call',
    data: { id: callId, function: { name: 'task', arguments: JSON.stringify({ prompt }) } },
    timestamp
  }
}

function setup(): {
  sid: Ref<string>
  messages: Ref<Array<{ agentProcess?: AgentProcessItem[]; status?: string }>>
  review: Ref<object | undefined>
  others: Ref<boolean>
  tabs: ReturnType<typeof useSubtaskTabs>
} {
  const sid = ref(`subtask-${++nextSid}`)
  const messages = ref<Array<{ agentProcess?: AgentProcessItem[]; status?: string }>>([
    { agentProcess: [task('call_0', '检查灯光', 1000), task('call_1', '检查材质', 1001)] },
    // 有的网关每轮都从 call_0 数起
    { agentProcess: [task('call_0', '检查碰撞', 2000)] }
  ])
  const review = ref<object | undefined>(undefined)
  const others = ref(false)
  const tabs = useSubtaskTabs(sid, messages, review, () => others.value || !!review.value)
  return { sid, messages, review, others, tabs }
}

describe('useSubtaskTabs', () => {
  it('点一路开一个页签，再点同一路只切过去', () => {
    const { tabs } = setup()
    tabs.open({ id: 'call_0@1000', title: '' })
    tabs.open({ id: 'call_1@1001', title: '' })
    tabs.open({ id: 'call_0@1000', title: '' })
    expect(tabs.tabs.value.map((tab) => tab.title)).toEqual(['检查灯光', '检查材质'])
    expect(tabs.activeId.value).toBe('call_0@1000')
  })

  it('两轮的调用 id 相同时不串', () => {
    const { tabs } = setup()
    tabs.open({ id: 'call_0@2000', title: '' })
    expect(tabs.lane.value?.title).toBe('检查碰撞')
  })

  it('点了别的页签就让位；别的都关了又回到前面', () => {
    const { tabs, others } = setup()
    others.value = true
    tabs.open({ id: 'call_0@1000', title: '' })
    expect(tabs.activeId.value).toBe('call_0@1000')
    tabs.blur()
    expect(tabs.activeId.value).toBeNull()
    others.value = false
    expect(tabs.activeId.value).toBe('call_0@1000')
  })

  it('新打开一次审查，审查到前面', async () => {
    const { tabs, review } = setup()
    tabs.open({ id: 'call_0@1000', title: '' })
    review.value = { changes: [] }
    await nextTick()
    expect(tabs.activeId.value).toBeNull()
    expect(tabs.tabs.value).toHaveLength(1)
  })

  it('关掉在前面的那个，落到剩下的上；各对话各记各的；消息没了页签也没了', () => {
    const { tabs, sid, messages } = setup()
    const own = sid.value
    tabs.open({ id: 'call_0@1000', title: '' })
    tabs.open({ id: 'call_1@1001', title: '' })
    tabs.close('call_1@1001')
    expect(tabs.activeId.value).toBe('call_0@1000')
    sid.value = 'other'
    expect(tabs.tabs.value).toEqual([])
    sid.value = own
    messages.value = []
    expect(tabs.tabs.value).toEqual([])
    expect(tabs.activeId.value).toBeNull()
  })

  it('消息已经收尾、那一路没等到结果：不再算进行中', () => {
    const { tabs, messages } = setup()
    tabs.open({ id: 'call_0@2000', title: '' })
    expect(tabs.tabs.value[0].running).toBe(true)
    messages.value = messages.value.map((item) => ({ ...item, status: 'done' }))
    expect(tabs.tabs.value[0].running).toBe(false)
  })
})
