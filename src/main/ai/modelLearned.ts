/**
 * 「实测在用的」请求形状：对话里某个模型的思考档位请求被拒、换一种发法才通之后，记下通的那种。
 *
 * 和用户在模型设置里填的值分开存（那是「想要的」，这里不改它）：记的是机器换着试出来的结果，
 * 存在 `<userData>/model-learned.json`，下次同一个模型直接照着发，不再先撞一次 400。
 *
 * 一条结论只在测的时候那个地址上算数（用户换了网关就作废），并且会过期：
 * 网关、渠道会变，过期后回到用户想要的值重新试。
 */

import { promises as fs } from 'fs'
import { dirname, join } from 'path'

/** 结论管多久。和体检通过的结论同一个量级（见 team/modelCheckups.ts） */
export const LEARNED_TTL_MS = 30 * 24 * 60 * 60_000

/**
 * 记账规则的版本。规则改了，旧规则下记的结论不再算数。
 * 2：被拒一次就记账改成原样重发一次对照（见 agent-v3/core/thinkingFallback.ts）。
 * 1 下中转站偶尔一个无关的 400 就会被记成「这档被拒」，那些记录全部作废
 */
const RULE = 2

export interface LearnedShape {
  /** Claude 的思考请求格式：试出来通的那种 */
  thinkingFormat?: 'adaptive' | 'budget'
  /** 发了被拒的思考档位 */
  rejectedLevels?: string[]
}

export interface LearnedKey {
  providerId: string
  modelId: string
  baseUrl: string
}

interface StoredLearned extends LearnedKey, LearnedShape {
  at: number
  /** 按哪一版规则记的（见 RULE），没有就是 1 */
  rule?: number
}

export interface ModelLearned {
  get: (key: LearnedKey) => LearnedShape | undefined
  /** 记一笔（和已有的合并）。写盘在后台做，失败不影响这一轮对话 */
  note: (key: LearnedKey, shape: LearnedShape) => void
  /** 这几个来源的结论全部作废：换了密钥、重新连接之后从头试 */
  forgetProviders: (providerIds: readonly string[]) => Promise<void>
}

export async function loadModelLearned(
  file: string | null,
  now: () => number = Date.now
): Promise<ModelLearned> {
  let list: StoredLearned[] = []
  if (file) {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(file, 'utf8'))
      if (Array.isArray(parsed)) list = parsed as StoredLearned[]
    } catch {
      // 没有文件、文件坏了：当作什么都没记过
    }
  }
  const same = (item: StoredLearned, key: LearnedKey): boolean =>
    item.providerId === key.providerId && item.modelId === key.modelId
  /** 同一个地址、按现行规则记的，才算数 */
  const valid = (item: StoredLearned | undefined, key: LearnedKey): item is StoredLearned =>
    !!item && item.baseUrl === key.baseUrl && item.rule === RULE
  const save = async (): Promise<void> => {
    if (!file) return
    await fs.mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    await fs.writeFile(tmp, JSON.stringify(list), 'utf8')
    await fs.rename(tmp, file)
  }

  return {
    get: (key) => {
      const item = list.find((entry) => same(entry, key))
      if (!valid(item, key) || now() - item.at >= LEARNED_TTL_MS) {
        return undefined
      }
      return {
        ...(item.thinkingFormat ? { thinkingFormat: item.thinkingFormat } : {}),
        ...(item.rejectedLevels?.length ? { rejectedLevels: [...item.rejectedLevels] } : {})
      }
    },
    note: (key, shape) => {
      const previous = list.find((entry) => same(entry, key))
      const fresh = valid(previous, key) ? previous : undefined
      const rejected = [
        ...new Set([...(fresh?.rejectedLevels ?? []), ...(shape.rejectedLevels ?? [])])
      ]
      const next: StoredLearned = {
        ...key,
        at: now(),
        rule: RULE,
        ...((shape.thinkingFormat ?? fresh?.thinkingFormat)
          ? { thinkingFormat: shape.thinkingFormat ?? fresh?.thinkingFormat }
          : {}),
        ...(rejected.length ? { rejectedLevels: rejected } : {})
      }
      list = [...list.filter((entry) => !same(entry, key)), next]
      void save().catch(() => {})
    },
    forgetProviders: async (providerIds) => {
      const before = list.length
      list = list.filter((entry) => !providerIds.includes(entry.providerId))
      if (list.length !== before) await save().catch(() => {})
    }
  }
}

let shared: Promise<ModelLearned> | null = null

/** 进程里共用的那一份。拿不到 userData（单测环境）时只记在内存里 */
export function openModelLearned(): Promise<ModelLearned> {
  shared ??= import('electron')
    .then(({ app }) => join(app.getPath('userData'), 'model-learned.json'))
    .catch(() => null)
    .then((file) => loadModelLearned(file))
  return shared
}

/** 仅供测试 */
export function resetModelLearnedForTest(store?: ModelLearned): void {
  shared = store ? Promise.resolve(store) : null
}
