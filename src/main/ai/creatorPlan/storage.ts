/**
 * 套餐连接和对象存储的关系：导入时勾了「对象存储」就换成套餐的存储（`uebox` 预设），断开时还原。
 *
 * 和角色绑定同一个思路：
 * - 清单 `storage.enabled` 为假，导入预览里就没有这一项。
 * - 默认勾不勾：没开对象存储、或者本来就是套餐的，勾；自己配好了桶的，不勾。
 * - 换之前把原来的整份配置记进套餐的状态文件（`planState.storageOriginal`）。重新导入时还是套餐存储的，
 *   不覆盖那份记录；用户中间换回过自己的桶的，按现在的重记。
 *   只换预设、打开开关；桶名、地址这些原样留在配置里，Secret 在安全存储里也不动。
 * - 重新导入时取消勾选、断开、或者套餐明确不再带存储（清单刷新时自动，见 releaseDroppedStorage）：
 *   还是套餐存储的，照着原来那份还原。用户自己在设置页换过的（预设已经不是 `uebox`），不动，只把记录丢掉。
 *
 * 都只动本机文件，不发请求。
 */

import {
  planHasQuota,
  type CreatorPlanManifest,
  type CreatorPlanStoragePreview
} from '../../../shared/creatorPlan'
import { PLAN_OBJECT_STORAGE_PRESET, type ObjectStorageConfig } from '../../../shared/objectStorage'
import {
  getObjectStorageView,
  readObjectStorageConfig,
  saveObjectStorageConfig
} from '../../services/objectStorage/objectStorageService'
import { isLivePlan, planRoleSpecs } from './apply'
import { readPlanState, writePlanState } from './planState'

/** 自己的桶配好了没：开着、必填的都有、Secret 存过 */
async function ownStorageInUse(): Promise<{ preset: string; bucket: string } | null> {
  const view = await getObjectStorageView()
  if (!view.enabled || view.preset === PLAN_OBJECT_STORAGE_PRESET) return null
  const complete = view.endpoint && view.region && view.bucket && view.accessKeyId && view.hasSecret
  return complete ? { preset: view.preset, bucket: view.bucket } : null
}

/** 导入预览里「对象存储」那一行。套餐不带存储回 null */
export async function planStoragePreview(
  manifest: CreatorPlanManifest
): Promise<CreatorPlanStoragePreview | null> {
  const spec = manifest.storage
  if (spec?.enabled !== true) return null
  const config = await readObjectStorageConfig()
  const own = await ownStorageInUse()
  const current: CreatorPlanStoragePreview['current'] =
    config.enabled && config.preset === PLAN_OBJECT_STORAGE_PRESET
      ? { kind: 'plan' }
      : own
        ? { kind: 'own', ...own }
        : { kind: 'none' }
  return {
    quotaBytes: spec.quota_bytes,
    maxObjectBytes: spec.max_object_bytes,
    retentionDays: spec.retention_days,
    current,
    defaultSelected:
      current.kind === 'plan' || (current.kind === 'none' && planHasQuota(manifest.plan.status))
  }
}

/**
 * 还原成接管前的配置。已经不是套餐存储的（用户自己换过）不动，只丢记录。
 * 没有记录却还是套餐存储的（状态文件丢了），关掉开关、预设回默认。
 */
export async function restorePlanStorage(): Promise<void> {
  const state = await readPlanState()
  const config = await readObjectStorageConfig()
  if (config.preset === PLAN_OBJECT_STORAGE_PRESET) {
    const original: ObjectStorageConfig = state.storageOriginal ?? {
      ...config,
      enabled: false,
      preset: 'aliyun'
    }
    // 原来那份也可能是 uebox（记录被手改过）：那就同样关掉，免得断开后还指着套餐
    await saveObjectStorageConfig(
      original.preset === PLAN_OBJECT_STORAGE_PRESET
        ? { ...original, enabled: false, preset: 'aliyun' }
        : original
    )
  }
  if (state.storageOriginal) {
    // 写之前重读一次，只摘掉这一项：拿开头那份整份写回的话，这中间别处写的（断开清掉了状态、
    // 导入记下了原绑定）会被盖回旧的
    const latest = await readPlanState()
    if (latest.storageOriginal) {
      const next = { ...latest }
      delete next.storageOriginal
      await writePlanState(next)
    }
  }
}

/**
 * 清单明确说套餐不带存储了（`storage: null` 或 `enabled: false`）。
 * 字段缺失不算 —— 按服务端没说处理，和 releaseDroppedRoles 同一个口径。
 */
function storageDropped(manifest: CreatorPlanManifest): boolean {
  return manifest.storage === null || manifest.storage?.enabled === false
}

/**
 * 清单刷新时：订阅还在、套餐明确不再带存储（降级了），还是套餐存储的就照原来那份还原。
 * 不等用户重新导入 —— 配置停在 uebox 的话设置页不给表单，只能整个断开才换得回自己的桶。
 * 只动本机文件，不发请求。
 */
export async function releaseDroppedStorage(manifest: CreatorPlanManifest): Promise<void> {
  if (!isLivePlan(manifest) || !storageDropped(manifest)) return
  // 和 releaseDroppedRoles 同一道防护：清单里一个角色都没有，多半是服务端这一份不完整，不据此动配置
  if (Object.keys(planRoleSpecs(manifest)).length === 0) return
  if ((await readObjectStorageConfig()).preset !== PLAN_OBJECT_STORAGE_PRESET) return
  await restorePlanStorage()
}

/**
 * 导入时落实「对象存储」这一项。
 *
 * @param wanted 预览里勾没勾；undefined = 这次导入没带这一项（套餐不带存储时预览里就没有它）。
 *   套餐明确不带存储了，不管 wanted 是什么都还原；字段缺失（服务端没说）时 undefined 就不动
 */
export async function applyPlanStorage(
  manifest: CreatorPlanManifest,
  wanted: boolean | undefined
): Promise<void> {
  if (wanted === false || storageDropped(manifest)) {
    await restorePlanStorage()
    return
  }
  if (wanted === undefined || manifest.storage?.enabled !== true) return
  const config = await readObjectStorageConfig()
  const state = await readPlanState()
  // 先记原配置再切：反过来的话，切完了记录没写成，断开时就还原不回去了。
  // 现在不是套餐存储的，按现在的记（用户后来换了自己的新桶，断开时该回到新桶，不是最早那份）
  if (config.preset !== PLAN_OBJECT_STORAGE_PRESET) {
    await writePlanState({ ...state, storageOriginal: config })
  }
  await saveObjectStorageConfig({ ...config, enabled: true, preset: PLAN_OBJECT_STORAGE_PRESET })
}
