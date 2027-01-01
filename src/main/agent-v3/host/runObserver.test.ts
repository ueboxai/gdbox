import { describe, expect, it, vi } from 'vitest'

import { describeApproval, notifyAgentRun, observeAgentRuns, toRunSignal } from './runObserver'

describe('toRunSignal', () => {
  it('认出七种值得旁路知道的事', () => {
    expect(toRunSignal({ channel: 'agent-v3:start', payload: { sessionId: 's' } })).toEqual({
      type: 'started',
      sessionId: 's'
    })
    expect(
      toRunSignal({ channel: 'agent-v3:text', payload: { sessionId: 's', text: '好了' } })
    ).toEqual({ type: 'text', sessionId: 's', text: '好了' })
    expect(
      toRunSignal({
        channel: 'agent-v3:tool-call',
        payload: { sessionId: 's', toolCallId: 'c1', toolName: 'blueprint_compile', args: {} }
      })
    ).toEqual({ type: 'tool', sessionId: 's', toolName: 'blueprint_compile' })
    expect(toRunSignal({ channel: 'agent-v3:done', payload: { sessionId: 's' } })).toEqual({
      type: 'done',
      sessionId: 's'
    })
    expect(toRunSignal({ channel: 'agent-v3:stopped', payload: { sessionId: 's' } })).toEqual({
      type: 'stopped',
      sessionId: 's'
    })
    expect(
      toRunSignal({ channel: 'agent-v3:error', payload: { sessionId: 's', message: '炸了' } })
    ).toEqual({ type: 'error', sessionId: 's', message: '炸了' })
  })

  it('工具开始带上对什么做的，跑完报一声；update_plan 跑完带上清单', () => {
    expect(
      toRunSignal({
        channel: 'agent-v3:tool-call',
        payload: {
          sessionId: 's',
          toolCallId: 'c1',
          toolName: 'edit_local_file',
          args: { path: 'scripts/player.gd' }
        }
      })
    ).toEqual({
      type: 'tool',
      sessionId: 's',
      toolName: 'edit_local_file',
      target: 'scripts/player.gd'
    })
    const result = (toolName: string, details: unknown, isError = false): unknown =>
      toRunSignal({
        channel: 'agent-v3:tool-result',
        payload: { sessionId: 's', toolCallId: 'c1', toolName, isError, text: '', details }
      })
    expect(result('edit_local_file', { items: [] })).toEqual({
      type: 'tool-done',
      sessionId: 's',
      toolName: 'edit_local_file'
    })
    const items = [{ content: '搭场景', status: 'in_progress' }]
    expect(result('update_plan', { items })).toEqual({
      type: 'tool-done',
      sessionId: 's',
      toolName: 'update_plan',
      plan: items
    })
    expect(result('update_plan', { items }, true)).toEqual({
      type: 'tool-done',
      sessionId: 's',
      toolName: 'update_plan'
    })
  })

  it('长工具的进度取出那一行字：团队队员在干什么就靠它；没字的不报', () => {
    expect(
      toRunSignal({
        channel: 'agent-v3:tool-progress',
        payload: {
          sessionId: 's',
          toolCallId: 'c1',
          toolName: 'team_send',
          partial: { content: [{ type: 'text', text: '阿星 · 调用 write_local_file a.gd' }] }
        }
      })
    ).toEqual({
      type: 'progress',
      sessionId: 's',
      toolName: 'team_send',
      text: '阿星 · 调用 write_local_file a.gd'
    })
    expect(
      toRunSignal({
        channel: 'agent-v3:tool-progress',
        payload: { sessionId: 's', toolCallId: 'c1', toolName: 'team_send', partial: {} }
      })
    ).toBeNull()
  })

  it('渲染层专属的那些通道不进旁路 —— token 用量对观察者毫无意义', () => {
    expect(
      toRunSignal({
        channel: 'agent-v3:context-usage',
        payload: { sessionId: 's', tokens: 1, contextWindow: 2, compactAt: 1 }
      })
    ).toBeNull()
    expect(
      toRunSignal({
        channel: 'agent-v3:compacting',
        payload: { sessionId: 's', tokensBefore: 10 }
      })
    ).toBeNull()
  })
})

describe('observeAgentRuns', () => {
  it('退订之后不再收 —— 不摘的话开第二路语音会有两个观察者在收', () => {
    const seen: string[] = []
    const off = observeAgentRuns((signal) => seen.push(signal.type))

    notifyAgentRun({ type: 'done', sessionId: 's' })
    off()
    notifyAgentRun({ type: 'done', sessionId: 's' })

    expect(seen).toEqual(['done'])
  })

  it('观察者抛错不能把 agent 带崩 —— 它是旁路，出问题该死的是它自己', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const survivor = vi.fn()
    const offAngry = observeAgentRuns(() => {
      throw new Error('语音会话已断')
    })
    const offGood = observeAgentRuns(survivor)

    expect(() => notifyAgentRun({ type: 'done', sessionId: 's' })).not.toThrow()
    // 前一个抛了错，后一个照样要收到
    expect(survivor).toHaveBeenCalledOnce()

    offAngry()
    offGood()
    warn.mockRestore()
  })
})

describe('describeApproval', () => {
  it('命令给全文，多行也不截成一行', () => {
    expect(describeApproval({ command: 'git add .\ngit push --force', cwd: 'H:\\Game' })).toEqual({
      detail: 'git add .\ngit push --force',
      cwd: 'H:\\Game'
    })
    const script =
      'import unreal\n# 整理资产\nunreal.EditorAssetLibrary.delete_directory("/Game/Old")'
    expect(describeApproval({ script, target: '/Game' })).toEqual({ detail: script })
    expect(describeApproval({ code: script })).toEqual({ detail: script })
    expect(describeApproval({ path: '/Game/Foo' })).toEqual({ detail: '/Game/Foo' })
    expect(describeApproval(undefined)).toEqual({})
  })

  it('没有命令和路径的工具给出全部参数，理由单独放', () => {
    expect(describeApproval({ reason: '要写日志', permissions: { network: true } })).toEqual({
      reason: '要写日志',
      detail: JSON.stringify({ permissions: { network: true } }, null, 2)
    })
  })

  it('太长时截断，并写明原来有多长', () => {
    expect(describeApproval({ command: 'a'.repeat(3000) }).detail).toBe(
      `${'a'.repeat(2000)}… (3000)`
    )
  })
})
