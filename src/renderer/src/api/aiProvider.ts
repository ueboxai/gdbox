import { unwrapResult } from '@renderer/common/utils'
import { invalidateModelLimitsCache } from '@renderer/services/notebook/contextBudget'
import type { ModelCheckup } from '@core/shared/agentTeam'
import type {
  AiProviderResult,
  ModelBinding,
  ModelCheckupView,
  ProbeFailure,
  RelayConnectResponse,
  SettingsView
} from '@core/shared/aiProvider'

function unwrapAiProviderResult<T>(result: AiProviderResult<T>, defaultError: string): T {
  if (result.ok) {
    return unwrapResult({ success: true, data: result.data }, defaultError)
  }
  return unwrapResult({ success: false, data: undefined as T, error: result.error }, defaultError)
}

/**
 * AI Provider IPC 的渲染层入口。
 *
 * setRoles 只收改了的那几个角色，主进程在最新的配置上合并 —— 切 Agent 只发 agent，
 * 别的角色不用（也不该）带上：手里那张表可能已经旧了，带上就把后台刚写的盖掉。
 * 发出去的是新建的普通对象，不会夹带 Vue Proxy（Electron 的结构化克隆会拒绝它）。
 */
export const aiProviderAPI = {
  getSettings(): Promise<SettingsView> {
    return window.api.aiProvider.getSettings()
  },

  /*
   * 下面三个不走 unwrap：失败要由界面就地说清楚原因（密钥错、拉不到列表要改问模型 ID、
   * 某个模型不会调工具），抛成一句通用错误就丢了这些信息。
   */

  /** 精简配置：按地址和密钥连一个中转站 */
  relayConnect(input: {
    baseUrl: string
    apiKey: string
    modelId?: string
  }): Promise<RelayConnectResponse> {
    return window.api.aiProvider.relayConnect({ ...input })
  },

  /** 体检一个已保存的模型。有新鲜结论直接回，没有才真去测 */
  checkup(
    providerId: string,
    modelId: string,
    force = false
  ): Promise<{ ok: true; data: ModelCheckup } | { ok: false; error: ProbeFailure }> {
    return window.api.aiProvider.checkup(providerId, modelId, force)
  },

  checkups(): Promise<ModelCheckupView[]> {
    return window.api.aiProvider.checkups()
  },

  /** 本机服务起没起来，按服务商 id 回；不在本机的不出现 */
  localStatus(): Promise<Record<string, boolean>> {
    return window.api.aiProvider.localStatus()
  },

  async setAgentRole(
    binding: ModelBinding,
    defaultError = '切换 Agent 模型失败'
  ): Promise<SettingsView> {
    // 写主模型那一格。「Agent」已并进「对话」，见主进程 `ai/store.ts` 的 mergeMainModel
    const result = await window.api.aiProvider.setRoles({
      chat: { providerId: binding.providerId, modelId: binding.modelId }
    })
    const view = unwrapAiProviderResult(result, defaultError)
    // 换了模型，按角色缓存的窗口/输出上限立刻作废，别让预算继续按上一个模型算
    invalidateModelLimitsCache()
    return view
  }
}
