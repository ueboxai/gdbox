/**
 * 主进程内部观察 agent 运行的一个口子。
 *
 * ## 为什么需要它
 *
 * 语音前台要在任务跑的时候插播进度（「在改蓝图了」「失败了」），
 * 而进度只存在于**发往渲染层的那条流**里 —— 主进程自己没有留副本。
 * 于是要么让语音层去 renderer 绕一圈再回来，要么在这里开个旁路。
 *
 * ## 为什么不是让 agent-v3 直接调语音
 *
 * agent-v3 不该知道有语音这回事：语音是可选功能，没配也要能跑；
 * 反过来依赖的话，删掉语音就要动 agent 的核心代码。
 * 这里只广播「发生了什么」，谁要听谁自己订。
 *
 * ## 信号为什么另起一套形状
 *
 * 没有直接广播 `AgentV3Event`：那是**渲染层的契约**，有二十来个通道，
 * 其中大半（token 用量、上下文水位、流式增量）对旁路观察者毫无意义。
 * 原样转发的话，每个观察者都要先写一遍同样的过滤，而且渲染层契约一改
 * 就会牵连它们。这里收敛成七种「值得别人知道」的信号。
 */

import type { AgentQuestion, AgentQuestionAction } from '../../../shared/agentQuestion'
import { UPDATE_PLAN_TOOL_NAME, type PlanItem } from '../../../shared/agentTurnReport'
import { pickStepTarget } from '../../../shared/stepTarget'

import type { AgentV3Event } from './eventBridge'

/** 一次 agent 运行里值得旁路观察者知道的事 */
export type AgentRunSignal =
  | { type: 'started'; sessionId: string }
  /** 助手正文增量。攒起来就是这一轮的回答 */
  | { type: 'text'; sessionId: string; text: string }
  /** 开始执行某个工具。用来说「现在在做什么」 */
  | {
      type: 'tool'
      sessionId: string
      toolName: string
      /** 对什么做的（文件、命令、网址），取法同子任务的步骤。取不出就没有 */
      target?: string
    }
  /**
   * 那个工具跑完了。没有它，旁路只能一直说「正在运行 X」，哪怕模型已经在想下一步。
   * `update_plan` 跑完时带上这一刻的整张清单
   */
  | { type: 'tool-done'; sessionId: string; toolName: string; plan?: PlanItem[] }
  /**
   * 长工具边跑边报的一行进度。团队模式下队员在干什么全走这条（`team_send` 的进度，
   * 文本形如「阿星 · 调用 write_local_file …」），验收员走 `team_deliver`。
   */
  | { type: 'progress'; sessionId: string; toolName: string; text: string }
  /** 团队的名册、任务板、派活或者谁在跑变了：要看的去重读（手机远程靠它跟上） */
  | { type: 'team'; sessionId: string }
  /** 团队里某个队员刚做的一步：`调用 <工具> <目标>` 或它说的话 */
  | { type: 'team-activity'; sessionId: string; member: string; text: string; at: number }
  /** agent 反问用户，正卡在这儿等答案 */
  | {
      type: 'question'
      sessionId: string
      toolCallId: string
      questions: AgentQuestion[]
      /** 到这个时刻（epoch 毫秒）没人答就按推荐项继续。只在全部权限档下有 */
      autoAnswerAt?: number
    }
  /** 有人开始答了：那一问的自动作答撤掉，改回一直等 */
  | { type: 'question-held'; sessionId: string; toolCallId: string }
  /** 那一问有结果了（答了、拒了、或整轮取消了）。`auto`：到点自动选的推荐项 */
  | {
      type: 'question-settled'
      sessionId: string
      toolCallId: string
      action?: AgentQuestionAction
      answers?: string[]
      auto?: boolean
    }
  /**
   * agent 要做一件需要用户点头的事，正卡在审批上。
   *
   * 比反问更要紧：反问超时按取消算，审批**超时按拒绝算**，而且要等五分钟。
   * 用户戴着耳机没看屏幕的话，那五分钟里他完全不知道有个确认框在等他，
   * 最后只听说「这一步被拒绝了」—— 而他从头到尾没点过拒绝。
   */
  | {
      type: 'approval'
      sessionId: string
      /** 这一次审批的编号，答复时原样带回（见 `approvalChannel.ts`） */
      toolCallId: string
      toolName: string
      risk: string
      allowAlways: boolean
      /** 工具参数原样一份。云端工作台把它放进推到手机的批准卡，让人知道批的是什么 */
      args?: unknown
      /** 要做的具体是什么：完整命令、文件路径、网址。手机上只有这一行可看，不能只给工具名 */
      detail?: string
      /** 命令在哪个目录里跑 */
      cwd?: string
      /** 要批准的那一方自己说的理由 */
      reason?: string
    }
  /** 那一次审批有结果了（批了、拒了、超时、或整轮取消了） */
  | { type: 'approval-settled'; sessionId: string; toolCallId: string }
  /**
   * agent 自己开口汇报进度（`voice_report` 工具）。
   *
   * 和 `tool` 那条「在改蓝图」的机械进度不同：这一句是干活的模型自己写的口语，
   * 带状态 —— running 是中途，done/blocked 是收尾。语音那边按状态定念的优先级。
   */
  | {
      type: 'report'
      sessionId: string
      status: 'running' | 'done' | 'blocked'
      message: string
    }
  | { type: 'done'; sessionId: string }
  | { type: 'stopped'; sessionId: string }
  | { type: 'error'; sessionId: string; message: string }
  /**
   * 这条会话**真的**空出来了：主进程把它从 `activeAgents` 摘掉、锁也放了。
   *
   * 和 `done` 不是一回事。`done` 是 agent 事件流里的最后一条，但它发出来的时候
   * `prompt()` 还没返回、`finally` 里的 release 还没跑 —— 这会儿往同一条会话
   * 派新一轮，收到的是 `SESSION_BUSY`。要接着往这条会话派活的，等这条。
   */
  | { type: 'released'; sessionId: string }

/** 手机审批卡片最多显示这么长，再长的看不完也占流量 */
const APPROVAL_DETAIL_LIMIT = 2000

/**
 * 从参数里取审批要给人看的内容。命令和脚本给全文：截成一行的话，后半句是什么就看不见了。
 * 截断时明说，不能让人以为看到的就是全部。
 */
export function describeApproval(args: unknown): {
  detail?: string
  cwd?: string
  reason?: string
} {
  if (!args || typeof args !== 'object') return {}
  const { command, script, code, path, cwd, reason, ...rest } = args as Record<string, unknown>
  const why = typeof reason === 'string' && reason.trim() ? { reason: reason.trim() } : {}
  const full = [command, script, code, path].find(
    (value): value is string => typeof value === 'string' && value.trim() !== ''
  )
  // 说不出主语的工具把参数原样给出来：只有一个工具名，人在外面就是盲批
  const text =
    full?.trim() ||
    pickStepTarget(args as Record<string, unknown>) ||
    (Object.keys(rest).length > 0 ? JSON.stringify(rest, null, 2) : undefined)
  if (!text) return why
  return {
    ...why,
    detail:
      text.length > APPROVAL_DETAIL_LIMIT
        ? `${text.slice(0, APPROVAL_DETAIL_LIMIT)}… (${text.length})`
        : text,
    ...(typeof cwd === 'string' && cwd ? { cwd } : {})
  }
}

export type AgentRunObserver = (signal: AgentRunSignal) => void

const observers = new Set<AgentRunObserver>()

/** 订阅。返回退订函数 —— 不退订的话，换一通电话就会有两个观察者在收 */
export function observeAgentRuns(observer: AgentRunObserver): () => void {
  observers.add(observer)
  return () => observers.delete(observer)
}

/**
 * 广播。
 *
 * 观察者抛异常不能把 agent 带崩 —— 它是旁路，出了问题该死的是它自己。
 */
export function notifyAgentRun(signal: AgentRunSignal): void {
  for (const observer of observers) {
    try {
      observer(signal)
    } catch (error) {
      console.warn('[AgentRunObserver] 观察者抛错，已忽略:', error)
    }
  }
}

/**
 * 渲染层事件 → 旁路信号。没有对应信号的返回 null。
 *
 * 单独导出是为了可测：漏掉 `done` 的话语音会永远说「还在跑」，
 * 而这种错不报任何异常。
 */
export function toRunSignal(event: AgentV3Event): AgentRunSignal | null {
  switch (event.channel) {
    case 'agent-v3:start':
      return { type: 'started', sessionId: event.payload.sessionId }
    case 'agent-v3:text':
      return { type: 'text', sessionId: event.payload.sessionId, text: event.payload.text }
    case 'agent-v3:tool-call': {
      const args = event.payload.args
      const target =
        args && typeof args === 'object' ? pickStepTarget(args as Record<string, unknown>) : ''
      return {
        type: 'tool',
        sessionId: event.payload.sessionId,
        toolName: event.payload.toolName,
        ...(target ? { target } : {})
      }
    }
    case 'agent-v3:tool-result': {
      const items = (event.payload.details as { items?: unknown } | undefined)?.items
      const plan =
        event.payload.toolName === UPDATE_PLAN_TOOL_NAME &&
        !event.payload.isError &&
        Array.isArray(items)
          ? (items as PlanItem[])
          : undefined
      return {
        type: 'tool-done',
        sessionId: event.payload.sessionId,
        toolName: event.payload.toolName,
        ...(plan ? { plan } : {})
      }
    }
    case 'agent-v3:tool-progress': {
      const text = progressText(event.payload.partial)
      return text
        ? {
            type: 'progress',
            sessionId: event.payload.sessionId,
            toolName: event.payload.toolName,
            text
          }
        : null
    }
    case 'agent-v3:question-required':
      return {
        type: 'question',
        sessionId: event.payload.sessionId,
        toolCallId: event.payload.toolCallId,
        questions: event.payload.questions
      }
    case 'agent-v3:done':
      return { type: 'done', sessionId: event.payload.sessionId }
    case 'agent-v3:stopped':
      return { type: 'stopped', sessionId: event.payload.sessionId }
    case 'agent-v3:error':
      return { type: 'error', sessionId: event.payload.sessionId, message: event.payload.message }
    default:
      return null
  }
}

/** 工具局部结果里能显示的那一行（和渲染层进度条同一个取法） */
function progressText(partial: unknown): string {
  const content = (partial as { content?: unknown } | undefined)?.content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is { type: 'text'; text: string } => {
      const item = block as { type?: string; text?: unknown }
      return item.type === 'text' && typeof item.text === 'string'
    })
    .map((block) => block.text)
    .join(' ')
    .trim()
}
