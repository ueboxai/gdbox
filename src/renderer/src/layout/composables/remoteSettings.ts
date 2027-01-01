/**
 * 手机端读写对话设置（模型、思考档位、审批档位、项目）和管理对话（#15）。
 *
 * 全部走桌面输入框、侧边栏用的同一批 store 和 API：手机上换了模型，桌面输入框里
 * 那个下拉跟着变；桌面上改了，手机下次打开也看到新的。没有第二份状态。
 */

import { nextTick, type Ref } from 'vue'

import type {
  RemoteApprovalMode,
  RemoteChatSettings,
  RemoteChatSettingsPatch,
  RemoteModelRef,
  RemoteOptions,
  RemoteProjectRef
} from '@core/shared/remoteAccess'
import { REMOTE_APPROVAL_MODES } from '@core/shared/remoteAccess'
import { isCodexHarness } from '@core/shared/codexHarness'
import { aiProviderAPI } from '@renderer/api/aiProvider'
import { agentV3API } from '@renderer/api/agentV3'
import i18n from '@renderer/i18n'
import {
  collectKnownProjects,
  libraryProjectRefs,
  listProjectChoices,
  type ConnectedProjectRef
} from '@renderer/layout/composables/chatSessionGrouping'
import { useAIConfigStore } from '@renderer/store/modules/aiConfig'
import { useAgentStreamStore } from '@renderer/store/modules/agentStream'
import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import { useChatSidebarStore } from '@renderer/store/modules/chatSidebarStore'
import { useTabsStore } from '@renderer/store/modules/tabs'
import { deleteChatSession } from '@renderer/composables/deleteChatSession'
import { chatHistoryStorage } from '@renderer/utils/chatHistoryStorage'
import { skillDescription, skillDisplayName } from '@renderer/utils/skillDescription'
import { buildAgentModelCatalog } from '@renderer/views/Assistant/composables/agentModelSelection'
import {
  chatModelOf,
  codexModelSource,
  loadCodexModels
} from '@renderer/views/Assistant/composables/codexModels'
import {
  resolvePermissionMode,
  setPermissionMode
} from '@renderer/views/Assistant/composables/sessionPermissionMode'
import { THINKING_LADDER } from '@renderer/views/Assistant/composables/thinkingLevels'
import { listConnectedProjects } from '@renderer/views/Assistant/composables/ueProjectContext'

const CODEX_WAIT_MS = 8000

/** 设置读写 */
export interface RemoteSettingsPort {
  options(): Promise<RemoteOptions>
  get(chatId: string): Promise<RemoteChatSettings>
  /** 回 null 表示改好了，否则是错误码 */
  apply(chatId: string, patch: RemoteChatSettingsPatch): Promise<string | null>
  bindProject(chatId: string, project: RemoteProjectRef): void
}

/** 对话管理 */
export interface RemoteManagePort {
  rename(chatId: string, title: string): Promise<void>
  pin(chatId: string, pinned: boolean): Promise<void>
  archive(chatId: string, archived: boolean): Promise<void>
  remove(chatId: string): Promise<void>
}

/** 运行中插一句话。回 true 表示送进去了 */
export type RemoteSteer = (chatId: string, agentSessionId: string, text: string) => Promise<boolean>

function isApprovalMode(value: unknown): value is RemoteApprovalMode {
  return typeof value === 'string' && (REMOTE_APPROVAL_MODES as readonly string[]).includes(value)
}

function toConnectedRefs(projects: unknown[]): ConnectedProjectRef[] {
  return listConnectedProjects(projects).map((project) => ({
    projectName: project.projectName,
    projectPath: project.projectPath,
    engineVersion: project.engineVersion
  }))
}

/** 当前模型支持哪几档思考，按阶梯顺序，`auto` 打头 */
async function thinkingLevelsFor(model: RemoteModelRef | null): Promise<string[]> {
  try {
    const support = await agentV3API.thinkingLevels(model ?? undefined)
    if (!support) return [...THINKING_LADDER]
    return THINKING_LADDER.filter((level) => level === 'auto' || support.levels.includes(level))
  } catch {
    return [...THINKING_LADDER]
  }
}

export function createRemoteSettingsPort(
  connectedProjects: Ref<unknown[] | null>
): RemoteSettingsPort {
  const chatStore = useChatSessionsStore()
  const aiConfig = useAIConfigStore()
  const sidebarStore = useChatSidebarStore()

  async function projectChoices(): Promise<RemoteOptions['projects']> {
    let library: ConnectedProjectRef[] = []
    try {
      const res = await window.api.database.project.getAll()
      if (res?.success) library = libraryProjectRefs(res.data || [])
    } catch {
      // 项目库读不到就只列已知的
    }
    const choices = listProjectChoices(
      collectKnownProjects(chatStore.displayableSessions, [
        ...sidebarStore.manualProjects,
        ...library
      ]),
      toConnectedRefs(connectedProjects.value ?? [])
    )
    return choices.map((choice) => ({
      name: choice.project.projectName,
      ...(choice.project.projectPath ? { path: choice.project.projectPath } : {}),
      connected: choice.connected
    }))
  }

  return {
    async options() {
      const [settings] = await Promise.all([
        aiProviderAPI.getSettings(),
        // Codex 头一回要几秒才起得来，手机在等整份选项：等不及就先给盒子的，下次打开再带上
        Promise.race([
          loadCodexModels(),
          new Promise((resolve) => setTimeout(resolve, CODEX_WAIT_MS))
        ])
      ])
      const catalog = buildAgentModelCatalog(
        settings,
        chatModelOf(undefined),
        codexModelSource(undefined)
      )
      // 手机一打开新对话就来要选项：接下来多半就是发第一句，让 Codex 先把对话开着
      if (isCodexHarness(catalog.binding)) void agentV3API.prepareCodex()
      return {
        models: catalog.options.map((option) => ({
          providerId: option.providerId,
          providerName: option.providerName,
          modelId: option.modelId,
          name: option.modelName,
          ...(option.badge ? { badge: option.badge } : {}),
          ...(isCodexHarness(option) ? { harness: 'codex' as const } : {})
        })),
        defaultModel: catalog.binding
          ? { providerId: catalog.binding.providerId, modelId: catalog.binding.modelId }
          : null,
        approvalModes: REMOTE_APPROVAL_MODES,
        defaultApprovalMode: aiConfig.agentPermissionMode,
        projects: await projectChoices(),
        skills: await enabledSkills()
      }
    },

    async get(chatId) {
      const settings = await aiProviderAPI.getSettings()
      const catalog = buildAgentModelCatalog(
        settings,
        chatStore.getModel(chatId),
        codexModelSource(chatId)
      )
      const model = catalog.binding
        ? { providerId: catalog.binding.providerId, modelId: catalog.binding.modelId }
        : null
      const project = chatStore.sessionById(chatId)?.project
      const usage = chatStore.getContextUsage(chatId)
      return {
        model,
        ...(isCodexHarness(model) ? { harness: 'codex' as const } : {}),
        approvalMode: resolvePermissionMode(chatId),
        thinkingLevel: aiConfig.agentThinkingLevel,
        thinkingLevels: await thinkingLevelsFor(model),
        project: project?.projectName
          ? {
              name: project.projectName,
              ...(project.projectPath ? { path: project.projectPath } : {})
            }
          : null,
        // 这份结果要过 IPC，store 里的响应式代理克隆不了，得拷成普通对象
        contextUsage: usage ? { ...usage } : null
      }
    },

    async apply(chatId, patch) {
      if (patch.approvalMode !== undefined) {
        if (!isApprovalMode(patch.approvalMode)) return 'badRequest'
        setPermissionMode(chatId, patch.approvalMode)
      }
      if (patch.thinkingLevel !== undefined) {
        if (!(THINKING_LADDER as readonly string[]).includes(patch.thinkingLevel))
          return 'badRequest'
        aiConfig.setAgentThinkingLevel(patch.thinkingLevel as (typeof THINKING_LADDER)[number])
      }
      if (patch.model) {
        const { providerId, modelId } = patch.model
        const codex = isCodexHarness(patch.model)
        const [settings] = await Promise.all([
          aiProviderAPI.getSettings(),
          codex ? loadCodexModels() : undefined
        ])
        const source = codexModelSource(chatId)
        const current = chatStore.getModel(chatId)
        if (source.started && isCodexHarness(current) !== codex) return 'harnessMismatch'
        const known = buildAgentModelCatalog(settings, current, source).options.some(
          (option) => option.providerId === providerId && option.modelId === modelId
        )
        if (!known) return 'unknownModel'
        // 和桌面输入框一样：先改这条对话，再改新对话的默认。Codex 的模型不能当默认
        chatStore.setModel(chatId, patch.model)
        aiConfig.setNewChatCodexModel(codex ? modelId : undefined)
        if (!codex) await aiProviderAPI.setAgentRole(patch.model)
      }
      return null
    },

    bindProject(chatId, project) {
      chatStore.setProject(chatId, {
        projectName: project.name,
        ...(project.path ? { projectPath: project.path } : {})
      })
    }
  }
}

/**
 * 开着的技能，名字和一句说明。读不到就不给（手机上那一栏不显示）。
 * 显示名和说明按桌面当前语言取，和桌面输入框的技能菜单一致；`name` 仍是 `$名字` 插入用的键。
 */
async function enabledSkills(): Promise<NonNullable<RemoteOptions['skills']>> {
  try {
    const { skills } = await agentV3API.listSkills()
    const { t, te } = i18n.global
    return skills
      .filter((skill) => skill.enabled)
      .map((skill) => {
        const label = skillDisplayName(skill, te, t)
        return {
          name: skill.name,
          ...(label !== skill.name ? { label } : {}),
          description: skillDescription(skill, te, t)
        }
      })
  } catch {
    return []
  }
}

export function createRemoteManagePort(): RemoteManagePort {
  const chatStore = useChatSessionsStore()
  const chatMsgStore = useChatMessagesStore()
  const tabsStore = useTabsStore()
  // 改完先落盘再回话：手机紧接着会回读磁盘上的列表（持久化插件在下一拍才写进存储）
  const persisted = async (): Promise<void> => {
    await nextTick()
    await chatHistoryStorage.flushNow()
  }
  return {
    async rename(chatId, title) {
      chatStore.updateTitle(chatId, title)
      await persisted()
    },
    async pin(chatId, pinned) {
      chatStore.setPinned(chatId, pinned)
      await persisted()
    },
    async archive(chatId, archived) {
      chatStore.setArchived(chatId, archived)
      await persisted()
    },
    async remove(chatId) {
      await deleteChatSession({
        chatSid: chatId,
        agentSessionId: chatStore.getAgentSessionId(chatId) || undefined,
        deleteTranscript: (sessionId) => window.api.agentV3.deleteSession({ sessionId }),
        dropMessages: (id) => chatMsgStore.dropSession(id),
        removeSession: (id) => chatStore.removeSession(id),
        listTabs: () => tabsStore.historyTabs.map((tab) => ({ key: tab.key, path: tab.path })),
        closeTab: (key) => tabsStore.removeTab(key)
      })
      await persisted()
    }
  }
}

/**
 * 和桌面输入框运行中打字同一件事：话在当前这一步结束后送进去，写进正在跑的那条回复的时间线。
 * 没有流在跑（刚好收尾）就退回普通用户气泡。
 */
export function createRemoteSteer(): RemoteSteer {
  const streamStore = useAgentStreamStore()
  const chatMsgStore = useChatMessagesStore()
  return async (chatId, agentSessionId, text) => {
    const result = await agentV3API.steer(agentSessionId, text)
    if (!result?.success) return false
    streamStore.flushBuffer(agentSessionId)
    if (!streamStore.pushUserSteer(agentSessionId, text, result.steerId)) {
      chatMsgStore.pushUser(chatId, text)
    }
    return true
  }
}
