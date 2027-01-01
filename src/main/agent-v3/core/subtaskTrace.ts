import type { SubtaskEvent } from '../../../shared/agentProgress'

/**
 * 把子 agent 的每一步裁成能进对话历史的大小。
 *
 * 这份记录跟着主对话存盘，而且每来一步整条消息都要深拷贝一次（`snapshotAgentProcess`）。
 * 不设上限的话，子 agent 读几个大文件就能把历史撑到启动读不动 —— 出过一次
 * （见 `shared/agentProgress.ts` 文件头）。
 */
const ARGS_MAX_LENGTH = 1500
const ARG_VALUE_MAX_LENGTH = 300
const RESULT_MAX_LENGTH = 1500
const SAY_MAX_LENGTH = 8000
/** 一路总共留这么多字的参数和返回，超了之后每条只留开头 */
const TOTAL_MAX_LENGTH = 200_000
const OVER_BUDGET_LENGTH = 200

function clip(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text
}

/** 参数保持对象形状：界面要按字段认出「对什么做的」 */
function clipArgs(args: unknown, valueLimit: number): unknown {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return typeof args === 'string' ? clip(args, valueLimit) : args
  }
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => {
      if (typeof value === 'string') return [key, clip(value, valueLimit)]
      const json = JSON.stringify(value)
      return [key, json && json.length > valueLimit ? clip(json, valueLimit) : value]
    })
  )
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      const item = block as { type?: string; text?: unknown }
      return item.type === 'text' && typeof item.text === 'string' ? item.text : ''
    })
    .filter(Boolean)
    .join('\n')
}

export class SubtaskTrace {
  private used = 0

  call(id: string, toolName: string, args: unknown): SubtaskEvent {
    const size = JSON.stringify(args ?? null).length
    const kept =
      this.used > TOTAL_MAX_LENGTH
        ? clipArgs(args, OVER_BUDGET_LENGTH)
        : size > ARGS_MAX_LENGTH
          ? clipArgs(args, ARG_VALUE_MAX_LENGTH)
          : args
    this.used += JSON.stringify(kept ?? null).length
    return { kind: 'call', id, toolName, args: kept }
  }

  result(id: string, toolName: string, isError: boolean, result: unknown): SubtaskEvent {
    const text = clip(
      textOf((result as { content?: unknown } | undefined)?.content),
      this.used > TOTAL_MAX_LENGTH ? OVER_BUDGET_LENGTH : RESULT_MAX_LENGTH
    )
    this.used += text.length
    return { kind: 'result', id, toolName, isError, text }
  }

  /** 一条助手消息里的正文。没说话返回 undefined */
  say(message: unknown): SubtaskEvent | undefined {
    const text = textOf((message as { content?: unknown } | undefined)?.content).trim()
    return text ? { kind: 'say', text: clip(text, SAY_MAX_LENGTH) } : undefined
  }
}
