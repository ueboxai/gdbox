/**
 * 清空上下文：开一条新对话，沿用当前对话的设置，历史一条不带。
 *
 * 用户要的是「模型从头来」，不是「删掉记录」—— 原对话留在侧边栏里，随时能翻回去，
 * 所以不需要确认框。原来那个「清空对话」是就地删消息，不可撤销，已经去掉了。
 *
 * 和压缩的区别：压缩留着摘要，模型还记得大概；这个什么都不留。和「新对话」的区别：
 * 新对话要重新选工程、重新绑知识库，用户嫌麻烦，正是为这个才来要「清空」。
 *
 * 带过去的是「在哪干、用什么干」：工程归属、知识库、模型、Agent 模式、权限档位。
 * 上下文用量不带 —— 新对话还没跑过，那个数是旧对话的。
 */

import type {
  ChatPermissionMode,
  ChatSessionProject,
  SessionModel,
  useChatSessionsStore
} from '@renderer/store/modules/chatSessions'

type ChatStore = ReturnType<typeof useChatSessionsStore>

export interface FreshContextDeps {
  chatStore: Pick<
    ChatStore,
    | 'sessionById'
    | 'createSession'
    | 'setProject'
    | 'clearProject'
    | 'setAgentMode'
    | 'setModel'
    | 'setBoundNotebook'
    | 'getPermissionMode'
    | 'setPermissionMode'
  >
  /**
   * 对话上没记模型（存量对话）时去主进程执行记录里查。
   * 不查的话新对话落到全局默认，和用户刚才用的对不上。
   */
  savedModel: (agentSessionId: string) => Promise<SessionModel | null>
  newChatSid: () => string
  title: string
}

/** 返回新对话的 sid；源对话不存在时返回 null */
export async function startFreshContext(
  chatSid: string,
  deps: FreshContextDeps
): Promise<string | null> {
  const { chatStore } = deps
  const source = chatStore.sessionById(chatSid)
  if (!source) return null

  let model = source.model
  if (!model && source.agentSessionId) {
    model = (await deps.savedModel(source.agentSessionId).catch(() => null)) ?? undefined
  }
  const permissionMode: ChatPermissionMode | undefined = chatStore.getPermissionMode(chatSid)

  const newSid = deps.newChatSid()
  chatStore.createSession(newSid, deps.title)

  copyProject(chatStore, newSid, source.project)
  chatStore.setAgentMode(newSid, source.agentMode ?? true)
  if (model) chatStore.setModel(newSid, { ...model })
  if (source.boundNotebook) chatStore.setBoundNotebook(newSid, source.boundNotebook)
  if (permissionMode) chatStore.setPermissionMode(newSid, permissionMode)

  return newSid
}

/**
 * `undefined`（从没定过）和 `null`（用户明说不归属）要分开带：
 * 把 null 丢成 undefined，新对话第一条消息就可能被自动归进别的工程。
 */
function copyProject(
  chatStore: FreshContextDeps['chatStore'],
  newSid: string,
  project: ChatSessionProject | null | undefined
): void {
  if (project === undefined) return
  if (project === null) {
    chatStore.clearProject(newSid)
    return
  }
  chatStore.setProject(newSid, project)
}
