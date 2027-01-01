/**
 * 套餐连接的本机状态：`creator-plan.json`，和 models.json 放在同一个目录。
 *
 * 不塞进 models.json：那个文件是用户可见、可手改的公共结构，套餐这点私有账
 * （接管前的原绑定、清单缓存）混进去只会让它更难读。Key 也不在这里，在密钥库。
 *
 *   originals     导入时被套餐接管的角色原来绑的是什么，断开时照着还原
 *   etag          上次清单的 ETag，下次拉带 If-None-Match
 *   manifest      上次拉到的清单。304 时用它；断网时卡片也还有东西可显示
 *   unauthorized  上次拉清单回了 401（Key 被吊销或删掉）
 *   storageOriginal  导入时对象存储被换成套餐存储之前的配置，断开时照着还原（见 storage.ts）；
 *                 没有这一项 = 对象存储不归套餐管
 *   offeredRoles  套餐给用户提供过的角色。之后新增的角色自动接上，提供过却空着的是用户不要的，
 *                 不再接（见 apply.ts 的 bindNewRoles）
 *
 * 读坏了按空状态处理 —— 丢的只是还原信息和缓存，不该让设置页打不开。
 */

import { promises as fs, readFileSync } from 'fs'
import { dirname, join } from 'path'
import { app } from 'electron'
import { MODEL_ROLES, type ModelRole } from '../../../shared/aiProvider'
import type { CreatorPlanManifest } from '../../../shared/creatorPlan'
import type { ObjectStorageConfig } from '../../../shared/objectStorage'
import type { OriginalBindings } from './apply'

const STATE_FILE = 'creator-plan.json'

export interface PlanState {
  originals: OriginalBindings
  etag: string | null
  manifest: CreatorPlanManifest | null
  unauthorized: boolean
  storageOriginal?: ObjectStorageConfig
  offeredRoles?: ModelRole[]
}

export const EMPTY_PLAN_STATE: PlanState = Object.freeze({
  originals: {},
  etag: null,
  manifest: null,
  unauthorized: false
}) as PlanState

function statePath(): string {
  return join(app.getPath('userData'), STATE_FILE)
}

function normalizeOriginals(raw: unknown): OriginalBindings {
  if (!raw || typeof raw !== 'object') return {}
  const out: OriginalBindings = {}
  for (const [role, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!MODEL_ROLES.includes(role as ModelRole)) continue
    const binding = value as { providerId?: unknown; modelId?: unknown } | null
    if (binding === null) {
      out[role as ModelRole] = null
    } else if (typeof binding?.providerId === 'string' && typeof binding.modelId === 'string') {
      out[role as ModelRole] = { providerId: binding.providerId, modelId: binding.modelId }
    }
  }
  return foldMainModel(out)
}

/**
 * 主模型合并之前（1.0.8 及以前）记的原绑定，「对话」「Agent」各记一条。现在只剩 chat 一格，
 * 读的时候并过去，规则和 `store.ts` 的 mergeMainModel 一样：Agent 那条有值就听它的
 * （1.0.8 断开后两格各自还原，合并读出来的也是它）；它是 null（原来没设置）才用对话那条。
 * 只在这一处并：apply.ts 拿到的原绑定都是读盘归一化过的，往后也不会再记 agent。
 */
function foldMainModel(originals: OriginalBindings): OriginalBindings {
  if (!Object.hasOwn(originals, 'agent')) return originals
  const { agent, ...rest } = originals
  return { ...rest, chat: agent ?? rest.chat ?? null }
}

export function normalizePlanState(raw: unknown): PlanState {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_PLAN_STATE, originals: {} }
  const source = raw as Record<string, unknown>
  const manifest = source.manifest as CreatorPlanManifest | null | undefined
  return {
    originals: normalizeOriginals(source.originals),
    etag: typeof source.etag === 'string' && source.etag ? source.etag : null,
    manifest:
      manifest && manifest.schema === 1 && manifest.plan && typeof manifest.roles === 'object'
        ? manifest
        : null,
    unauthorized: source.unauthorized === true,
    // 形状交给对象存储服务的 sanitize 去校，这里只保证是个对象
    ...(source.storageOriginal && typeof source.storageOriginal === 'object'
      ? { storageOriginal: source.storageOriginal as ObjectStorageConfig }
      : {}),
    ...(Array.isArray(source.offeredRoles)
      ? {
          offeredRoles: MODEL_ROLES.filter((role) =>
            (source.offeredRoles as unknown[]).includes(role)
          )
        }
      : {})
  }
}

export async function readPlanState(): Promise<PlanState> {
  try {
    return normalizePlanState(JSON.parse(await fs.readFile(statePath(), 'utf-8')))
  } catch {
    return { ...EMPTY_PLAN_STATE, originals: {} }
  }
}

/**
 * 同步版。**只给「造工具时要看一眼清单」用**（工具注册是同步的，见 store.ts 的 readSettingsSync）：
 * `generate_3d_model` 按清单 `model3d.options` 决定暴露哪些扩展开关。
 */
export function readPlanStateSync(): PlanState {
  try {
    return normalizePlanState(JSON.parse(readFileSync(statePath(), 'utf-8')))
  } catch {
    return { ...EMPTY_PLAN_STATE, originals: {} }
  }
}

export async function writePlanState(state: PlanState): Promise<void> {
  const path = statePath()
  await fs.mkdir(dirname(path), { recursive: true })
  // 先写临时文件再改名：写到一半断电不至于把原绑定记录弄成半截 JSON
  const temp = `${path}.tmp`
  await fs.writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf-8')
  await fs.rename(temp, path)
}

export async function updatePlanState(patch: Partial<PlanState>): Promise<PlanState> {
  const next = { ...(await readPlanState()), ...patch }
  await writePlanState(next)
  return next
}

/** 断开时整份删掉 */
export async function clearPlanState(): Promise<void> {
  await fs.rm(statePath(), { force: true })
}
