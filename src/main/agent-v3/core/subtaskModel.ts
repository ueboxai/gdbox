import { readSettings } from '../../ai/store'
import type { TeamModel } from './team/teamStore'

/**
 * 用户在模型设置里给「子任务」绑的模型，没绑回 undefined（子任务跟主对话走）。
 *
 * 每派一次读一次（`readSettings` 有缓存），设置里改了下一个子任务就用上，不用重开对话。
 */
export async function readSubtaskModel(): Promise<TeamModel | undefined> {
  const binding = (await readSettings()).roles.subtask
  return binding ? { providerId: binding.providerId, modelId: binding.modelId } : undefined
}
