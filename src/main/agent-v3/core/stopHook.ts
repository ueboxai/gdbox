/**
 * 用户的 `Stop` hook：一轮要结束时问它，要它接着干就排一条续跑。
 *
 * ## 挂在哪
 *
 * 和 `/goal` 的复核同一个时刻：`turn_end` 上没有工具结果、`stopReason === 'stop'`。
 * 不挂 `agent_end`：那时循环已经退出，排进去的续跑没人 drain。
 *
 * ## 和别人怎么排先后
 *
 * pi 按订阅顺序**逐个 await** 监听器（`agent.js` 的 `processEvents`）。这个监听器
 * 订阅在目标复核、团队交付闸之后，所以轮到它时：
 *
 * - 用户点停、出错、截断：`stopReason` 不是 `stop`，不问；
 * - 已经有东西排上了（用户插话、目标复核没通过的续跑）：不问，一次只排一条续跑；
 * - 都没有，才问 hook。
 *
 * 目标已判通过之后 hook 要求返工，那次返工不会再被复核（复核已经收尾）。这是有意的取舍：
 * 复核排在前面，是因为它是用户亲口定的验收；hook 是额外的规则。
 *
 * ## 续跑消息为什么可以是 user 消息
 *
 * 一轮中途多插一条 user 消息，会让用户刚发的音视频被当成旧的（见 `promptMedia.ts`）。
 * 这里不一样：一轮已经说完了，用户这轮发的音视频模型已经看过，换成路径正是该有的行为。
 * 和目标模式的续跑走同一条路。
 */

import type { AgentEvent, AgentMessage } from '@earendil-works/pi-agent-core'

import type { HookEngine } from '../capabilities/hooks/engine'
import { assistantTextOf } from '../capabilities/hooks/toolHooks'

import { midRunMessage } from './midRunMessage'

export interface StopHookDeps {
  hooks: Pick<HookEngine, 'stop'>
  /** 已经有消息排着（插话、续跑）就不问 */
  hasQueued: () => boolean
  followUp: (message: AgentMessage) => void
  /**
   * 上一次续跑是不是 Stop hook 排的。脚本靠 `stop_hook_active` 避免无限续跑。
   * 由宿主持有：「继续任务」那条路重建 agent 时要接着用
   */
  state: { active: boolean }
}

export function createStopHookListener(
  deps: StopHookDeps
): (event: AgentEvent, signal?: AbortSignal) => Promise<void> {
  return async (event, signal) => {
    if (event.type !== 'turn_end') return
    if (signal?.aborted) return
    if (event.toolResults.length > 0) return
    const { stopReason } = event.message as { stopReason?: string }
    if (stopReason !== 'stop') return
    if (deps.hasQueued()) return

    const { continueReason, origin } = await deps.hooks.stop({
      stopHookActive: deps.state.active,
      lastAssistantMessage: assistantTextOf(event.message),
      ...(signal ? { signal } : {})
    })
    if (signal?.aborted) return
    if (!continueReason) {
      deps.state.active = false
      return
    }
    deps.state.active = true
    deps.followUp(
      midRunMessage(
        // 来源写明，理由见 hookSource
        origin === 'personal'
          ? `（用户自己配置的 Stop hook 要求这一轮接着做，照它说的继续：${continueReason}）`
          : `（工程里的 Stop hook 要求这一轮接着做，用户已信任这个工程的 hook：${continueReason}）`
      )
    )
  }
}
