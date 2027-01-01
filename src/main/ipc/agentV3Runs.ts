/**
 * Agent V3 的运行登记表：哪些对话正在跑、是谁发起的、能不能再占位。
 *
 * 从 `agentV3.ts` 拆出来。表是模块级的单例，各组 IPC 处理器共用这一份。
 */

import type { SessionProjectScope } from '../agent-v3/core/sessionScope'
import { effectiveRisk, type ToolMeta, type ToolRisk } from '../agent-v3/tools/defineTool'
import { createTeamStore } from '../agent-v3/core/team/teamStore'
import { teamDirsFor } from '../agent-v3/core/team/teamSession'
import type { PendingSteer } from '../agent-v3/host/steerQueue'
import type { CodexSteer, CodexTurnResult } from '../agent-v3/external/codex/run'
import type { HookEngine } from '../agent-v3/capabilities/hooks/engine'
import { ActiveRuns } from '../agent-v3/host/activeRuns'
import { startsUserTurn } from '../agent-v3/core/midRunMessage'
import { TranscriptStore } from '../agent-v3/core/transcriptStore'
import { withoutSystemMessages } from '../agent-v3/core/systemMessages'
import type { Agent, AgentMessage } from '@earendil-works/pi-agent-core'

/** 活跃会话。stop / steer 要能找到对应的 Agent 实例，停止还要能等它收尾 */
export interface ActiveAgentRun {
  kind: 'agent' | 'history'
  agent?: Agent
  senderId: number
  store?: TranscriptStore
  controller: AbortController
  /**
   * 这一轮钉住的目标工程。跑起来之后写进去，插话抓闪存时读它。
   *
   * 插话不在 `runWithTargetConnectionId` 的执行流里，自己重新解析对话戳算出来的
   * 未必是**正在跑的那轮**的工程（没盖戳的对话跟着「最近连上的」走）。而插话说的
   * 是「改这个」，它必须和正在跑的那轮盯着同一个工程，否则「这个」根本不存在。
   */
  scope?: SessionProjectScope
  /**
   * 已经交给内核、但还没被读进上下文的插话。界面上那个「撤回」按钮读它。
   *
   * 挂在这一轮上而不是全局表里：它必须跟着这一轮一起消失，理由见 `steerQueue.ts`。
   */
  pendingSteers: PendingSteer[]
  /**
   * 这一轮跑的是哪个模型。插话带音视频时要据此判断能不能换成链接直接给它看 ——
   * 插话不换模型，所以只能按正在跑的这个判断。
   * `model` 带着窗口大小：插话进内核前要核它装不装得下（见 `promptSize.ts`）。
   */
  selection?: {
    providerId: string
    modelId: string
    model?: { contextWindow?: number; maxTokens?: number }
  }
  /**
   * 这一轮已经收尾（内核发了 `agent_end`）或被叫停，只是还没从表里摘掉。
   *
   * 内核最后一次读插话队列在 `agent_end` 之前；之后的收尾（落盘、复核）还要一阵，
   * 这时候进来的插话会排进一个再也没人读的队列 —— 回「成功」、话却永远丢了。
   * 所以一见到收尾就不再收插话，让调用方把这句留着当下一轮发。
   */
  ending?: boolean
  /**
   * 插话按到达的顺序进内核。带音视频的那条要等上传，后到的纯文字不能插到它前面 ——
   * 模型会先读到「把旧的删掉」，再读到它指的那段视频。
   */
  steerChain?: Promise<void>
  /** 这一轮的 hook 引擎。插话也要过 `UserPromptSubmit` */
  hooks?: HookEngine
  /** 这一轮由 Codex 跑时，插话走这里。这种轮次没有 `agent` */
  steerExternal?: CodexSteer
  /** 用户改了这条对话的权限。Codex 一轮中途改不了权限，调低时靠它停掉这一轮 */
  permissionChanged?: () => void
  /** 界面已收到中断失败，仍要防止另一轮接管这条尚未停止的对话。 */
  pendingStop?: CodexTurnResult['pendingStop']
}

/** 这一轮还收不收插话：没收尾、没被叫停 */
export function acceptsSteer(entry: ActiveAgentRun): boolean {
  return !entry.ending && !entry.controller.signal.aborted
}
export const activeAgents = new ActiveRuns<ActiveAgentRun>()

/**
 * 叫停一条对话正在跑的这一轮：不再收插话、递中止意图。界面的停止按钮和操作电脑的 Esc 共用。
 * 返回 false 表示它本来就没在跑。
 */
export function requestStop(sessionId: string): boolean {
  const entry = activeAgents.get(sessionId)
  if (!entry) return false
  entry.ending = true
  entry.pendingStop?.retry()
  entry.controller.abort()
  entry.agent?.abort()
  return true
}
export const deletingSessions = new Set<string>()

/**
 * 正在跑的 agent 轮次，以及各自是哪个窗口发起的。
 *
 * 给独立对话窗口用（`chatWindowManager.ts`）：一条对话可能是主窗口发起、
 * 却显示在独立窗口里，那边的流式状态里没有这一轮，判忙和停止都得靠这张表。
 * 分叉、截断这类历史操作不算 —— 它们一闪而过，也不会让界面显示「在跑」。
 */
export function activeRunOwners(): Array<{ sessionId: string; senderId: number }> {
  return activeAgents
    .entries()
    .filter(([, entry]) => entry.kind === 'agent')
    .map(([sessionId, entry]) => ({ sessionId, senderId: entry.senderId }))
}

/** 这个窗口名下还有没收摊的操作（按内核 session 算）。独立窗口关窗时据此决定先藏起来等它跑完 */
export function hasActiveRunsOwnedBy(webContentsId: number): boolean {
  return activeAgents.entries().some(([, entry]) => entry.senderId === webContentsId)
}

export function onActiveRunsChanged(listener: () => void): () => void {
  return activeAgents.onChange(listener)
}

/**
 * 现在还有几项操作没收摊（按内核 session 算）：AI 轮次、分叉 / 截断 / 压缩这类历史操作都算
 * —— 表里的条目覆盖了从占位、进行中到收尾的整段。托盘「退出」拿它决定
 * 要不要先问一句 —— 直接退会把干到一半的活撂在引擎里。
 */
export function countActiveSessionOperations(): number {
  return activeAgents.entries().length
}

/**
 * 正在跑的对话里有几个用着这个服务商：制作人自己的模型，或团队名册里钉了它的队员。
 * 设置页删服务商前问这个（见 `ai/providerUsage.ts`）
 */
export async function countRunsUsingProvider(providerId: string): Promise<number> {
  let count = 0
  for (const [sessionId, entry] of activeAgents.entries()) {
    if (entry.kind !== 'agent') continue
    if (entry.selection?.providerId === providerId) {
      count++
      continue
    }
    const roster = await createTeamStore(teamDirsFor(sessionId)).roster()
    if (roster.some((member) => member.model?.providerId === providerId)) count++
  }
  return count
}

/** 在任何异步准备之前占位，停止和重入检查从这一刻起生效。 */
export function reserveRun(
  sessionId: string,
  senderId: number,
  kind: ActiveAgentRun['kind'] = 'agent'
): ActiveAgentRun | undefined {
  if (activeAgents.has(sessionId) || deletingSessions.has(sessionId)) return undefined
  const run: ActiveAgentRun = {
    kind,
    senderId,
    controller: new AbortController(),
    pendingSteers: []
  }
  activeAgents.track(sessionId, run)
  return run
}

/**
 * 跑着的对话能不能就地分支：能的话给出该拿去切的那份消息。
 *
 * 分支只读源会话（读一份历史、写一个新文件），本来就不必等它停 —— 挡住它的
 * 一直是「盘上落后于内存」。跑着的时候读内存那份就绕开了这件事。
 *
 * 三种情况仍然要拒：
 * - 整份复制（没给 `keepUserTurns`）：那正是还没落盘、还没说完的这一轮。
 * - 占着锁的不是模型而是压缩 / 截断 / 删除：它们在改写这份历史，中途读出来的
 *   既不是改前也不是改后。
 * - 切点落在正在输出的这一轮里：界面只复制到被点的那条气泡为止，内核这边却会
 *   把半截答案一起带走，两份历史当场对不上。能数出**更靠后**的用户消息，才
 *   证明第 `keepUserTurns` 轮已经收尾。
 *
 * 拿的是浅拷贝：主进程单线程，拷完这一下就和后续追加无关了。
 */
export function liveForkSource(
  sessionId: string,
  keepUserTurns?: number
): AgentMessage[] | undefined {
  if (typeof keepUserTurns !== 'number') return undefined
  if (deletingSessions.has(sessionId)) return undefined

  const running = activeAgents.get(sessionId)
  if (running?.kind !== 'agent' || !running.agent) return undefined

  const messages = withoutSystemMessages(running.agent.state.messages)
  const userTurns = messages.filter(startsUserTurn).length
  return userTurns > keepUserTurns ? messages : undefined
}

/**
 * 按工具名 + 这次的参数算风险，给事件桥往 tool-call 上挂。
 * 不认识的工具返回 undefined，渲染层退回按工具名的静态表
 */
export function callRiskOf(
  tools: Array<{ name: string; unrealBox: ToolMeta }>
): (toolName: string, args: unknown) => ToolRisk | undefined {
  const metas = new Map(tools.map((tool) => [tool.name, tool.unrealBox]))
  return (toolName, args) => {
    const meta = metas.get(toolName)
    return meta ? effectiveRisk(meta, args) : undefined
  }
}
