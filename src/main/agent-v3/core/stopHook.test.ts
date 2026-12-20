/** @vitest-environment node */
import type { AgentEvent, AgentMessage } from '@earendil-works/pi-agent-core'
import { describe, expect, it, vi } from 'vitest'

import { createStopHookListener } from './stopHook'

const turnEnd = (stopReason: string, toolResults: unknown[] = []): AgentEvent =>
  ({
    type: 'turn_end',
    message: { role: 'assistant', stopReason, content: [{ type: 'text', text: '做完了' }] },
    toolResults
  }) as unknown as AgentEvent

interface Harness {
  listener: ReturnType<typeof createStopHookListener>
  stop: ReturnType<typeof vi.fn>
  followUp: ReturnType<typeof vi.fn>
  state: { active: boolean }
}

function setup(continueReason?: string, queued = false): Harness {
  const stop = vi.fn(
    async (): Promise<{ continueReason?: string }> => (continueReason ? { continueReason } : {})
  )
  const followUp = vi.fn<(message: AgentMessage) => void>()
  const state = { active: false }
  const listener = createStopHookListener({
    hooks: { stop },
    hasQueued: () => queued,
    followUp,
    state
  })
  return { listener, stop, followUp, state }
}

describe('createStopHookListener', () => {
  it('只在真要收尾时问：还在调工具、出错、截断都不问', async () => {
    const { listener, stop } = setup('再查一遍')
    await listener(turnEnd('toolUse', [{}]))
    await listener(turnEnd('error'))
    await listener(turnEnd('length'))
    await listener({ type: 'agent_end', messages: [] } as unknown as AgentEvent)
    expect(stop).not.toHaveBeenCalled()
  })

  it('已经有东西排着（插话、目标复核的续跑）就不问，一次只排一条', async () => {
    const { listener, stop } = setup('再查一遍', true)
    await listener(turnEnd('stop'))
    expect(stop).not.toHaveBeenCalled()
  })

  it('hook 要它接着干：排一条续跑，下一次告诉脚本 stop_hook_active', async () => {
    const { listener, stop, followUp, state } = setup('还没编译')
    await listener(turnEnd('stop'))
    expect(stop).toHaveBeenCalledWith({ stopHookActive: false, lastAssistantMessage: '做完了' })
    expect(followUp).toHaveBeenCalledTimes(1)
    expect(String((followUp.mock.calls[0][0] as { content: unknown }).content)).toContain(
      '还没编译'
    )
    expect(state.active).toBe(true)

    await listener(turnEnd('stop'))
    expect(stop).toHaveBeenLastCalledWith({ stopHookActive: true, lastAssistantMessage: '做完了' })
  })

  it('hook 放行就结束，标记清掉', async () => {
    const { listener, followUp, state } = setup(undefined)
    state.active = true
    await listener(turnEnd('stop'))
    expect(followUp).not.toHaveBeenCalled()
    expect(state.active).toBe(false)
  })

  it('用户点了停：问完也不续跑', async () => {
    const controller = new AbortController()
    const { listener, followUp, stop } = setup('再来')
    stop.mockImplementation(async () => {
      controller.abort()
      return { continueReason: '再来' }
    })
    await listener(turnEnd('stop'), controller.signal)
    expect(followUp).not.toHaveBeenCalled()
  })
})

describe('续跑消息写明来源', () => {
  const contentOf = async (origin: 'personal' | 'project'): Promise<string> => {
    const { listener, stop, followUp } = setup('还没编译')
    stop.mockResolvedValue({ continueReason: '还没编译', origin })
    await listener(turnEnd('stop'))
    return String((followUp.mock.calls[0][0] as { content: unknown }).content)
  }

  it('个人 hook：说明是用户自己配的，照它说的继续', async () => {
    expect(await contentOf('personal')).toContain('用户自己配置的 Stop hook')
  })

  it('工程 hook：不说成用户本人的要求', async () => {
    const content = await contentOf('project')
    expect(content).toContain('工程里的 Stop hook')
    expect(content).not.toContain('用户自己配置')
  })
})
