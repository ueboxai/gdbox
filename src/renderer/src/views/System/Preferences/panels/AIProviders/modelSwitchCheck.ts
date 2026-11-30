/**
 * 换主模型之前先体检选中的那个：能调工具才换。设置页的主模型下拉和对话输入框的模型切换共用。
 *
 * 只在精简配置下把关（调用方判断）：那里的用户没有逐个测过模型，换上一个用不了的，
 * 下一条消息才报错，而且看不出是模型的问题。结论有缓存（和团队页共用），测过的不再等。
 */
import i18n from '@renderer/i18n'
import { aiProviderAPI } from '@renderer/api/aiProvider'
import { describeProbeFailure } from './probeCopy'

/** 能换回 null；不能换回一句给用户看的原因 */
export async function modelSwitchBlocker(
  providerId: string,
  modelId: string,
  modelName: string
): Promise<string | null> {
  const { t } = i18n.global
  let result: Awaited<ReturnType<typeof aiProviderAPI.checkup>>
  try {
    const startedAt = Date.now()
    result = await aiProviderAPI.checkup(providerId, modelId)
    // 拿到的是之前没过的旧结论（测的时间早于这次点击）：用户再选它多半是修过了，重测一次
    const stale =
      result.ok &&
      result.data.at < startedAt &&
      !(result.data.reachable && result.data.tools === 'ok')
    if (stale) result = await aiProviderAPI.checkup(providerId, modelId, true)
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  if (!result.ok) return describeProbeFailure(result.error)
  const checkup = result.data
  if (!checkup.reachable) {
    // 「模型不存在」那句文案会指向高级界面的「导入模型」；「无法使用」已经说完了
    const reason =
      checkup.failure && checkup.failure.code !== 'modelNotFound'
        ? describeProbeFailure(checkup.failure)
        : ''
    return [t('aiProvider.simple.unusable', { model: modelName }), reason].filter(Boolean).join(' ')
  }
  if (checkup.tools !== 'ok') return t('aiProvider.simple.noTools', { model: modelName })
  return null
}
