import { unwrapResult } from '@renderer/common/utils'
import type { SpeechTerm } from '@core/shared/speechTerms'
import type { SkySettings } from '@core/shared/sky'
import { normalizeAutoCompactTokens, type AutoCompactTokens } from '@core/shared/autoCompact'

export type AppIconTheme = 'light' | 'dark'

/** 「设置 → 工具」那一页要读回的两份名单，加上当前是不是工具搜索模式 */
export interface AgentToolPreferences {
  toolSearchEnabled: boolean
  /** 全量模式下关掉的工具名 */
  disabledTools: string[]
  /** 工具搜索模式下偏离内置常驻清单的那些 */
  residentTools: Record<string, boolean>
}

export type ModelConfigMode = 'simple' | 'advanced'

export const appSettingsAPI = {
  async getModelConfigMode(): Promise<ModelConfigMode> {
    return (await window.api.appSettings.get()).modelConfigMode === 'advanced'
      ? 'advanced'
      : 'simple'
  },
  async setModelConfigMode(mode: ModelConfigMode): Promise<void> {
    const result = await window.api.appSettings.set({ modelConfigMode: mode })
    unwrapResult({ ...result, data: undefined })
  },
  async getToolSearchEnabled(): Promise<boolean> {
    return (await window.api.appSettings.get()).agentToolSearchEnabled === true
  },
  async setToolSearchEnabled(enabled: boolean): Promise<void> {
    const result = await window.api.appSettings.set({ agentToolSearchEnabled: enabled })
    unwrapResult({ ...result, data: undefined })
  },
  /** 一次读全：这一页三样东西要同时到位才知道每个开关该画成什么样 */
  async getToolPreferences(): Promise<AgentToolPreferences> {
    const settings = await window.api.appSettings.get()
    return {
      toolSearchEnabled: settings.agentToolSearchEnabled === true,
      disabledTools: settings.agentDisabledTools ?? [],
      residentTools: settings.agentResidentTools ?? {}
    }
  },
  async setDisabledTools(names: string[]): Promise<void> {
    const result = await window.api.appSettings.set({ agentDisabledTools: names })
    unwrapResult({ ...result, data: undefined })
  },
  async setResidentTools(overrides: Record<string, boolean>): Promise<void> {
    const result = await window.api.appSettings.set({ agentResidentTools: overrides })
    unwrapResult({ ...result, data: undefined })
  },
  /** 审批卡片上点过「以后都允许」的工具名 */
  async getAlwaysAllowedTools(): Promise<string[]> {
    return (await window.api.appSettings.get()).agentAlwaysAllowedTools ?? []
  },
  /** 整份替换。设置页移除一项时用 */
  async setAlwaysAllowedTools(names: string[]): Promise<void> {
    const result = await window.api.appSettings.set({ agentAlwaysAllowedTools: names })
    unwrapResult({ ...result, data: undefined })
  },
  /** 语音输入的纠错词表，和「自动纠正Godot 术语」开没开 */
  async getSpeechCorrection(): Promise<{ terms: SpeechTerm[]; godotTerms: boolean }> {
    const settings = await window.api.appSettings.get()
    return {
      terms: settings.speechTerms ?? [],
      godotTerms: settings.speechGodotTerms !== false
    }
  },
  /** 整份替换。空的、没写正确写法的由主进程去掉 */
  async setSpeechTerms(terms: SpeechTerm[]): Promise<void> {
    const result = await window.api.appSettings.set({ speechTerms: terms })
    unwrapResult({ ...result, data: undefined })
  },
  async setSpeechGodotTerms(enabled: boolean): Promise<void> {
    const result = await window.api.appSettings.set({ speechGodotTerms: enabled })
    unwrapResult({ ...result, data: undefined })
  },
  /** 上下文到多少 token 自动压缩，0 是「自动」 */
  async getAutoCompactTokens(): Promise<AutoCompactTokens> {
    return normalizeAutoCompactTokens((await window.api.appSettings.get()).agentAutoCompactTokens)
  },
  async setAutoCompactTokens(tokens: AutoCompactTokens): Promise<void> {
    const result = await window.api.appSettings.set({ agentAutoCompactTokens: tokens })
    unwrapResult({ ...result, data: undefined })
  },
  async getSky(): Promise<SkySettings> {
    return (await window.api.appSettings.get()).sky
  },
  async setSky(change: Partial<SkySettings>): Promise<void> {
    const result = await window.api.appSettings.set({ sky: change })
    unwrapResult({ ...result, data: undefined })
  },
  async setThemeIcon(theme: AppIconTheme): Promise<boolean> {
    const result = await window.api.appSettings.setThemeIcon(theme)
    return unwrapResult(result, '切换任务栏图标失败')
  }
}
