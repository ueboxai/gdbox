/**
 * 一轮跑到一半塞进去的 `role: 'user'` 消息：用户的插话、目标循环和交付闸的接着做、hook 的要求、编辑器崩溃通知。
 *
 * 界面上它们都不是单独一条用户气泡，而「重新生成」「编辑」「分支」是按用户气泡的条数去切
 * transcript 的（见 `sliceToUserTurns`）。不标出来就会多数几轮，把前面正常的对话切掉。
 * 标记随消息落盘，发给模型时 pi 只取 `role` 和 `content`，不会带出去。
 */

import type { AgentMessage } from '@earendil-works/pi-agent-core'

export function midRunMessage(content: unknown, timestamp = 0): AgentMessage {
  return { role: 'user', content, timestamp, midRun: true } as unknown as AgentMessage
}

/** 这条消息是不是界面上一条用户气泡的开头 */
export function startsUserTurn(message: AgentMessage): boolean {
  const { role, midRun } = message as { role?: string; midRun?: boolean }
  return role === 'user' && midRun !== true
}
