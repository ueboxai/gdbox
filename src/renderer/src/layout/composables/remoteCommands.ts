/**
 * 手机端远程控制的操作在这里落地（#15）。
 *
 * 主进程不直接起 agent：对话只有渲染层一处在写（消息、气泡、标题、队列），
 * 手机发来的一句话和桌面上敲的一句走同一条路 —— 气泡照常出现、流式照常画，
 * 用户回到电脑前看到的是同一份对话。
 */

import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'

import type { RemoteCommand } from '@core/shared/remoteAccess'
import { agentV3API } from '@renderer/api/agentV3'
import { remoteAPI } from '@renderer/api/remote'
import { useAgentStreamStore } from '@renderer/store/modules/agentStream'
import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import { usePendingApprovalsStore } from '@renderer/store/modules/pendingApprovals'
import { useTabsStore } from '@renderer/store/modules/tabs'
import { answerAgentQuestion } from '@renderer/views/Assistant/composables/agentEventDispatcher'
import { appExecuteAgent } from '@renderer/views/Assistant/composables/appAgentRunner'
import { ensureSessionWithTitle } from '@renderer/views/Assistant/composables/chatSendPrimitives'

export interface RemoteCommandDeps {
  chatStore: ReturnType<typeof useChatSessionsStore>
  chatMsgStore: ReturnType<typeof useChatMessagesStore>
  streamStore: ReturnType<typeof useAgentStreamStore>
  approvals: ReturnType<typeof usePendingApprovalsStore>
  ensureTitle(chatId: string, text: string): void
}

/** 办一件。回 null 表示办成了，否则是给手机看的错误码 */
export async function runRemoteCommand(
  command: RemoteCommand,
  deps: RemoteCommandDeps
): Promise<string | null> {
  const { chatStore, chatMsgStore, streamStore, approvals } = deps
  if (command.type === 'new') {
    if (chatStore.sessionById(command.chatId)) return 'exists'
    deps.ensureTitle(command.chatId, command.text)
    chatMsgStore.pushUser(command.chatId, command.text)
    void appExecuteAgent(command.text, undefined, { chatSid: command.chatId })
    return null
  }
  if (!chatStore.sessionById(command.chatId)) return 'notFound'
  const agentSessionId = chatStore.getAgentSessionId(command.chatId)

  switch (command.type) {
    case 'send': {
      // 正在跑的时候发会被主进程顶回 SESSION_BUSY，而气泡已经推上去了
      if (streamStore.isBusy(command.chatId)) return 'busy'
      chatMsgStore.pushUser(command.chatId, command.text)
      deps.ensureTitle(command.chatId, command.text)
      void appExecuteAgent(command.text, undefined, { chatSid: command.chatId })
      return null
    }
    case 'stop': {
      if (!agentSessionId) return 'notRunning'
      await agentV3API.stop(agentSessionId)
      return null
    }
    case 'approval': {
      // 卡片还在就走卡片那条路，顺手把桌面上的卡片收掉
      if (approvals.queue.some((item) => item.toolCallId === command.toolCallId)) {
        approvals.reply(command.toolCallId, command.verdict)
      } else {
        agentV3API.replyApproval(command.toolCallId, command.verdict)
      }
      return null
    }
    case 'question': {
      if (!agentSessionId) return 'notRunning'
      answerAgentQuestion(agentSessionId, command.toolCallId, command.action, command.answers)
      return null
    }
    default:
      return 'unknown'
  }
}

/** 在常驻布局的 setup 里调一次 */
export function useRemoteCommands(): void {
  const route = useRoute()
  const { t } = useI18n()
  const chatStore = useChatSessionsStore()
  const tabsStore = useTabsStore()
  const deps: RemoteCommandDeps = {
    chatStore,
    chatMsgStore: useChatMessagesStore(),
    streamStore: useAgentStreamStore(),
    approvals: usePendingApprovalsStore(),
    ensureTitle: (chatId, text) =>
      ensureSessionWithTitle(chatId, text, {
        chatStore,
        tabsStore,
        route,
        unnamedTitle: t('assistant.chatFlow.unnamedChat')
      })
  }

  remoteAPI.onCommand((message) => {
    const { id, ...command } = message
    runRemoteCommand(command as RemoteCommand, deps)
      .then((error) => remoteAPI.reply(id, error === null, error ?? undefined))
      .catch((error: unknown) =>
        remoteAPI.reply(id, false, error instanceof Error ? error.message : String(error))
      )
  })
}
