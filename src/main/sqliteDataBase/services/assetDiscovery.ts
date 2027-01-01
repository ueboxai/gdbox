import type Database from 'better-sqlite3'
import {
  parseAssetQuery,
  type SearchReference,
  type DiscoveryStatus
} from '../../../shared/assetDiscovery'
import { cachedPicture } from '../models/assetDiscoveryIndex'
import type { DiscoveryInput, DiscoveryPage } from '../models/assetDiscovery'
import type { AssetSearchCriteria } from '../models/assetSearchCore'
import { isAssetVectorEnabled, getAssetVectorStatus } from '../models/assetVectorIndex'
import {
  assertLatestQuery,
  claimQueryGroup,
  discoverOffMainThread,
  QueryCancelledError
} from './assetQueryRunner'
import { warmDiscovery } from './assetDiscoveryJobs'
import { queryVisual } from './visualEncoder'
import { embedSearchQuery, startAssetSemanticIndexing } from './assetSemanticService'

/** 文字搜索最多等图像模型这么久。冷启动要从磁盘读几 GB 权重，等不到就先出名称和尺寸的结果 */
const TEXT_VECTOR_WAIT_MS = 1500

/** 翻页沿用第一页有没有按外观匹配。模型中途加载好的话，后几页的顺序会对不上 */
const firstPages = new Map<
  string,
  { db: Database.Database; text: string; picture?: Uint8Array; warning?: string }
>()

/** 参考资产的图像向量。这个库里没有这个资产时返回 undefined */
export async function referenceVector(
  db: Database.Database,
  assetKey: string
): Promise<Uint8Array | undefined> {
  if (!db.prepare('SELECT 1 FROM assetData WHERE assetKey=? AND isDelete=0').get(assetKey)) return
  const status = await warmDiscovery(db)
  if (!status.visual) throw new Error('enableVisual')
  const picture = cachedPicture(db, assetKey)
  if (!picture) throw new Error(status.pending ? 'indexing' : 'missingPreview')
  return picture
}

async function textPicture(text: string): Promise<{ picture?: Uint8Array; warning?: string }> {
  let timer: NodeJS.Timeout | undefined
  try {
    const picture = await Promise.race([
      queryVisual({ text }),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), TEXT_VECTOR_WAIT_MS)
      })
    ])
    return picture ? { picture } : { warning: 'modelLoading' }
  } catch {
    return { warning: 'modelFailed' }
  } finally {
    clearTimeout(timer)
  }
}

/** `vector` 是调用方已经取好的参考资产向量，跨库搜索时由拥有它的那个库提供 */
export async function discoverAssets(
  db: Database.Database,
  publicDb: Database.Database | null,
  criteria: AssetSearchCriteria,
  reference?: SearchReference & { vector?: Uint8Array },
  group?: string
): Promise<DiscoveryPage & { status: DiscoveryStatus }> {
  if ((criteria.keyword?.length ?? 0) > 1000) throw new Error('queryTooLong')
  const input: DiscoveryInput = parseAssetQuery(criteria.keyword ?? '')
  if (!input.text && !input.constraints.length && !reference && !input.exclude.length)
    throw new Error('emptyQuery')
  const ticket = group ? claimQueryGroup(group) : undefined
  const status = await warmDiscovery(db)
  let warning = status.error
  if (reference) {
    if (!status.visual) throw new Error('enableVisual')
    if (reference.assetKey) {
      input.picture = reference.vector ?? cachedPicture(db, reference.assetKey)
      input.omit = reference.assetKey
      if (!input.picture) throw new Error(status.pending ? 'indexing' : 'missingPreview')
    } else {
      const data = reference.image
      if (!data || data.length > 16 * 1024 * 1024 || !/^[a-z0-9+/]+=*$/i.test(data))
        throw new Error('invalidImage')
      const { shrinkPicture } = await import('./assetMeasurements')
      input.picture = await queryVisual({ images: [await shrinkPicture(data)] })
    }
    input.reference = true
  } else if (input.text && status.visual && status.images) {
    const first = group && criteria.offset ? firstPages.get(group) : undefined
    const found =
      first && first.db === db && first.text === input.text ? first : await textPicture(input.text)
    input.picture = found.picture
    warning = found.warning ?? warning
    assertLatestQuery(group, ticket)
    if (group) firstPages.set(group, { db, text: input.text, ...found })
  }
  if (!db.open) throw new QueryCancelledError('vault closed')
  assertLatestQuery(group, ticket)
  if (input.text && isAssetVectorEnabled(db)) {
    try {
      const info = getAssetVectorStatus(db)
      if (info.pending) startAssetSemanticIndexing(db, publicDb ?? undefined)
      const embedding = await embedSearchQuery(input.text)
      if (embedding?.length === info.dimension) input.textVector = embedding
      else warning = 'textUnavailable'
    } catch {
      warning = 'textUnavailable'
    }
  }
  if (!db.open) throw new QueryCancelledError('vault closed')
  const page = await discoverOffMainThread(db, criteria, publicDb, input, group, ticket)
  return { ...page, status, warning: page.warning ?? warning }
}
