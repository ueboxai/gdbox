/** 本机 Codex 的模型清单，以及新对话要不要从 Codex 起步。各处共用一份 */

import { shallowRef } from 'vue'

import { CODEX_HARNESS_PROVIDER_ID, type CodexHarnessModel } from '@core/shared/codexHarness'
import { agentV3API } from '@renderer/api/agentV3'
import { useAIConfigStore } from '@renderer/store/modules/aiConfig'
import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import { useChatSessionsStore, type SessionModel } from '@renderer/store/modules/chatSessions'

import type { CodexModelSource } from './agentModelSelection'

/** null = 还没问过 */
const models = shallowRef<CodexHarnessModel[] | null>(null)

/**
 * 问一次清单。要把 Codex 进程拉起来，头一回得几秒，所以只在用户打开模型下拉、
 * 或者这条对话要用 Codex 时才问，不在启动时问。主进程有缓存，重复问不费事。
 */
export async function loadCodexModels(): Promise<void> {
  try {
    models.value = await agentV3API.codexModels()
  } catch (error) {
    console.warn('[Codex] 读取模型清单失败:', error)
  }
}

function isStarted(chatSid: string | undefined): boolean {
  return !!chatSid && useChatMessagesStore().getMessages(chatSid).length > 0
}

export function codexModelSource(chatSid: string | undefined): CodexModelSource {
  return { models: models.value ?? [], started: isStarted(chatSid) }
}

/** 上次选的那个。Codex 已经不能用就没有，那个模型下架了就用清单里的第一个 */
function rememberedCodexModel(): SessionModel | undefined {
  const modelId = useAIConfigStore().newChatCodexModel
  if (!modelId) return undefined
  const list = models.value
  const usable = !list || list.some((model) => model.id === modelId) ? modelId : list[0]?.id
  return usable ? { providerId: CODEX_HARNESS_PROVIDER_ID, modelId: usable } : undefined
}

/** 这条对话用哪个模型：绑过的优先，还没开聊的看上次选的是不是 Codex。都没有就是全局默认 */
export function chatModelOf(chatSid: string | undefined): SessionModel | undefined {
  const bound = chatSid ? useChatSessionsStore().getModel(chatSid) : undefined
  return bound ?? (isStarted(chatSid) ? undefined : rememberedCodexModel())
}

/** 发第一句之前把上面那个结果记到对话上。要在用户的话进消息列表之前调 */
export function bindRememberedCodex(chatSid: string): void {
  const store = useChatSessionsStore()
  if (store.getModel(chatSid)) return
  const model = chatModelOf(chatSid)
  if (model) store.setModel(chatSid, model)
}
