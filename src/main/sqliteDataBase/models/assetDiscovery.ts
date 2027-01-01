import type Database from 'better-sqlite3'
import type { AssetFacts, DiscoveryQuery } from '../../../shared/assetDiscovery'
import {
  buildAssetQueryParts,
  type AssetSearchCriteria,
  type AssetQueryEnv
} from './assetSearchCore'
import { buildFtsMatchQuery } from './ftsText'
import { columns, factsOf, factsSql } from './assetDiscoveryIndex'
import type { AssetData } from './assetData'

export interface DiscoveryInput extends DiscoveryQuery {
  picture?: Uint8Array
  textVector?: number[]
  reference?: boolean
  omit?: string
}
export type DiscoveryRow = AssetData & {
  facts: AssetFacts
  nearby: boolean
  relevance: number
  match: string
}
export interface DiscoveryPage {
  rows: DiscoveryRow[]
  total: number
  nearby: number
  warning?: string
}

interface Hit {
  id: number
  literal: number
  ft: number | null
  image: number | null
  semantic: number | null
  nearby: number
}

// Common asset naming conventions remain searchable offline even without a text or vision model.
const aliases = new Map<string, string[]>([
  ['路灯', ['streetlight', 'streetlamp', 'lamppost']],
  ['灯头', ['lamphead', 'lighthead']],
  ['灯杆', ['lightpole', 'lamppole']],
  ['窗户', ['window']],
  ['窗', ['window']],
  ['门', ['door']],
  ['墙', ['wall']],
  ['墙壁', ['wall']],
  ['地板', ['floor']],
  ['屋顶', ['roof']],
  ['台阶', ['steps', 'stairs']],
  ['楼梯', ['stairs', 'staircase']],
  ['柱子', ['pillar', 'column']],
  ['围栏', ['fence', 'railing']],
  ['树', ['tree']],
  ['石头', ['rock', 'stone']],
  ['灌木', ['bush', 'shrub']],
  ['花坛', ['flowerbed']],
  ['椅子', ['chair']],
  ['桌子', ['table', 'desk']],
  ['长椅', ['bench']],
  ['沙发', ['sofa', 'couch']],
  ['汽车', ['car', 'vehicle']],
  ['消防栓', ['hydrant']],
  ['垃圾桶', ['trashcan', 'trashbin', 'garbagebin']]
])
const compactName = "lower(replace(replace(replace(ad.assetName,'_',''),'-',''),' ',''))"

// All channels share the eligible set. Filtering AFTER a global nearest-neighbour LIMIT loses
// files in small directories. Only materialise full asset rows for the requested page.
export function rankDiscovery(
  db: Database.Database,
  criteria: AssetSearchCriteria,
  q: DiscoveryInput,
  env: AssetQueryEnv = {}
): DiscoveryPage {
  const scope = buildAssetQueryParts(
    db,
    {
      ...criteria,
      deletedOnly: false,
      keyword: undefined,
      ftsMatch: undefined,
      semanticIds: undefined
    },
    env
  )
  const where: string[] = []
  const params = [...scope.params]
  const near: string[] = []
  const nearParams: number[] = []
  for (const c of q.constraints) {
    if (!columns.includes(c.field) || !Number.isFinite(c.value))
      throw new Error('invalidConstraint')
    const col = 'f.' + c.field
    if (c.op === 'near') {
      near.push(col + ' != ?')
      nearParams.push(c.value)
      where.push(col + ' BETWEEN ? AND ?')
      params.push(c.value * 0.95, c.value * 1.05)
    } else if (c.op === 'range') {
      where.push(col + ' BETWEEN ? AND ?')
      params.push(c.value, c.end!)
    } else {
      if (!['<', '<=', '=', '>', '>='].includes(c.op)) throw new Error('invalidConstraint')
      where.push(col + c.op + ' ?')
      params.push(c.value)
    }
  }
  // Changing the source clears facts. Adding image embeddings leaves known dimensions valid.
  if (q.omit) {
    where.push('ad.assetKey<>?')
    params.push(q.omit)
  }
  for (const word of q.exclude) {
    where.push(
      "instr(lower(ad.assetName||' '||coalesce(ad.note,'')||' '||coalesce(ad.tags,'')),lower(?))=0"
    )
    params.push(word)
    for (const alias of aliases.get(word) ?? []) {
      where.push(`instr(${compactName},?)=0`)
      params.push(alias)
    }
  }
  const hasTable = (name: string): boolean =>
    !!db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(name)
  const match =
    q.text && hasTable('assetSearchIndex') && hasTable('assetSearchDirty')
      ? buildFtsMatchQuery(q.text)
      : ''
  const from = `FROM assetData ad ${scope.joinSql} LEFT JOIN assetFacts f ON f.assetId=ad.id
    ${scope.whereSql} ${where.map((v) => ' AND ' + v).join('')}`
  const limit = Math.max(1, Math.min(10000, Math.trunc(criteria.limit ?? 100)))
  const offset = Math.max(0, Math.trunc(criteria.offset ?? 0))
  let warning: string | undefined
  let vectors = Boolean(q.picture || q.textVector)
  if (vectors) {
    try {
      db.prepare('SELECT vec_version()').get()
    } catch {
      vectors = false
      warning = 'vectorUnavailable'
    }
  }
  if (q.reference && (!vectors || !q.picture)) throw new Error('vectorUnavailable')
  const image = vectors && q.picture
  const semantic = vectors && q.textVector && hasTable('asset_vectors')
  // Annoyingly better-sqlite3 binds JS numbers as REAL. Vector table rowids are INTEGER.
  const selectParams: Array<string | number | Buffer> = []
  let literal = '0'
  if (q.text) {
    const terms = aliases.get(q.text) ?? []
    const alternatives = terms.map(() => ` OR instr(${compactName},?)>0`).join('')
    literal = `CASE WHEN instr(lower(ad.assetName),lower(?))>0 ${alternatives} THEN 2
        WHEN instr(lower(coalesce(ad.note,'')||' '||coalesce(ad.folderName,'')||' '||coalesce(ad.tags,'')||' '||coalesce(ad.classNameCn,'')),lower(?))>0 THEN 1 ELSE 0 END`
    selectParams.push(q.text, ...terms, q.text)
  }
  if (image) selectParams.push(Buffer.from(image))
  if (semantic) selectParams.push(JSON.stringify(q.textVector))
  const sql = `${scope.withClause} ${scope.withClause ? ',' : 'WITH'}
    eligible AS MATERIALIZED (
      SELECT ad.id,${near.length ? '(' + near.join(' OR ') + ')' : '0'} nearby, ${literal} literal,
        ${image ? '(SELECT 1-vec_distance_cosine(p.vector,?) FROM assetPictures p WHERE p.hash=f.hash AND f.priority=0)' : 'NULL'} image,
        ${semantic ? '(SELECT 1-vec_distance_cosine(v.embedding,?) FROM asset_vectors v WHERE v.rowid=ad.id AND NOT EXISTS (SELECT 1 FROM assetVectorDirty d WHERE d.assetId=ad.id))' : 'NULL'} semantic
        ${from}
    )
    SELECT e.*,${match ? 'words.ft' : 'NULL'} ft FROM eligible e
    ${match ? 'LEFT JOIN (SELECT rowid AS id,rank AS ft FROM assetSearchIndex WHERE assetSearchIndex MATCH ?) words ON words.id=e.id AND NOT EXISTS (SELECT 1 FROM assetSearchDirty d WHERE d.assetId=e.id)' : ''}`
  const withCount = (scope.withClause.match(/\?/g) ?? []).length
  const bindings = [
    ...params.slice(0, withCount),
    ...nearParams,
    ...selectParams,
    ...params.slice(withCount),
    ...(match ? [match] : [])
  ]
  let hits: Hit[]
  try {
    hits = db.prepare(sql).all(...bindings) as Hit[]
  } catch (error) {
    if (!semantic) throw error
    return {
      ...rankDiscovery(db, criteria, { ...q, textVector: undefined }, env),
      warning: 'textUnavailable'
    }
  }
  const highest = (field: 'image' | 'semantic'): number =>
    hits.reduce((peak, h) => Math.max(peak, h[field] ?? -1), -1)
  // Text and reference pictures have different cosine distributions. A close reference
  // (especially an identical preview) should not bring back the entire library.
  const imageFloor = q.reference
    ? q.omit
      ? Math.max(0.82, highest('image') - 0.025)
      : Math.max(0.65, highest('image') - 0.075)
    : Math.max(0.11, highest('image') - 0.025)
  const textFloor = Math.max(0.4, highest('semantic') - 0.08)
  const accepted = hits.filter((h) => {
    if (q.reference) return h.image !== null && h.image >= imageFloor
    return (
      !q.text ||
      h.literal > 0 ||
      h.ft !== null ||
      (h.image ?? -1) >= imageFloor ||
      (h.semantic ?? -1) >= textFloor
    )
  })
  const scores = new Map<number, number>()
  // Reciprocal ranks fuse incompatible metrics. A literal filename gets its own vote.
  for (const field of ['ft', 'image', 'semantic'] as const) {
    const sorted = accepted
      .filter(
        (h) =>
          h[field] !== null &&
          (field === 'ft' || h[field]! >= (field === 'image' ? imageFloor : textFloor))
      )
      .sort((a, b) => (field === 'ft' ? 1 : -1) * (a[field]! - b[field]!) || a.id - b.id)
    let position = 0
    sorted.forEach((h, i) => {
      if (i && h[field] !== sorted[i - 1][field]) position = i
      scores.set(h.id, (scores.get(h.id) ?? 0) + (field === 'image' ? 1.25 : 1) / (12 + position))
    })
  }
  const score = (h: Hit): number => (scores.get(h.id) ?? 0) + h.literal * 0.06
  accepted.sort((a, b) => a.nearby - b.nearby || score(b) - score(a) || a.id - b.id)
  const page = accepted.slice(offset, offset + limit)
  const fetch = db.prepare(`SELECT ad.*,${factsSql},
    (SELECT group_concat(at.tagId) FROM asset_tags at WHERE at.assetKey=ad.assetKey) tagIdList
    FROM assetData ad LEFT JOIN assetFacts f ON f.assetId=ad.id WHERE ad.id=? AND ad.isDelete=0`)
  const rows: DiscoveryRow[] = []
  for (const h of page) {
    const row = fetch.get(h.id) as AssetData | undefined
    if (!row) continue
    const facts = factsOf(row)
    for (const key of columns) delete row[key]
    rows.push({
      ...row,
      facts,
      nearby: Boolean(h.nearby),
      relevance: score(h),
      match: q.reference
        ? 'image'
        : h.literal || h.ft !== null
          ? 'literal'
          : (h.image ?? -1) >= imageFloor
            ? 'image'
            : q.text
              ? 'semantic'
              : 'filter'
    })
  }
  const nearby = accepted.reduce((sum, h) => sum + h.nearby, 0)
  return { rows, total: accepted.length - nearby, nearby, warning }
}
