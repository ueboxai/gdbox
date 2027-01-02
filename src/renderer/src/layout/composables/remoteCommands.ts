/**
 * 手机端远程控制的操作在这里落地（#15）。
 *
 * 主进程不直接起 agent：对话只有渲染层一处在写（消息、气泡、标题、队列），
 * 手机发来的一句话和桌面上敲的一句走同一条路 —— 气泡照常出现、流式照常画，
 * 用户回到电脑前看到的是同一份对话。
 */

import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'

import { isCodexHarness } from '@core/shared/codexHarness'
import type { RemoteAttachment, RemoteCommand } from '@core/shared/remoteAccess'
import { agentV3API } from '@renderer/api/agentV3'
import { remoteAPI } from '@renderer/api/remote'
import { useAgentStreamStore } from '@renderer/store/modules/agentStream'
import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import { usePendingApprovalsStore } from '@renderer/store/modules/pendingApprovals'
import { useTabsStore } from '@renderer/store/modules/tabs'
import {
  answerAgentQuestion,
  holdAgentQuestion
} from '@renderer/views/Assistant/composables/agentEventDispatcher'
import { appExecuteAgent } from '@renderer/views/Assistant/composables/appAgentRunner'
import { ensureSessionWithTitle } from '@renderer/views/Assistant/composables/chatSendPrimitives'
import { useConnectedProjects } from '@renderer/composables/useBridgeStatus'

import {
  createRemoteManagePort,
  createRemoteSettingsPort,
  createRemoteSteer,
  type RemoteManagePort,
  type RemoteSettingsPort,
  type RemoteSteer
} from './remoteSettings'
import { bindRememberedCodex } from '@renderer/views/Assistant/composables/codexModels'
import { stopPreparingRun } from '@renderer/views/Assistant/composables/preparingRuns'
import { createRemoteRewind, type RemoteRewindPort } from './remoteRewind'
import { createAttachmentReaders, prepareTurn, type PreparedTurn } from './remoteAttachments'

export interface RemoteCommandDeps {
  chatStore: ReturnType<typeof useChatSessionsStore>
  chatMsgStore: ReturnType<typeof useChatMessagesStore>
  streamStore: ReturnType<typeof useAgentStreamStore>
  approvals: ReturnType<typeof usePendingApprovalsStore>
  ensureTitle(chatId: string, text: string): void
  settings: RemoteSettingsPort
  manage: RemoteManagePort
  steer: RemoteSteer
  /** 等这条对话空出来；等不到回 false */
  waitIdle(chatId: string): Promise<boolean>
  rewind: RemoteRewindPort
  /** 压缩这条对话的上下文；跑着的时候不让压 */
  compact(chatId: string, agentSessionId: string): Promise<RemoteOutcome>
  /** 带附件的话整理成这一轮的消息 */
  prepare(text: string, attachments: RemoteAttachment[]): Promise<PreparedTurn>
}

const IDLE_WAIT_MS = 20_000

/**
 * 查询结果经 IPC 结构化克隆交给主进程，从 store 里拿出来的对象是 Vue 的响应式代理，克隆时抛
 * 「An object could not be cloned」（如对话设置里的上下文用量）。最后反正是 HTTP 的 JSON，先转成纯数据
 */
export function plainData(data: unknown): unknown {
  return data === undefined ? undefined : JSON.parse(JSON.stringify(data))
}

/** 办一件。回 null 表示办成了，字符串是给手机看的错误码，`{ data }` 是查询的结果 */
export type RemoteOutcome = string | null | { data: unknown }

/** 发出一轮：气泡、标题、起跑。和桌面发送一样，附件正文和音视频随这一轮交给 agent */
async function startTurn(
  chatId: string,
  text: string,
  attachments: RemoteAttachment[] | undefined,
  deps: RemoteCommandDeps
): Promise<void> {
  if (!attachments?.length) {
    deps.chatMsgStore.pushUser(chatId, text)
    deps.ensureTitle(chatId, text)
    void appExecuteAgent(text, undefined, { chatSid: chatId })
    return
  }
  const turn = await deps.prepare(text, attachments)
  deps.chatMsgStore.pushUser(chatId, turn.content, undefined, turn.files)
  deps.ensureTitle(chatId, text || attachments[0].name)
  void appExecuteAgent(turn.content, turn.context, {
    chatSid: chatId,
    ...(turn.mediaFiles ? { mediaFiles: turn.mediaFiles } : {})
  })
}

export async function runRemoteCommand(
  command: RemoteCommand,
  deps: RemoteCommandDeps
): Promise<RemoteOutcome> {
  const { chatStore, streamStore, approvals } = deps
  if (command.type === 'options') return { data: await deps.settings.options() }
  if (command.type === 'new') {
    if (chatStore.sessionById(command.chatId)) return 'exists'
    deps.ensureTitle(command.chatId, command.text || command.attachments?.[0]?.name || '')
    // 设置要在起这一轮之前落到对话上：模型、审批档位都是起跑那一刻定的
    if (command.settings) {
      const error = await deps.settings.apply(command.chatId, command.settings)
      if (error) return error
    }
    bindRememberedCodex(command.chatId)
    if (command.project?.name) deps.settings.bindProject(command.chatId, command.project)
    await startTurn(command.chatId, command.text, command.attachments, deps)
    return null
  }
  if (!chatStore.sessionById(command.chatId)) return 'notFound'
  const agentSessionId = chatStore.getAgentSessionId(command.chatId)
  // 桌面上这两个按钮也不出现：历史在 Codex 那边，倒不回去
  const rewinds = command.type === 'regenerate' || command.type === 'edit'
  if (rewinds && isCodexHarness(chatStore.getModel(command.chatId))) return 'unsupported'

  switch (command.type) {
    case 'getSettings':
      return { data: await deps.settings.get(command.chatId) }
    case 'setSettings': {
      // 跑着的时候换模型桌面上也不让：这一轮用哪个模型起跑那一刻就定了
      if (command.settings.model && streamStore.isBusy(command.chatId)) return 'busy'
      return deps.settings.apply(command.chatId, command.settings)
    }
    case 'rename': {
      const title = command.title.trim()
      if (!title) return 'empty'
      await deps.manage.rename(command.chatId, title.slice(0, 200))
      return null
    }
    case 'pin':
      await deps.manage.pin(command.chatId, command.pinned)
      return null
    case 'archive':
      await deps.manage.archive(command.chatId, command.archived)
      return null
    case 'regenerate':
      return deps.rewind.regenerate(command.chatId, command.messageId)
    case 'edit': {
      const text = command.text.trim()
      if (!text) return 'empty'
      return deps.rewind.edit(command.chatId, command.messageId, text)
    }
    case 'compact': {
      if (streamStore.isBusy(command.chatId)) return 'busy'
      if (!agentSessionId) return 'empty'
      return deps.compact(command.chatId, agentSessionId)
    }
    case 'delete': {
      if (streamStore.isBusy(command.chatId)) return 'busy'
      await deps.manage.remove(command.chatId)
      return null
    }
    case 'send': {
      // 正在跑：和桌面上运行中打字一样，插进这一轮。回 steered 让手机把它画在这一轮里面。
      // 带附件的不插：等这一轮跑完当新的一轮发
      if (streamStore.isBusy(command.chatId)) {
        const steerable = !command.attachments?.length && agentSessionId
        if (steerable && (await deps.steer(command.chatId, agentSessionId, command.text))) {
          return { data: { steered: true } }
        }
        // 插不进去多半是这一轮正在收尾：等它放手，再当新的一轮发，话不丢
        if (!(await deps.waitIdle(command.chatId))) return 'busy'
      }
      await startTurn(command.chatId, command.text, command.attachments, deps)
      return null
    }
    case 'stop': {
      if (!agentSessionId) return 'notRunning'
      if (!stopPreparingRun(agentSessionId)) await agentV3API.stop(agentSessionId)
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
      if (command.action === 'hold') holdAgentQuestion(agentSessionId, command.toolCallId)
      else answerAgentQuestion(agentSessionId, command.toolCallId, command.action, command.answers)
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
  const connectedProjects = useConnectedProjects()
  const readers = createAttachmentReaders(t)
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
      }),
    settings: createRemoteSettingsPort(connectedProjects),
    manage: createRemoteManagePort(),
    steer: createRemoteSteer(),
    rewind: createRemoteRewind(),
    prepare: (text, attachments) => prepareTurn(text, attachments, readers),
    async compact(chatId, agentSessionId) {
      const result = await agentV3API.compact(agentSessionId)
      if (!result.success) return result.reason
      chatStore.setContextUsage(chatId, {
        tokens: result.tokensAfter,
        contextWindow: result.contextWindow
      })
      return {
        data: {
          tokensBefore: result.tokensBefore,
          tokensAfter: result.tokensAfter,
          contextWindow: result.contextWindow
        }
      }
    },
    waitIdle: async (chatId) => {
      const streamStore = useAgentStreamStore()
      const until = Date.now() + IDLE_WAIT_MS
      while (streamStore.isBusy(chatId)) {
        if (Date.now() > until) return false
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      return true
    }
  }

  remoteAPI.onCommand((message) => {
    const { id, ...command } = message
    runRemoteCommand(command as RemoteCommand, deps)
      .then((outcome) => {
        if (outcome !== null && typeof outcome === 'object')
          remoteAPI.reply(id, true, undefined, plainData(outcome.data))
        else remoteAPI.reply(id, outcome === null, outcome ?? undefined)
      })
      .catch((error: unknown) =>
        remoteAPI.reply(id, false, error instanceof Error ? error.message : String(error))
      )
  })
}
