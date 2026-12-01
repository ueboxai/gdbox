/**
 * 手机上的「重新生成」「编辑后重发」（#15）。
 *
 * 和桌面 Welcome 的 handleBubbleRetry / handleUserConfirmEdit 同一套步骤，只是不依赖对话页组件：
 * 删掉这条之后的界面消息 → 把内核 transcript 截回到同一处 → 重新起这一轮。
 * 确认框在手机上弹；跑着的时候不让做（手机上那时也不显示这两个按钮）。
 */

import type { ChatMessage, ChatMessageContent } from '@renderer/store/modules/chatMessages'
import { agentV3API } from '@renderer/api/agentV3'
import { useAgentStreamStore } from '@renderer/store/modules/agentStream'
import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import { appExecuteAgent } from '@renderer/views/Assistant/composables/appAgentRunner'
import {
  countUserTurnsBefore,
  rewindTranscript
} from '@renderer/views/Assistant/composables/transcriptRewind'

export interface RemoteRewindPort {
  /** 回 null 表示已重新起跑，否则是错误码 */
  regenerate(chatId: string, messageId: string): Promise<string | null>
  edit(chatId: string, messageId: string, text: string): Promise<string | null>
}

export interface RewindDeps {
  messages(chatId: string): ChatMessage[]
  isBusy(chatId: string): boolean
  agentSessionId(chatId: string): string | null
  deleteFrom(chatId: string, index: number): void
  pushUser(
    chatId: string,
    content: ChatMessageContent,
    sources?: ChatMessage['mentionedSources']
  ): void
  truncate: Parameters<typeof rewindTranscript>[2]
  run(chatId: string, content: ChatMessageContent): void
}

/** 原来的图留着，只换文字 —— 和桌面编辑一样 */
function withNewText(original: ChatMessageContent, text: string): ChatMessageContent {
  if (typeof original === 'string') return text
  const images = original.filter((item) => item.type === 'image_url')
  return images.length > 0 ? [{ type: 'text', text }, ...images] : text
}

export function createRewind(deps: RewindDeps): RemoteRewindPort {
  return {
    async regenerate(chatId, messageId) {
      if (deps.isBusy(chatId)) return 'busy'
      const messages = deps.messages(chatId)
      const index = messages.findIndex((message) => message.id === messageId)
      if (index < 0 || messages[index].role !== 'assistant') return 'notFound'
      let userIndex = index - 1
      while (userIndex >= 0 && messages[userIndex].role !== 'user') userIndex--
      if (userIndex < 0) return 'notFound'
      const userContent = messages[userIndex].content
      deps.deleteFrom(chatId, index)
      await rewindTranscript(
        deps.agentSessionId(chatId),
        countUserTurnsBefore(messages, userIndex),
        deps.truncate
      )
      deps.run(chatId, userContent)
      return null
    },

    async edit(chatId, messageId, text) {
      if (deps.isBusy(chatId)) return 'busy'
      const messages = deps.messages(chatId)
      const index = messages.findIndex((message) => message.id === messageId)
      if (index < 0 || messages[index].role !== 'user') return 'notFound'
      const original = messages[index]
      const content = withNewText(original.content, text)
      deps.deleteFrom(chatId, index)
      await rewindTranscript(
        deps.agentSessionId(chatId),
        countUserTurnsBefore(messages, index),
        deps.truncate
      )
      deps.pushUser(chatId, content, original.mentionedSources)
      deps.run(chatId, content)
      return null
    }
  }
}

export function createRemoteRewind(): RemoteRewindPort {
  const chatMsgStore = useChatMessagesStore()
  const chatStore = useChatSessionsStore()
  const streamStore = useAgentStreamStore()
  return createRewind({
    messages: (chatId) => chatMsgStore.getMessages(chatId),
    isBusy: (chatId) => streamStore.isBusy(chatId),
    agentSessionId: (chatId) => chatStore.getAgentSessionId(chatId) || null,
    deleteFrom: (chatId, index) => chatMsgStore.deleteMessagesFromIndex(chatId, index),
    pushUser: (chatId, content, sources) => chatMsgStore.pushUser(chatId, content, sources),
    truncate: (sessionId, keep) => agentV3API.truncateSession(sessionId, keep),
    run: (chatId, content) => void appExecuteAgent(content, undefined, { chatSid: chatId })
  })
}
