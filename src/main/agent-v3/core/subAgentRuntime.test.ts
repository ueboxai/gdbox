/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createModels } from '@earendil-works/pi-ai'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall
} from '@earendil-works/pi-ai/providers/faux'
import { z } from 'zod'
import { defineTool } from '../tools/defineTool'
import {
  EMPTY_TURN_USAGE,
  mergeTurnUsage,
  toTurnUsage,
  type AgentTurnUsage
} from '../../../shared/agentUsage'
import { readSubtaskEvent, type SubtaskEvent } from '../../../shared/agentProgress'
import { createProjectionState, projectEvent } from '../host/eventBridge'

const resolveModel = vi.hoisted(() => vi.fn())
const buildTools = vi.hoisted(() => vi.fn(() => [] as unknown[]))
const subtaskModel = vi.hoisted(() => vi.fn())
vi.mock('./subtaskModel', () => ({ readSubtaskModel: subtaskModel }))
vi.mock('./streamFn', () => ({ resolveAgentModel: resolveModel }))
vi.mock('../tools/registry', () => ({ buildAllTools: buildTools }))
vi.mock('../tools/builtin/browser', () => ({ createBrowserTools: () => [] }))
vi.mock('../capabilities/skills', () => ({
  applySkillLearningMode: (skills: unknown[]) => skills,
  discoverEnabledSkills: async () => [],
  createSkillTools: () => [],
  buildSkillsSection: () => '',
  buildSkillLearningSection: () => ''
}))
vi.mock('electron', () => ({ app: { getPath: () => '' } }))
vi.mock('../../appSettingsManager', () => ({
  appSettingsManager: { getSettings: () => ({ agentToolSearchEnabled: false }) }
}))

import { createUnrealAgent, NoConclusionError, runSubAgent } from './createAgent'
import { createTaskTool, type SubtaskChange } from '../tools/builtin/task'

const faux = fauxProvider({ tokensPerSecond: 100000 })
const models = createModels()
models.setProvider(faux.provider)
const runtime = {
  selection: {
    providerId: 'faux',
    modelId: faux.getModel().id,
    role: 'agent',
    model: faux.getModel()
  },
  models,
  summaryModel: faux.getModel(),
  streamFn: models.streamSimple.bind(models)
}
const parent = { sessionId: 'parent', ueConnected: false, skills: [] }

beforeEach(() => {
  resolveModel.mockReset().mockResolvedValue(runtime)
  buildTools.mockReset().mockReturnValue([])
  subtaskModel.mockReset().mockResolvedValue(undefined)
})

describe('真实子任务运行边界', () => {
  it.each([false, true])('每轮交回含工具结果的记忆，结束时交最终版（取消=%s）', async (stop) => {
    const controller = new AbortController()
    const checkpoints: AgentMessage[][] = []
    let duringSecond: AgentMessage[][] = []
    buildTools.mockReturnValue([
      defineTool({
        name: 'read_state',
        namespace: 'asset',
        description: 'read',
        input: z.object({ step: z.number() }),
        risk: 'safe',
        execute: async ({ step }) => {
          if (step === 2) {
            duringSecond = checkpoints.slice()
            if (stop) controller.abort()
          }
          return { text: `read ${step}` }
        }
      })
    ])
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('read_state', { step: 1 }, { id: 'r1' })]),
      fauxAssistantMessage([fauxToolCall('read_state', { step: 2 }, { id: 'r2' })]),
      fauxAssistantMessage('done')
    ])
    const running = runSubAgent(parent, {
      prompt: 'read twice',
      seedMessages: [],
      signal: controller.signal,
      keepMessages: (messages) => checkpoints.push(messages.slice())
    })
    if (stop) await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    else await expect(running).resolves.toMatchObject({ text: 'done' })

    expect(duringSecond).toHaveLength(1)
    expect(duringSecond[0]?.at(-1)).toMatchObject({ role: 'toolResult', toolCallId: 'r1' })
    expect(checkpoints.length).toBeGreaterThan(duringSecond.length)
    expect(checkpoints.at(-1)?.length).toBeGreaterThan(duringSecond[0]!.length)
    if (!stop) {
      expect(checkpoints.at(-1)?.at(-1)).toMatchObject({
        role: 'assistant',
        content: [{ type: 'text', text: 'done' }]
      })
    }
  })

  it('主循环调 task，最终用量正好是两次主模型请求与一次子模型请求之和', async () => {
    const usage: AgentTurnUsage[] = []
    const { agent } = await createUnrealAgent({
      ...parent,
      onSubAgentUsage: (part) => usage.push(part)
    })
    const state = createProjectionState()
    agent.subscribe((event) => {
      for (const item of projectEvent(event, parent.sessionId, state)) {
        if (item.channel === 'agent-v3:turn-usage') usage.push(item.payload)
      }
    })
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('task', { prompt: 'check', context_mode: 'fresh' })]),
      fauxAssistantMessage('child result'),
      fauxAssistantMessage('parent result')
    ])
    await agent.prompt('delegate')
    const main = agent.state.messages.flatMap((message) =>
      message.role === 'assistant' ? [toTurnUsage(message.usage)] : []
    )
    const task = agent.state.messages.find((message) => message.role === 'toolResult')
    expect(main).toHaveLength(2)
    expect(usage).toHaveLength(3)
    const child = usage[1]
    expect(child.total).toBeGreaterThan(0)
    expect(task?.details).toMatchObject({ usage: child })
    expect(usage.reduce(mergeTurnUsage, EMPTY_TURN_USAGE)).toEqual(
      mergeTurnUsage(mergeTurnUsage(main[0], main[1]), child)
    )
  })

  it('子任务每一步的参数、返回和说的话都随进度送到界面', async () => {
    const steps: SubtaskEvent[] = []
    const texts: string[] = []
    buildTools.mockReturnValue([
      defineTool({
        name: 'read_state',
        namespace: 'asset',
        description: 'read',
        input: z.object({ path: z.string() }),
        risk: 'safe',
        execute: async () => ({ text: '半径 800' })
      })
    ])
    const { agent } = await createUnrealAgent(parent)
    const state = createProjectionState()
    agent.subscribe((event) => {
      for (const item of projectEvent(event, parent.sessionId, state)) {
        if (item.channel !== 'agent-v3:tool-progress') continue
        const partial = item.payload.partial as {
          content: Array<{ text?: string }>
          details?: unknown
        }
        const step = readSubtaskEvent(partial.details)
        if (step) steps.push(step)
        texts.push(partial.content.map((block) => block.text ?? '').join(''))
      }
    })
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('task', { prompt: 'check', context_mode: 'fresh' })]),
      fauxAssistantMessage([
        fauxText('先看灯光'),
        fauxToolCall('read_state', { path: '/Game/Lamp' }, { id: 'r1' })
      ]),
      fauxAssistantMessage('都正常'),
      fauxAssistantMessage('parent result')
    ])
    await agent.prompt('delegate')

    expect(steps).toMatchObject([
      { kind: 'say', text: '先看灯光' },
      { kind: 'call', id: 'r1', toolName: 'read_state', args: { path: '/Game/Lamp' } },
      { kind: 'result', id: 'r1', isError: false, text: '半径 800' },
      { kind: 'say', text: '都正常' }
    ])
    expect(steps.at(-1)?.tokens).toBeGreaterThan(0)
    // 只有细节的那一步不带文字，进度条和语音不会多念一句
    expect(texts).toEqual(['先看灯光', '调用 read_state /Game/Lamp', '', '都正常'])
  })

  it('并行子任务只上报新回包，继承来的历史和结果汇总不重复计入', async () => {
    const usage: AgentTurnUsage[] = []
    const ctx = { ...parent, onSubAgentUsage: (part: AgentTurnUsage) => usage.push(part) }
    const seed = fauxAssistantMessage('history')
    seed.usage = { ...seed.usage, input: 999999 }
    faux.setResponses([fauxAssistantMessage('first'), fauxAssistantMessage('second')])
    const results = await Promise.all(
      ['one', 'two'].map((prompt) => runSubAgent(ctx, { prompt, seedMessages: [seed] }))
    )
    expect(usage).toHaveLength(2)
    const total = usage.reduce(mergeTurnUsage, EMPTY_TURN_USAGE)
    expect(total.total).toBeGreaterThan(0)
    expect(total.input).toBeLessThan(999999)
    expect(total).toEqual(mergeTurnUsage(results[0].usage!, results[1].usage!))
  })

  it('同一对话的子任务共用 prompt_cache_key，会话 id 仍各用各的；主对话不改', async () => {
    const sent: Array<{ sessionId?: string; key: unknown }> = []
    const streamFn: typeof runtime.streamFn = (model, context, options) => {
      const body = { prompt_cache_key: options?.sessionId, tools: [] }
      const record = async (): Promise<void> => {
        const next = (await options?.onPayload?.(body, model)) ?? body
        sent.push({
          sessionId: options?.sessionId,
          key: (next as typeof body).prompt_cache_key
        })
      }
      void record()
      return models.streamSimple(model, context, options)
    }
    resolveModel.mockResolvedValue({ ...runtime, streamFn })
    faux.setResponses(['a', 'b', 'c', 'd'].map((text) => fauxAssistantMessage(text)))

    await runSubAgent(parent, { prompt: 'one', seedMessages: [] })
    await runSubAgent(parent, { prompt: 'two', seedMessages: [] })
    await runSubAgent({ ...parent, sessionId: 'other' }, { prompt: 'three', seedMessages: [] })
    const { agent } = await createUnrealAgent(parent)
    await agent.prompt('main')

    const [one, two, other, main] = sent
    expect(two.key).toBe(one.key)
    expect(two.sessionId).not.toBe(one.sessionId)
    expect(other.key).not.toBe(one.key)
    expect(main.key).toBe(main.sessionId)
  })

  it('子任务中途报错，之前工具调用的消耗已上报给父对话', async () => {
    const onSubAgentUsage = vi.fn()
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('missing_tool', {}, { id: 'first' })]),
      fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'provider failed' })
    ])
    await expect(
      runSubAgent({ ...parent, onSubAgentUsage }, { prompt: 'work', seedMessages: [] })
    ).rejects.toThrow('provider failed')
    expect(onSubAgentUsage.mock.calls[0][0].total).toBeGreaterThan(0)
  })

  it.each([false, true])(
    '父会话运行中收紧只读，子任务后续不能写入（免审批=%s）',
    async (withoutApproval) => {
      let readOnly = false
      const write = vi.fn(async () => ({ text: 'written' }))
      buildTools.mockReturnValue([
        defineTool({
          name: 'read_state',
          namespace: 'asset',
          description: 'read',
          input: z.object({}),
          risk: 'safe',
          execute: async () => {
            readOnly = true
            return { text: 'read' }
          }
        }),
        defineTool({
          name: 'write_state',
          namespace: 'asset',
          description: 'write',
          input: z.object({}),
          risk: 'mutating',
          execute: write
        })
      ])
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall('read_state', {}, { id: 'read' })]),
        fauxAssistantMessage([fauxToolCall('write_state', {}, { id: 'write' })]),
        fauxAssistantMessage('read-only respected')
      ])
      const result = await runSubAgent(
        { ...parent, isReadOnly: () => readOnly, requestApproval: async () => 'approve' as const },
        { prompt: 'read then write', seedMessages: [], withoutApproval }
      )
      expect(readOnly).toBe(true)
      expect(write).not.toHaveBeenCalled()
      expect(result.text).toBe('read-only respected')
    }
  )
  it('模型失败必须让 task 报错，即使 prompt 正常返回', async () => {
    faux.setResponses([
      fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'provider failed' })
    ])
    const task = createTaskTool({
      getParentMessages: () => [],
      runSubAgent: (input) => runSubAgent(parent, input)
    })
    await expect(task.execute('t', { prompt: 'work', context_mode: 'fresh' })).rejects.toThrow(
      'provider failed'
    )
  })

  it('初始化期间取消，不能继续发模型请求', async () => {
    let ready: (value: typeof runtime) => void = () => {}
    resolveModel.mockReturnValueOnce(
      new Promise((resolve) => {
        ready = resolve
      })
    )
    faux.setResponses([fauxAssistantMessage('should not run')])
    const controller = new AbortController()
    const running = runSubAgent(parent, {
      prompt: 'work',
      seedMessages: [],
      signal: controller.signal
    })
    controller.abort()
    ready(runtime)
    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    expect(faux.getPendingResponseCount()).toBe(1)
  })

  it('已取消的任务不能开始初始化', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      runSubAgent(parent, { prompt: 'work', seedMessages: [], signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(resolveModel).not.toHaveBeenCalled()
  })

  it('正常子任务返回最终结论', async () => {
    faux.setResponses([fauxAssistantMessage('done')])
    expect(await runSubAgent(parent, { prompt: 'work', seedMessages: [] })).toMatchObject({
      text: 'done'
    })
  })

  it('结果带上实际回话的模型', async () => {
    faux.setResponses([fauxAssistantMessage('done')])
    const result = await runSubAgent(parent, { prompt: 'work', seedMessages: [] })
    expect(result.models).toEqual([faux.getModel().id])
  })

  it('设置里绑了子任务模型，子任务钉在它上面', async () => {
    subtaskModel.mockResolvedValue({ providerId: 'ds', modelId: 'deepseek-chat' })
    faux.setResponses([fauxAssistantMessage('done')])
    await runSubAgent(
      { ...parent, modelRequest: { pin: { providerId: 'codex', modelId: 'gpt-5' } } },
      { prompt: 'work', seedMessages: [] }
    )
    expect(resolveModel.mock.calls[0][0]).toMatchObject({
      pin: { providerId: 'ds', modelId: 'deepseek-chat' }
    })
  })

  it('没绑子任务模型，子任务跟主对话用同一个', async () => {
    faux.setResponses([fauxAssistantMessage('done')])
    await runSubAgent(
      { ...parent, modelRequest: { pin: { providerId: 'codex', modelId: 'gpt-5' } } },
      { prompt: 'work', seedMessages: [] }
    )
    expect(resolveModel.mock.calls[0][0]).toMatchObject({
      pin: { providerId: 'codex', modelId: 'gpt-5' }
    })
  })

  it('调用方点名的模型盖过设置里的子任务模型', async () => {
    subtaskModel.mockResolvedValue({ providerId: 'ds', modelId: 'deepseek-chat' })
    faux.setResponses([fauxAssistantMessage('done')])
    await runSubAgent(parent, {
      prompt: 'work',
      seedMessages: [],
      model: { providerId: 'kimi', modelId: 'k2' }
    })
    expect(resolveModel.mock.calls[0][0]).toMatchObject({
      pin: { providerId: 'kimi', modelId: 'k2' }
    })
  })

  /**
   * 真机上出过的事：队员把 32k 输出额度全花在思考上，最后一条被截断、一个字没有，
   * 往前找到的是半路那句「CONTRACT.md 出现了，让我读它」，团队面板把它当成果上架
   */
  it('最后一条被截断，不拿前面半路的话当结论', async () => {
    buildTools.mockReturnValue([
      defineTool({
        name: 'read_state',
        namespace: 'asset',
        description: 'read',
        input: z.object({}),
        risk: 'safe',
        execute: async () => ({ text: 'read' })
      })
    ])
    faux.setResponses([
      fauxAssistantMessage([fauxText('让我读它'), fauxToolCall('read_state', {}, { id: 'r1' })]),
      fauxAssistantMessage([], { stopReason: 'length' })
    ])
    await expect(runSubAgent(parent, { prompt: 'work', seedMessages: [] })).rejects.toThrow(
      '被截断'
    )
  })

  it('最后一条没有文字，算没交回结论', async () => {
    faux.setResponses([fauxAssistantMessage([])])
    const run = runSubAgent(parent, { prompt: 'work', seedMessages: [] })
    await expect(run).rejects.toThrow('没有交回结论')
    // 目标复核靠这个类型认出「没给裁决」，按警告收住，不算主对话出错
    await expect(run).rejects.toBeInstanceOf(NoConclusionError)
  })

  /**
   * 真机上出过的事：prompt 开头写着「纯只读评审，严禁调用任何写工具」并列全了
   * 工具名，子 agent 照样改了 6 个 Actor 的位置并存盘。文字拦不住工具，
   * 只有工具清单里没有才拦得住。
   */
  it('read_only 的子任务手里根本没有写工具', async () => {
    const write = vi.fn(async () => ({ text: 'written' }))
    buildTools.mockReturnValue([
      defineTool({
        name: 'read_state',
        namespace: 'asset',
        description: 'read',
        input: z.object({}),
        risk: 'safe',
        execute: async () => ({ text: 'read' })
      }),
      defineTool({
        name: 'write_state',
        namespace: 'asset',
        description: 'write',
        input: z.object({}),
        risk: 'mutating',
        execute: write
      })
    ])
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('write_state', {}, { id: 'write' })]),
      fauxAssistantMessage('reviewed without touching anything')
    ])

    const result = await runSubAgent(parent, {
      prompt: 'review the scene',
      seedMessages: [],
      readOnly: true
    })

    expect(write).not.toHaveBeenCalled()
    expect(result.readOnly).toBe(true)
    expect(result.writeToolCalls).toEqual({})
  })

  it('写操作按工具名记账，只读工具不进账', async () => {
    const write = vi.fn(async () => ({ text: 'written' }))
    buildTools.mockReturnValue([
      defineTool({
        name: 'read_state',
        namespace: 'asset',
        description: 'read',
        input: z.object({}),
        risk: 'safe',
        execute: async () => ({ text: 'read' })
      }),
      defineTool({
        name: 'write_state',
        namespace: 'asset',
        description: 'write',
        input: z.object({}),
        risk: 'mutating',
        execute: write
      })
    ])
    faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall('read_state', {}, { id: 'r1' }),
        fauxToolCall('write_state', {}, { id: 'w1' })
      ]),
      fauxAssistantMessage([fauxToolCall('write_state', {}, { id: 'w2' })]),
      fauxAssistantMessage('done')
    ])

    const result = await runSubAgent(parent, { prompt: 'work', seedMessages: [] })

    expect(result.writeToolCalls).toEqual({ write_state: 2 })
  })

  it('写操作原样交回给界面，带上写文件的快照', async () => {
    const fileChange = { path: 'D:/p/a.h', before: '', after: 'x', created: true }
    buildTools.mockReturnValue([
      defineTool({
        name: 'read_state',
        namespace: 'asset',
        description: 'read',
        input: z.object({}),
        risk: 'safe',
        execute: async () => ({ text: 'read' })
      }),
      defineTool({
        name: 'write_state',
        namespace: 'asset',
        description: 'write',
        input: z.object({ path: z.string() }),
        risk: 'mutating',
        execute: async () => ({ text: 'written', details: { fileChange, undoable: false } })
      })
    ])
    faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall('read_state', {}, { id: 'r1' }),
        fauxToolCall('write_state', { path: 'D:/p/a.h' }, { id: 'w1' })
      ]),
      fauxAssistantMessage('done')
    ])

    const result = await runSubAgent(parent, { prompt: 'work', seedMessages: [] })

    expect(result.changes).toEqual([
      {
        toolName: 'write_state',
        args: { path: 'D:/p/a.h' },
        risk: 'mutating',
        isError: false,
        fileChange,
        result: { undoable: false }
      }
    ])
  })

  it('子任务被停下时，已经写下的东西留在调用方给的记录里', async () => {
    const controller = new AbortController()
    const onSubAgentUsage = vi.fn()
    buildTools.mockReturnValue([
      defineTool({
        name: 'write_state',
        namespace: 'asset',
        description: 'write',
        input: z.object({ path: z.string() }),
        risk: 'mutating',
        execute: async () => {
          controller.abort()
          return { text: 'written' }
        }
      })
    ])
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('write_state', { path: 'D:/p/a.h' }, { id: 'w1' })]),
      fauxAssistantMessage('done')
    ])
    const changes: SubtaskChange[] = []

    await expect(
      runSubAgent(
        { ...parent, onSubAgentUsage },
        {
          prompt: 'work',
          seedMessages: [],
          changes,
          signal: controller.signal
        }
      )
    ).rejects.toThrow()

    expect(onSubAgentUsage.mock.calls[0][0].total).toBeGreaterThan(0)
    expect(changes.map((change) => [change.toolName, change.args])).toEqual([
      ['write_state', { path: 'D:/p/a.h' }]
    ])
  })

  /**
   * 子任务的结论是它自己写的，可能与事实不符（真机上三份报告互相矛盾）。
   * 审计那一行不是它写的，必须跟着结论一起进父 agent 的上下文。
   */
  it('task 把写操作审计拼进返回正文', async () => {
    buildTools.mockReturnValue([
      defineTool({
        name: 'write_state',
        namespace: 'asset',
        description: 'write',
        input: z.object({}),
        risk: 'mutating',
        execute: async () => ({ text: 'written' })
      })
    ])
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('write_state', {}, { id: 'w1' })]),
      fauxAssistantMessage('已修复：挪开了 14 个物件')
    ])
    const task = createTaskTool({
      getParentMessages: () => [],
      runSubAgent: (input) => runSubAgent(parent, input)
    })

    const outcome = await task.execute('t', { prompt: 'fix it', context_mode: 'fresh' })
    const text = outcome.content
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map((block) => block.text)
      .join('')

    expect(text).toContain('已修复：挪开了 14 个物件')
    expect(text).toContain('write_state ×1')
  })
})
