/**
 * 把 hook 引擎接到 pi 的工具钩子上要用的几件小事：批次编号、取助手正文、改参数。
 *
 * ## 改参数为什么能原地改
 *
 * pi 的 `beforeToolCall` 返回值只有「拦 / 不拦」，没有改参数这一项。但它交给
 * `beforeToolCall` 的 `args` 和随后交给 `execute` 的是**同一个对象**
 * （pi-agent-core `agent-loop.js`：`prepareToolCall` 里的 `validatedArgs` 原样进
 * `executePreparedToolCall`）。所以校验通过后把这个对象的内容整个换掉，
 * 熔断、经验预检、审批卡片、执行看到的就是同一份改后的参数。
 * 升级 pi 时这一点由 `toolHooks.test.ts` 守着。
 *
 * `call_tool` 不一样：它执行时从包装参数重新解析一遍。所以改的是包装参数里的
 * `arguments`，再按真实工具重新还原一次，执行时它自然又校验一次。
 */

import type { AfterToolCallContext, BeforeToolCallContext } from '@earendil-works/pi-agent-core'

import type { ToolHookCall } from './engine'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 助手消息里的正文。只有工具调用、没说话时为空串 */
export function assistantTextOf(message: unknown): string {
  const content = (message as { content?: unknown })?.content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) =>
      isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : ''
    )
    .filter(Boolean)
    .join('\n')
    .trim()
}

/** 工具结果里的文字部分 */
export function resultTextOf(result: unknown): string {
  const content = (result as { content?: unknown })?.content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) =>
      isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? part.text : ''
    )
    .join('\n')
}

/**
 * 一次运行（一条用户消息跑到底）里给每批工具调用编号。
 *
 * 同一条助手消息里的几个工具调用是一批：并行执行时它们的 Post hook 会同时来，
 * 「沉默提醒」这类按批算的脚本靠 `batch_id` 去重。
 */
export function createToolHookCalls(runId: string) {
  const batches = new WeakMap<object, string>()
  let seq = 0
  const batchOf = (message: unknown): string => {
    if (!isRecord(message)) return `${runId}:b0`
    let id = batches.get(message)
    if (!id) {
      id = `${runId}:b${++seq}`
      batches.set(message, id)
    }
    return id
  }
  return (
    ctx: BeforeToolCallContext | AfterToolCallContext,
    signal?: AbortSignal
  ): ToolHookCall => ({
    toolName: ctx.toolCall.name,
    toolInput: ctx.args,
    toolUseId: ctx.toolCall.id,
    runId,
    batchId: batchOf(ctx.assistantMessage),
    assistantText: assistantTextOf(ctx.assistantMessage),
    ...(signal ? { signal } : {})
  })
}

type Unwrap = (
  ctx: BeforeToolCallContext
) => { ok: true; ctx: BeforeToolCallContext } | { ok: false; error: string }

export interface ApplyUpdatedInputDeps {
  /** 这次调用是不是经 `call_tool` 转的 */
  wrapped: boolean
  /** 直接调用：按真实工具的 schema 校验，返回校验后的参数；不合法时抛 */
  validate: (toolName: string, input: unknown) => unknown
  /** `call_tool`：把包装参数还原成真实工具和校验过的参数 */
  unwrap: Unwrap
}

/**
 * 用 hook 给的参数替换这次调用的参数。返回之后各道关卡该用的上下文。
 *
 * 不合法就不动原参数、返回错误：调用方据此拦下，并把原因交给 agent。
 */
export function applyUpdatedInput(
  rawCtx: BeforeToolCallContext,
  current: BeforeToolCallContext,
  updatedInput: Record<string, unknown>,
  deps: ApplyUpdatedInputDeps
): { ok: true; ctx: BeforeToolCallContext } | { ok: false; error: string } {
  const target = rawCtx.args
  if (!isRecord(target)) return { ok: false, error: '这次调用的参数不是对象，无法替换' }

  if (deps.wrapped) {
    const previous = target.arguments
    target.arguments = updatedInput
    const unwrapped = deps.unwrap({
      ...rawCtx,
      toolCall: { ...rawCtx.toolCall, arguments: target as typeof rawCtx.toolCall.arguments }
    })
    if (!unwrapped.ok) {
      target.arguments = previous
      return { ok: false, error: unwrapped.error }
    }
    return { ok: true, ctx: unwrapped.ctx }
  }

  let validated: unknown
  try {
    validated = deps.validate(current.toolCall.name, updatedInput)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  if (!isRecord(validated)) return { ok: false, error: '校验后的参数不是对象' }
  for (const key of Object.keys(target)) delete target[key]
  Object.assign(target, validated)
  return { ok: true, ctx: { ...current, args: target } }
}
