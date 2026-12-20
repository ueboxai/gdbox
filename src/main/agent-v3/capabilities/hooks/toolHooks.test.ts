/**
 * @vitest-environment node
 *
 * hook 改参数靠的是 pi 的一个实现细节：交给 `beforeToolCall` 的 `args` 和随后交给
 * `execute` 的是同一个对象。这里用 pi 真实的 agent 循环（faux provider 编排模型）守住它 ——
 * 升级 pi 后这条红了，改参数就会静默失效：审批卡片显示改后的，执行的却是原来的。
 */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { Agent } from '@earendil-works/pi-agent-core'
import type { AgentMessage, AgentTool, BeforeToolCallContext } from '@earendil-works/pi-agent-core'
import { createModels, validateToolArguments } from '@earendil-works/pi-ai'
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall
} from '@earendil-works/pi-ai/providers/faux'

import { defineTool, type UnrealAgentTool } from '../../tools/defineTool'
import { applyUpdatedInput, assistantTextOf, createToolHookCalls } from './toolHooks'

function setup(
  beforeToolCall: (
    ctx: BeforeToolCallContext
  ) => Promise<{ block: true; reason: string } | undefined>
): { agent: Agent; tool: UnrealAgentTool<never>; executed: unknown[] } {
  const executed: unknown[] = []
  const tool = defineTool({
    name: 'save',
    namespace: 'test',
    risk: 'mutating',
    description: '测试保存',
    input: z.object({
      scope: z.enum(['touched', 'all', 'list']),
      assets: z.array(z.string()).optional()
    }),
    execute: async (args) => {
      executed.push(args)
      return { text: '存好了' }
    }
  }) as unknown as UnrealAgentTool<never>

  const faux = fauxProvider({ tokensPerSecond: 100_000 })
  const models = createModels()
  models.setProvider(faux.provider)
  const agent = new Agent({
    streamFn: (model, context, options) => models.streamSimple(model, context, options),
    sessionId: 'hooks',
    initialState: {
      model: faux.getModel(),
      systemPrompt: '测试',
      tools: [tool] as unknown as AgentTool<never>[]
    },
    toolExecution: 'parallel',
    convertToLlm: (messages: AgentMessage[]) => messages as never[],
    beforeToolCall
  })
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('save', { scope: 'all' }, { id: 'c1' })]),
    fauxAssistantMessage('好了')
  ])
  return { agent, tool, executed }
}

describe('applyUpdatedInput（直接调用）', () => {
  it('pi 执行时用的就是 hook 改过的那份参数', async () => {
    // 校验用 pi 交过来的那个工具本身：钩子跑的时候 setup 早已返回
    const { agent, executed } = setup(async (ctx) => {
      const toolRef = ctx.context.tools?.[0]
      const applied = applyUpdatedInput(
        ctx,
        ctx,
        { scope: 'list', assets: ['/Game/A'] },
        {
          wrapped: false,
          validate: (name, input) =>
            validateToolArguments(toolRef!, {
              type: 'toolCall',
              id: 'x',
              name,
              arguments: input as never
            }),
          unwrap: (target) => ({ ok: true, ctx: target })
        }
      )
      expect(applied.ok).toBe(true)
      return undefined
    })
    await agent.prompt('存一下')
    expect(executed).toEqual([{ scope: 'list', assets: ['/Game/A'] }])
  })

  it('改出来的参数不合法：返回错误，原参数不动', () => {
    const args = { scope: 'all' }
    const ctx = {
      toolCall: { id: 'c', name: 'save', arguments: args },
      args
    } as unknown as BeforeToolCallContext
    const applied = applyUpdatedInput(
      ctx,
      ctx,
      { scope: 'everything' },
      {
        wrapped: false,
        validate: () => {
          throw new Error('scope 不合法')
        },
        unwrap: (target) => ({ ok: true, ctx: target })
      }
    )
    expect(applied).toEqual({ ok: false, error: 'scope 不合法' })
    expect(args).toEqual({ scope: 'all' })
  })
})

describe('applyUpdatedInput（经 call_tool）', () => {
  it('改的是包装参数里的 arguments，再按真实工具还原一次', () => {
    const wrapper = { name: 'save', arguments: { scope: 'all' } }
    const raw = {
      toolCall: { id: 'c', name: 'call_tool', arguments: wrapper },
      args: wrapper
    } as unknown as BeforeToolCallContext
    const inner = { ...raw, toolCall: { ...raw.toolCall, name: 'save' }, args: { scope: 'all' } }
    const applied = applyUpdatedInput(
      raw,
      inner as BeforeToolCallContext,
      { scope: 'touched' },
      {
        wrapped: true,
        validate: () => {
          throw new Error('不该走这里')
        },
        unwrap: (target) => {
          const params = target.toolCall.arguments as unknown as { arguments: unknown }
          return {
            ok: true,
            ctx: {
              ...target,
              toolCall: { ...target.toolCall, name: 'save' },
              args: params.arguments
            }
          }
        }
      }
    )
    expect(applied.ok).toBe(true)
    expect(wrapper.arguments).toEqual({ scope: 'touched' })
    expect(applied.ok && applied.ctx.args).toEqual({ scope: 'touched' })
  })

  it('还原失败时把包装参数换回原样', () => {
    const wrapper = { name: 'save', arguments: { scope: 'all' } }
    const raw = {
      toolCall: { id: 'c', name: 'call_tool', arguments: wrapper },
      args: wrapper
    } as unknown as BeforeToolCallContext
    const applied = applyUpdatedInput(
      raw,
      raw,
      { scope: 1 },
      {
        wrapped: true,
        validate: () => undefined,
        unwrap: () => ({ ok: false, error: 'save 的参数不对' })
      }
    )
    expect(applied).toEqual({ ok: false, error: 'save 的参数不对' })
    expect(wrapper.arguments).toEqual({ scope: 'all' })
  })
})

describe('createToolHookCalls', () => {
  it('同一条助手消息里的调用同一个批次，下一条消息换批次；正文取 text 块', () => {
    const callOf = createToolHookCalls('run')
    const first = { content: [{ type: 'text', text: '先查一下' }, { type: 'toolCall' }] }
    const second = { content: [{ type: 'toolCall' }] }
    const ctx = (message: unknown, id: string): BeforeToolCallContext =>
      ({
        toolCall: { id, name: 't' },
        args: {},
        assistantMessage: message
      }) as unknown as BeforeToolCallContext
    const a = callOf(ctx(first, '1'))
    const b = callOf(ctx(first, '2'))
    const c = callOf(ctx(second, '3'))
    expect(a.batchId).toBe(b.batchId)
    expect(c.batchId).not.toBe(a.batchId)
    expect(a.assistantText).toBe('先查一下')
    expect(c.assistantText).toBe('')
    expect(assistantTextOf(undefined)).toBe('')
  })
})
