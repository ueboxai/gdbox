import {
  ROLE_KIND,
  modelAllowsRole,
  modelLabelWithBadge,
  type ModelBinding,
  type ProviderView,
  type SettingsView
} from '@core/shared/aiProvider'
import {
  CODEX_HARNESS_NAME,
  CODEX_HARNESS_PROVIDER_ID,
  isCodexHarness,
  type CodexHarnessModel
} from '@core/shared/codexHarness'
import { isPlanProvider } from '@core/shared/creatorPlan'
import {
  hostOf,
  isRelayProvider
} from '@/views/System/Preferences/panels/AIProviders/simpleModelConfig'

export interface AgentModelOption {
  key: string
  providerId: string
  providerName: string
  modelId: string
  modelName: string
  fullLabel: string
  /** 名字旁的小标签、悬停说明：套餐清单给的，原样显示 */
  badge?: string
  description?: string
}

export interface AgentModelGroup {
  providerId: string
  providerName: string
  options: AgentModelOption[]
}

export interface AgentModelCatalog {
  groups: AgentModelGroup[]
  options: AgentModelOption[]
  /**
   * 这一轮实际会用的绑定：对话绑定的模型优先，没有才看全局。
   * Agent 没有单独绑定时，内核会沿用 chat 角色；这里必须显示同一个实际结果。
   */
  binding: ModelBinding | null
  selected: AgentModelOption | null
}

/** 本机 Codex 那一组从哪来、这条对话还换不换得了 */
export interface CodexModelSource {
  models: CodexHarnessModel[]
  /**
   * 对话里已经有消息。历史存在跑它的那一边（盒子或 Codex），换到另一边就全丢了，
   * 所以这时只列同一边的模型。
   */
  started: boolean
}

function codexGroup(
  models: CodexHarnessModel[],
  binding: ModelBinding | null | undefined
): AgentModelGroup | null {
  // 清单要等 Codex 起来才有。绑着的那个先按 id 显示，不能因为清单没到就当成没选模型
  const listed =
    binding && isCodexHarness(binding) && !models.some((model) => model.id === binding.modelId)
      ? [{ id: binding.modelId, name: binding.modelId }, ...models]
      : models
  if (listed.length === 0) return null
  return {
    providerId: CODEX_HARNESS_PROVIDER_ID,
    providerName: CODEX_HARNESS_NAME,
    options: listed.map((model: Pick<CodexHarnessModel, 'id' | 'name' | 'description'>) => ({
      key: agentModelOptionKey(CODEX_HARNESS_PROVIDER_ID, model.id),
      providerId: CODEX_HARNESS_PROVIDER_ID,
      providerName: CODEX_HARNESS_NAME,
      modelId: model.id,
      modelName: model.name,
      fullLabel: modelFullLabel(CODEX_HARNESS_NAME, model.name),
      ...(model.description ? { description: model.description } : {})
    }))
  }
}

/** 按名字、id、来源搜。空格隔开的词都要命中，先后不论 */
export function filterModelGroups(groups: AgentModelGroup[], query: string): AgentModelGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return groups
  return groups
    .map((group) => ({
      ...group,
      options: group.options.filter((option) => {
        const text = `${option.modelName} ${option.modelId} ${option.providerName}`.toLowerCase()
        return words.every((word) => text.includes(word))
      })
    }))
    .filter((group) => group.options.length > 0)
}

/** Provider / model id 都可能含分隔符，JSON 数组键不会出现拆错位置的问题。 */
export function agentModelOptionKey(providerId: string, modelId: string): string {
  return JSON.stringify([providerId, modelId])
}

function modelName(model: ProviderView['models'][number]): string {
  return model.displayName?.trim() || model.id
}

function modelFullLabel(providerName: string, name: string): string {
  if (!providerName) return name
  if (name.toLowerCase().startsWith(providerName.toLowerCase())) return name
  return `${name} · ${providerName}`
}

/**
 * 输入栏只列能承担 Agent 角色的模型，并保持设置页里的 Provider / 模型顺序。
 * Agent 和普通对话都来自 chat Provider；能力判定沿用共享的 ROLE_KIND，避免另写一套。
 */
export function buildAgentModelCatalog(
  settings: SettingsView,
  sessionBinding?: ModelBinding | null,
  codex: CodexModelSource = { models: [], started: false }
): AgentModelCatalog {
  const boxGroups = settings.providers
    .filter((provider) => provider.kind === ROLE_KIND.agent && provider.models.length > 0)
    .map((provider): AgentModelGroup & { mergeKey: string } => {
      const relay = isRelayProvider(provider)
      const providerName = relay
        ? hostOf(provider.baseUrl)
        : provider.displayName.trim() || provider.id
      return {
        // 套餐的对话模型按协议分在两个来源里（Claude 单独一个），中转站按接口拆成几个来源：
        // 对用户都是一个服务商，合成一组
        mergeKey: isPlanProvider(provider.id)
          ? 'plan'
          : relay
            ? `relay:${providerName}`
            : provider.id,
        providerId: provider.id,
        providerName,
        // 选中的写进主模型那一格（chat，Agent 已并进去），对话钉住的按 agent 校验：两个都得允许
        options: provider.models
          .filter((model) => modelAllowsRole(model, 'chat') && modelAllowsRole(model, 'agent'))
          .map((model): AgentModelOption => {
            const name = modelName(model)
            return {
              key: agentModelOptionKey(provider.id, model.id),
              providerId: provider.id,
              providerName,
              modelId: model.id,
              modelName: name,
              fullLabel: modelFullLabel(providerName, modelLabelWithBadge(name, model.badge)),
              ...(model.badge ? { badge: model.badge } : {}),
              ...(model.description ? { description: model.description } : {})
            }
          })
      }
    })
    .filter((group) => group.options.length > 0)
    .reduce<Array<AgentModelGroup & { mergeKey: string }>>((merged, group) => {
      const same = merged.find((item) => item.mergeKey === group.mergeKey)
      if (same) same.options = [...same.options, ...group.options]
      else merged.push(group)
      return merged
    }, [])
    .map(
      (group): AgentModelGroup => ({
        providerId: group.providerId,
        providerName: group.providerName,
        options: group.options
      })
    )

  const onCodex = isCodexHarness(sessionBinding)
  const local = codex.started && !onCodex ? null : codexGroup(codex.models, sessionBinding)
  const groups = [...(codex.started && onCodex ? [] : boxGroups), ...(local ? [local] : [])]
  const options = groups.flatMap((group) => group.options)
  const globalBinding = settings.roles.agent ?? settings.roles.chat ?? null
  const find = (binding: ModelBinding | null): AgentModelOption | null =>
    binding
      ? (options.find(
          (option) => option.providerId === binding.providerId && option.modelId === binding.modelId
        ) ?? null)
      : null

  // 对话绑的模型被删了：主进程这一轮会退回全局默认，界面也显示那一个
  const sessionSelected = find(sessionBinding ?? null)
  if (sessionBinding && sessionSelected) {
    return { groups, options, binding: sessionBinding, selected: sessionSelected }
  }
  return { groups, options, binding: globalBinding, selected: find(globalBinding) }
}
