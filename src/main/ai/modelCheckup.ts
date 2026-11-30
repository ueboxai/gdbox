/**
 * 设置页用的入职体检：和团队招人共用同一份结果缓存（`team-models/model-checkups.json`）。
 *
 * 用到才测：精简配置里连中转站时测要绑的那几个，用户换主模型时测选中的那一个。
 * 测过的结论按缓存的有效期复用，设置页和团队页看到的是同一份。
 *
 * 懒加载团队模块：它们顶上静态引了 electron 的 app。
 */

import { join } from 'path'

import type { ModelCheckup } from '../../shared/agentTeam'
import type { ProviderConfig } from './types'

export interface StoredModelCheckup extends ModelCheckup {
  providerId: string
  modelId: string
}

async function openCheckups(): Promise<
  import('../agent-v3/core/team/modelCheckups').ModelCheckups
> {
  const [{ loadModelCheckups }, { teamModelsDir }] = await Promise.all([
    import('../agent-v3/core/team/modelCheckups'),
    import('../agent-v3/core/team/teamSession')
  ])
  return loadModelCheckups(join(teamModelsDir(), 'model-checkups.json'))
}

export async function ensureModelCheckup(
  provider: ProviderConfig,
  modelId: string,
  force = false
): Promise<ModelCheckup> {
  const [checkups, { checkupChatModel }] = await Promise.all([openCheckups(), import('./probe')])
  return checkups.ensure({
    model: { providerId: provider.id, modelId },
    baseUrl: provider.baseUrl,
    force,
    run: () => checkupChatModel(provider, modelId)
  })
}

export async function listModelCheckups(): Promise<StoredModelCheckup[]> {
  const checkups = await openCheckups()
  return checkups.all().map((item) => ({
    providerId: item.providerId,
    modelId: item.modelId,
    at: item.at,
    reachable: item.reachable,
    tools: item.tools,
    ...(item.vision ? { vision: item.vision } : {}),
    ...(item.failure ? { failure: item.failure } : {})
  }))
}
