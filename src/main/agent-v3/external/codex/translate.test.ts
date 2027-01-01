import { describe, expect, it } from 'vitest'

import { BOX_MCP_SERVER } from '../../capabilities/mcp/clientLinks'

import type { CodexItem } from './protocol'
import { CodexTranslator, describeTurnError, unwrapShell } from './translate'

const SHELL = '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command '

function setup(): {
  at: (ms: number) => void
  feed: (
    method: string,
    params: Record<string, unknown>
  ) => Array<[string, Record<string, unknown>]>
} {
  let clock = 1000
  const translator = new CodexTranslator('chat-1', () => clock)
  return {
    at: (ms) => {
      clock = ms
    },
    feed: (method, params) =>
      translator
        .translate({ method, params })
        .map((event) => [event.channel.replace('agent-v3:', ''), { ...event.payload }])
  }
}

const command: CodexItem = {
  type: 'commandExecution',
  id: 'exec-1',
  command: `${SHELL}"Set-Content -LiteralPath .\\\\hello.txt -Value 'hi'"`,
  cwd: 'H:\\Game',
  status: 'inProgress'
}

describe('unwrapShell', () => {
  it('去掉 PowerShell 外壳，里面一个字不少', () => {
    expect(unwrapShell(`${SHELL}"Set-Content -LiteralPath .\\\\a.txt -Value \\"hi\\""`)).toBe(
      'Set-Content -LiteralPath .\\a.txt -Value "hi"'
    )
    expect(unwrapShell(`${SHELL}'git status'`)).toBe('git status')
    expect(unwrapShell(`/bin/zsh -lc 'ls -la'`)).toBe('ls -la')
  })

  it('认不出外壳就原样返回', () => {
    expect(unwrapShell('git status && rm -rf build')).toBe('git status && rm -rf build')
  })
})

describe('CodexTranslator', () => {
  it('正文按增量推，完成时只补没推过的', () => {
    const { feed } = setup()
    expect(feed('item/agentMessage/delta', { itemId: 'm1', delta: '我来' })).toEqual([
      ['text', { sessionId: 'chat-1', text: '我来' }]
    ])
    expect(
      feed('item/completed', { item: { type: 'agentMessage', id: 'm1', text: '我来看看' } })
    ).toEqual([['text', { sessionId: 'chat-1', text: '看看' }]])
    expect(
      feed('item/completed', { item: { type: 'agentMessage', id: 'm1', text: '我来看看' } })
    ).toEqual([])
  })

  it('连着两段话之间隔一行，中间有工具就不用隔', () => {
    const { feed } = setup()
    feed('item/agentMessage/delta', { itemId: 'm1', delta: '一' })
    expect(feed('item/agentMessage/delta', { itemId: 'm2', delta: '二' })[0][1].text).toBe('\n\n二')
    feed('item/started', { item: command })
    expect(feed('item/agentMessage/delta', { itemId: 'm3', delta: '三' })[0][1].text).toBe('三')
  })

  it('命令：开始、过程、结果', () => {
    const { at, feed } = setup()
    expect(feed('item/started', { item: command })).toEqual([
      [
        'tool-call',
        {
          sessionId: 'chat-1',
          toolCallId: 'exec-1',
          toolName: 'run_shell_command',
          args: { command: "Set-Content -LiteralPath .\\hello.txt -Value 'hi'", cwd: 'H:\\Game' }
        }
      ]
    ])
    const output = (delta: string): Array<[string, Record<string, unknown>]> =>
      feed('item/commandExecution/outputDelta', { itemId: 'exec-1', delta })
    expect(output('第一行\n第二行\n')[0][1].partial).toEqual({
      content: [{ type: 'text', text: '第二行' }]
    })
    expect(output('第三行\n')).toEqual([])
    at(2000)
    expect(output('第四行')[0][0]).toBe('tool-progress')

    const [[channel, result]] = feed('item/completed', {
      item: { ...command, status: 'completed', aggregatedOutput: 'boom', exitCode: 1 }
    })
    expect(channel).toBe('tool-result')
    expect(result).toMatchObject({ toolCallId: 'exec-1', isError: true, text: 'boom' })
  })

  it('一次改多个文件，每个文件一行', () => {
    const { feed } = setup()
    const item: CodexItem = {
      type: 'fileChange',
      id: 'f1',
      status: 'inProgress',
      changes: [
        { path: 'a.cpp', kind: { type: 'add' }, diff: 'x\n' },
        { path: 'b.cpp', kind: { type: 'update' }, diff: '-x\n+y\n' }
      ]
    }
    expect(
      feed('item/started', { item }).map(([, event]) => [event.toolCallId, event.toolName])
    ).toEqual([
      ['f1:0', 'write_local_file'],
      ['f1:1', 'edit_local_file']
    ])
    expect(feed('item/completed', { item: { ...item, status: 'declined' } })).toHaveLength(2)
  })

  it('盒子自己的工具用原名，别家的带上服务名', () => {
    const { feed } = setup()
    const call = (server: string, tool: string): unknown =>
      feed('item/started', {
        item: { type: 'mcpToolCall', id: `${server}-${tool}`, server, tool, arguments: { a: 1 } }
      })[0][1].toolName
    expect(call(BOX_MCP_SERVER, 'box_status')).toBe('box_status')
    expect(call('github', 'list_issues')).toBe('mcp_github_list_issues')
  })

  it('MCP 工具的文字结果带出来', () => {
    const { feed } = setup()
    const events = feed('item/completed', {
      item: {
        type: 'mcpToolCall',
        id: 't1',
        server: BOX_MCP_SERVER,
        tool: 'box_status',
        status: 'completed',
        arguments: {},
        result: { content: [{ type: 'text', text: '没有正在运行的Godot 编辑器。' }] }
      }
    })
    // 只收到完成也要先补一条开始，不然界面上没有那一行可以更新
    expect(events.map(([channel]) => channel)).toEqual(['tool-call', 'tool-result'])
    expect(events[1][1]).toMatchObject({ isError: false, text: '没有正在运行的Godot 编辑器。' })
  })

  it('中途停止时，没等到结果的工具一并收掉', () => {
    const { feed } = setup()
    feed('item/started', { item: command })
    const events = feed('turn/completed', { turn: { id: 't', status: 'interrupted' } })
    expect(events.map(([channel]) => channel)).toEqual(['tool-result', 'stopped'])
    expect(events[0][1]).toMatchObject({ toolCallId: 'exec-1', isError: true })
  })

  it('失败的一轮带上原因和状态码', () => {
    const { feed } = setup()
    const error = {
      message: 'rate limited',
      codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 429 } }
    }
    expect(feed('turn/completed', { turn: { id: 't', status: 'failed', error } })).toEqual([
      [
        'error',
        { sessionId: 'chat-1', message: 'rate limited', detail: 'rate limited', statusCode: 429 }
      ]
    ])
    expect(describeTurnError(null).message).toBe('Codex turn failed')
  })

  it('计划更新成盒子的计划卡片', () => {
    const { feed } = setup()
    const events = feed('turn/plan/updated', {
      plan: [
        { step: '读代码', status: 'completed' },
        { step: '改代码', status: 'inProgress' }
      ]
    })
    expect(events[1]).toMatchObject([
      'tool-result',
      {
        toolName: 'update_plan',
        details: {
          items: [
            { content: '读代码', status: 'completed' },
            { content: '改代码', status: 'in_progress' }
          ]
        }
      }
    ])
  })

  it('用量里已缓存的不重复算进输入', () => {
    const { feed } = setup()
    const events = feed('thread/tokenUsage/updated', {
      tokenUsage: {
        last: {
          totalTokens: 30766,
          inputTokens: 30674,
          cachedInputTokens: 14080,
          outputTokens: 92
        },
        modelContextWindow: 258400
      }
    })
    expect(events[0][1]).toMatchObject({ tokens: 30766, contextWindow: 258400 })
    expect(events[1][1]).toMatchObject({ input: 16594, cacheRead: 14080, output: 92 })
  })

  it('只有插话才回执', () => {
    const { feed } = setup()
    const content = [{ type: 'text', text: '改成蓝色' }]
    expect(feed('item/started', { item: { type: 'userMessage', id: 'u1', content } })).toEqual([])
    expect(
      feed('item/started', { item: { type: 'userMessage', id: 'u2', clientId: 's1', content } })
    ).toEqual([['user-message', { sessionId: 'chat-1', text: '改成蓝色', steerId: 's1' }]])
  })
})
