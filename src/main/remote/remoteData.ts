/**
 * 远程控制读对话：直接读渲染层落的盘（`chat-history/`），不经过渲染层。
 *
 * 渲染层每 2 秒节流写一次盘，所以正在跑的那一轮在盘上会落后一点；实时进度走
 * `runObserver` 的信号，跑完再来这里读一次就齐了。
 *
 * 只给手机看得懂的东西：正文和用过的工具名。附件、思考过程、元数据都不出这台机器。
 */

import { promises as fs } from 'node:fs'
import { join } from 'node:path'

import { fileNameFor } from '../ipc/chatSessionFiles'

export interface RemoteChatSummary {
  id: string
  title: string
  updatedAt: number
  preview?: string
  project?: string
  /** 内核 session id，和 runObserver 信号里的 sessionId 对得上 */
  agentSessionId?: string
}

export interface RemoteChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  tools: string[]
  status?: string
  outcome?: string
}

interface StoredSession {
  id?: unknown
  title?: unknown
  updatedAt?: unknown
  lastMessagePreview?: unknown
  project?: { projectName?: unknown } | null
  archived?: unknown
  agentSessionId?: unknown
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

async function readSessions(userData: string): Promise<StoredSession[]> {
  try {
    const raw = JSON.parse(
      await fs.readFile(join(userData, 'chat-history', 'chat-sessions.json'), 'utf8')
    ) as { sessions?: unknown }
    return Array.isArray(raw.sessions) ? (raw.sessions as StoredSession[]) : []
  } catch {
    return []
  }
}

export async function listRemoteChats(userData: string): Promise<RemoteChatSummary[]> {
  return (await readSessions(userData))
    .filter((session) => str(session.id) && session.archived !== true)
    .map((session) => ({
      id: str(session.id),
      title: str(session.title) || str(session.id),
      updatedAt: Number(session.updatedAt) || 0,
      ...(str(session.lastMessagePreview) ? { preview: str(session.lastMessagePreview) } : {}),
      ...(str(session.project?.projectName) ? { project: str(session.project?.projectName) } : {}),
      ...(str(session.agentSessionId) ? { agentSessionId: str(session.agentSessionId) } : {})
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 内核 session id → 对话 id。对不上回空串 */
export async function chatIdForAgentSession(
  userData: string,
  agentSessionId: string
): Promise<string> {
  const match = (await readSessions(userData)).find(
    (session) => str(session.agentSessionId) === agentSessionId
  )
  return match ? str(match.id) : ''
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((item) => (item?.type === 'text' ? str(item.text) : ''))
    .filter(Boolean)
    .join('\n')
}

function toolsOf(process: unknown): string[] {
  if (!Array.isArray(process)) return []
  return process
    .filter((item) => item?.type === 'tool-call')
    .map((item) => str(item.data?.name) || str(item.data?.toolName))
    .filter(Boolean)
}

/** 一条对话的消息。对话不存在回 null */
export async function readRemoteChat(
  userData: string,
  chatId: string
): Promise<RemoteChatMessage[] | null> {
  if (!(await readSessions(userData)).some((session) => str(session.id) === chatId)) return null
  let messages: unknown
  try {
    messages = (
      JSON.parse(
        await fs.readFile(join(userData, 'chat-history', 'sessions', fileNameFor(chatId)), 'utf8')
      ) as { messages?: unknown }
    ).messages
  } catch {
    return []
  }
  if (!Array.isArray(messages)) return []
  return messages
    .filter((message) => message?.role === 'user' || message?.role === 'assistant')
    .map((message, index) => ({
      id: str(message.id) || String(index),
      role: message.role,
      text: textOf(message.content),
      tools: toolsOf(message.agentProcess),
      ...(str(message.status) ? { status: str(message.status) } : {}),
      ...(str(message.outcome) ? { outcome: str(message.outcome) } : {})
    }))
}
