/**
 * Codex 的通知 → 盒子自己的 `agent-v3:*` 事件。
 *
 * 翻成盒子原有的事件，桌面时间线、手机和语音都不用认识 Codex。工具名也尽量用盒子已有的
 * （跑命令、改文件、联网搜索），界面上的名字和图标就跟盒子助手做同一件事时一样。
 *
 * 一轮一个实例。纯数据进出，不碰 IPC，方便单测。
 */

import type { PlanItem } from '../../../../shared/agentTurnReport'
import { UPDATE_PLAN_TOOL_NAME } from '../../../../shared/agentTurnReport'
import { BOX_MCP_SERVER } from '../../capabilities/mcp/clientLinks'
import type { AgentV3Event } from '../../host/eventBridge'

import type { CodexItem, CodexNotification, CodexTokenBreakdown, CodexTurn } from './protocol'

/** 工具输出只推最后一行，再快也没人看得清 */
const PROGRESS_INTERVAL_MS = 500

export interface ToolCall {
  toolCallId: string
  toolName: string
  args: Record<string, unknown>
}

/**
 * 去掉外面那层 `powershell.exe -Command "…"`。
 *
 * 只剥外壳，里面一个字都不省：审批卡片上显示的就是它，少一截都可能让人批错。
 * 认不出外壳就原样返回。
 */
export function unwrapShell(command: string): string {
  const match =
    /^(?:"[^"]*?(?:powershell|pwsh)(?:\.exe)?"|\S*?(?:powershell|pwsh)(?:\.exe)?)(?:\s+-NoProfile)?\s+-Command\s+([\s\S]+)$/i.exec(
      command
    ) ?? /^(?:\S*\/)?(?:bash|zsh|sh)\s+-l?c\s+([\s\S]+)$/.exec(command)
  if (!match) return command
  const inner = match[1].trim()
  const quote = inner[0]
  if (inner.length < 2 || (quote !== '"' && quote !== "'") || inner.at(-1) !== quote) return inner
  const body = inner.slice(1, -1)
  return quote === '"' ? body.replace(/\\(["\\])/g, '$1') : body
}

/** 一个条目对应的工具调用。改文件时一个条目可能带好几个文件，各算一次 */
export function toolCallsOf(item: CodexItem): ToolCall[] {
  switch (item.type) {
    case 'commandExecution':
      return [
        {
          toolCallId: item.id,
          toolName: 'run_shell_command',
          args: {
            command: unwrapShell(item.command ?? ''),
            ...(item.cwd ? { cwd: item.cwd } : {})
          }
        }
      ]
    case 'fileChange': {
      const changes = item.changes ?? []
      return changes.map((change, index) => ({
        toolCallId: changes.length === 1 ? item.id : `${item.id}:${index}`,
        toolName: change.kind?.type === 'add' ? 'write_local_file' : 'edit_local_file',
        args: { path: change.path, ...(change.diff ? { diff: change.diff } : {}) }
      }))
    }
    case 'mcpToolCall':
      return [
        {
          toolCallId: item.id,
          // 盒子自己的工具直接用原名，不加 `mcp_` 前缀
          toolName:
            item.server === BOX_MCP_SERVER
              ? (item.tool ?? '')
              : `mcp_${item.server ?? ''}_${item.tool ?? ''}`,
          args: asRecord(item.arguments)
        }
      ]
    case 'webSearch':
      return [
        {
          toolCallId: item.id,
          toolName: 'web_search',
          args: item.query ? { query: item.query } : {}
        }
      ]
    case 'imageView':
      return [{ toolCallId: item.id, toolName: 'read_local_file', args: { path: item.path ?? '' } }]
    default:
      return []
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function resultText(item: CodexItem): string {
  if (item.type === 'commandExecution') return item.aggregatedOutput ?? ''
  if (item.type !== 'mcpToolCall') return ''
  if (item.error?.message) return item.error.message
  return (item.result?.content ?? [])
    .map((block) => asRecord(block))
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n')
}

function isFailed(item: CodexItem): boolean {
  if (item.status === 'failed' || item.status === 'declined') return true
  return (
    item.type === 'commandExecution' && typeof item.exitCode === 'number' && item.exitCode !== 0
  )
}

function lastLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) ?? ''
  )
}

const PLAN_STATUS: Record<string, PlanItem['status']> = {
  pending: 'pending',
  inProgress: 'in_progress',
  completed: 'completed'
}

export class CodexTranslator {
  /** 流过增量的正文条目：收尾时只补没流过的 */
  private readonly streamed = new Map<string, string>()
  /** 开始了还没结果的工具。中途停止时 Codex 不补结果，得由这边收掉 */
  private readonly open = new Map<string, ToolCall>()
  /** 改文件的条目。审批请求只带条目 id，要靠它知道改的是哪个文件 */
  private readonly items = new Map<string, CodexItem>()
  private readonly progress = new Map<string, { output: string; sentAt: number }>()
  private lastWasText = false
  private lastThinkingItem = ''
  private tokens = 0
  private plans = 0

  constructor(
    private readonly sessionId: string,
    private readonly now: () => number = Date.now
  ) {}

  itemById(id: string): CodexItem | undefined {
    return this.items.get(id)
  }

  translate({ method, params }: CodexNotification): AgentV3Event[] {
    switch (method) {
      case 'item/started':
        return this.started(params.item as CodexItem)
      case 'item/completed':
        return this.completed(params.item as CodexItem)
      case 'item/agentMessage/delta':
        return this.text(String(params.itemId), String(params.delta ?? ''))
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
        return this.thinking(
          `${params.itemId}:${params.summaryIndex ?? params.contentIndex ?? 0}`,
          String(params.delta ?? '')
        )
      case 'item/commandExecution/outputDelta':
        return this.output(String(params.itemId), String(params.delta ?? ''))
      case 'turn/plan/updated':
        return this.plan(params.plan)
      case 'thread/tokenUsage/updated': {
        const usage = params.tokenUsage as
          | { last?: CodexTokenBreakdown; modelContextWindow?: number | null }
          | undefined
        return usage?.last ? this.usage(usage.last, usage.modelContextWindow ?? 0) : []
      }
      case 'turn/completed':
        return this.finish(params.turn as CodexTurn)
      default:
        return []
    }
  }

  /** 把没等到结果的工具都收掉，时间线上不留转圈的行 */
  settleOpenTools(): AgentV3Event[] {
    const events = [...this.open.values()].map((call) => this.result(call, true, '', undefined))
    this.open.clear()
    return events
  }

  private started(item: CodexItem | undefined): AgentV3Event[] {
    if (!item) return []
    if (item.type === 'userMessage') return this.userMessage(item)
    if (item.type === 'contextCompaction') {
      return [
        {
          channel: 'agent-v3:compacting',
          payload: { sessionId: this.sessionId, tokensBefore: this.tokens }
        }
      ]
    }
    this.items.set(item.id, item)
    return this.callsStarted(toolCallsOf(item))
  }

  private callsStarted(calls: ToolCall[]): AgentV3Event[] {
    const events: AgentV3Event[] = []
    for (const call of calls) {
      if (this.open.has(call.toolCallId)) continue
      this.open.set(call.toolCallId, call)
      this.lastWasText = false
      events.push({
        channel: 'agent-v3:tool-call',
        payload: { sessionId: this.sessionId, ...call }
      })
    }
    return events
  }

  private completed(item: CodexItem | undefined): AgentV3Event[] {
    if (!item) return []
    if (item.type === 'agentMessage') {
      const sent = this.streamed.get(item.id) ?? ''
      const full = item.text ?? ''
      return full.startsWith(sent) ? this.text(item.id, full.slice(sent.length)) : []
    }
    const calls = toolCallsOf(item)
    if (calls.length === 0) return []
    this.items.set(item.id, item)
    // 有些条目（联网搜索）开始时还没有内容，甚至只发一条完成
    const events = this.callsStarted(calls)
    this.progress.delete(item.id)
    for (const call of calls) {
      this.open.delete(call.toolCallId)
      events.push(this.result(call, isFailed(item), resultText(item), undefined))
    }
    return events
  }

  private result(call: ToolCall, isError: boolean, text: string, details: unknown): AgentV3Event {
    return {
      channel: 'agent-v3:tool-result',
      payload: {
        sessionId: this.sessionId,
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        isError,
        text,
        details
      }
    }
  }

  private text(itemId: string, delta: string): AgentV3Event[] {
    if (!delta) return []
    const first = !this.streamed.has(itemId)
    this.streamed.set(itemId, (this.streamed.get(itemId) ?? '') + delta)
    // 连着两段话中间没有工具时，不隔开会粘成一句
    const text = first && this.lastWasText ? `\n\n${delta}` : delta
    this.lastWasText = true
    return [{ channel: 'agent-v3:text', payload: { sessionId: this.sessionId, text } }]
  }

  private thinking(part: string, delta: string): AgentV3Event[] {
    if (!delta) return []
    const text = this.lastThinkingItem && this.lastThinkingItem !== part ? `\n\n${delta}` : delta
    this.lastThinkingItem = part
    return [{ channel: 'agent-v3:thinking', payload: { sessionId: this.sessionId, text } }]
  }

  private output(itemId: string, delta: string): AgentV3Event[] {
    const call = this.open.get(itemId)
    if (!call) return []
    const state = this.progress.get(itemId) ?? { output: '', sentAt: 0 }
    state.output = (state.output + delta).slice(-4000)
    this.progress.set(itemId, state)
    const line = lastLine(state.output)
    if (!line || this.now() - state.sentAt < PROGRESS_INTERVAL_MS) return []
    state.sentAt = this.now()
    return [
      {
        channel: 'agent-v3:tool-progress',
        payload: {
          sessionId: this.sessionId,
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          partial: { content: [{ type: 'text', text: line }] }
        }
      }
    ]
  }

  private plan(raw: unknown): AgentV3Event[] {
    if (!Array.isArray(raw)) return []
    const items = raw
      .map((entry) => asRecord(entry))
      .filter((entry) => typeof entry.step === 'string')
      .map(
        (entry): PlanItem => ({
          content: entry.step as string,
          status: PLAN_STATUS[String(entry.status)] ?? 'pending'
        })
      )
    if (items.length === 0) return []
    const call: ToolCall = {
      toolCallId: `codex-plan-${++this.plans}`,
      toolName: UPDATE_PLAN_TOOL_NAME,
      args: { items }
    }
    const events = this.callsStarted([call])
    this.open.delete(call.toolCallId)
    return [...events, this.result(call, false, '', { items })]
  }

  private usage(last: CodexTokenBreakdown, contextWindow: number): AgentV3Event[] {
    this.tokens = last.totalTokens
    const cacheWrite = last.cacheWriteInputTokens ?? 0
    return [
      {
        channel: 'agent-v3:context-usage',
        payload: {
          sessionId: this.sessionId,
          tokens: last.totalTokens,
          contextWindow,
          // 何时压缩由 Codex 决定，它没有报这条线
          compactAt: contextWindow
        }
      },
      {
        channel: 'agent-v3:turn-usage',
        payload: {
          sessionId: this.sessionId,
          input: Math.max(0, last.inputTokens - last.cachedInputTokens - cacheWrite),
          output: last.outputTokens,
          cacheRead: last.cachedInputTokens,
          cacheWrite,
          total: last.totalTokens,
          cost: 0
        }
      }
    ]
  }

  private userMessage(item: CodexItem): AgentV3Event[] {
    // 只有插话带编号，这一轮开头那条不用回执
    if (!item.clientId) return []
    const text = (Array.isArray(item.content) ? item.content : [])
      .map((part) => asRecord(part))
      .filter((part) => part.type === 'text')
      .map((part) => String(part.text ?? ''))
      .join('\n\n')
    return [
      {
        channel: 'agent-v3:user-message',
        payload: { sessionId: this.sessionId, text, steerId: item.clientId }
      }
    ]
  }

  private finish(turn: CodexTurn | undefined): AgentV3Event[] {
    const events = this.settleOpenTools()
    const payload = { sessionId: this.sessionId }
    if (turn?.status === 'interrupted') events.push({ channel: 'agent-v3:stopped', payload })
    else if (turn?.status === 'failed') {
      events.push({
        channel: 'agent-v3:error',
        payload: { ...payload, ...describeTurnError(turn.error) }
      })
    } else events.push({ channel: 'agent-v3:done', payload })
    return events
  }
}

/** Codex 的失败原因。HTTP 状态码带出去，界面按它选文案 */
export function describeTurnError(error: CodexTurn['error']): {
  message: string
  detail?: string
  statusCode?: number
} {
  const message = error?.message?.trim() || 'Codex turn failed'
  const info = error?.codexErrorInfo
  const variant = info && typeof info === 'object' ? asRecord(Object.values(info)[0]) : {}
  return {
    message,
    detail: message,
    ...(typeof variant.httpStatusCode === 'number' ? { statusCode: variant.httpStatusCode } : {})
  }
}
