/** Search dimensions use the local axes of an unscaled asset. `zCm` is always the height, whichever axis the format uses for up. */
export interface AssetFacts {
  xCm?: number
  yCm?: number
  zCm?: number
  triangles?: number
  materials?: number
  lods?: number
  collisions?: number
  vertices?: number
  nanite?: number
  pixels?: number
}
export interface DiscoveryStatus {
  pending: number
  measured: number
  images: number
  missing: number
  running: boolean
  paused: boolean
  visual: boolean
  installed: boolean
  error?: string
}
export type IndexAction = 'status' | 'enable' | 'disable' | 'pause' | 'resume' | 'rebuild'
export interface SearchReference {
  assetKey?: string
  image?: string
}
export interface DiscoveryResults {
  rows: Record<string, unknown>[]
  total: number
  nearby: number
  status: DiscoveryStatus
  warning?: string
}
export interface DiscoveryQuery {
  text: string
  constraints: AssetConstraint[]
  exclude: string[]
}
export interface AssetConstraint {
  field: keyof AssetFacts
  op: '<' | '<=' | '=' | '>=' | '>' | 'range' | 'near'
  value: number
  end?: number
  raw: string
}
const fields: Record<string, keyof AssetFacts> = {
  高度: 'zCm',
  高: 'zCm',
  height: 'zCm',
  tall: 'zCm',
  high: 'zCm',
  宽度: 'xCm',
  宽: 'xCm',
  width: 'xCm',
  wide: 'xCm',
  长度: 'yCm',
  长: 'yCm',
  深度: 'yCm',
  length: 'yCm',
  long: 'yCm',
  depth: 'yCm',
  三角形数量: 'triangles',
  三角形数: 'triangles',
  三角面数: 'triangles',
  三角形: 'triangles',
  三角面: 'triangles',
  面数: 'triangles',
  面: 'triangles',
  triangles: 'triangles',
  tris: 'triangles',
  材质槽数量: 'materials',
  材质槽数: 'materials',
  材质槽: 'materials',
  materials: 'materials',
  顶点数量: 'vertices',
  顶点数: 'vertices',
  顶点: 'vertices',
  vertices: 'vertices',
  碰撞体数量: 'collisions',
  碰撞体: 'collisions',
  collisions: 'collisions',
  lod数量: 'lods',
  lod数: 'lods',
  lods: 'lods',
  lod: 'lods'
}

const comparisons = {
  '<=': [
    '不超过',
    '不高于',
    '不大于',
    '小于等于',
    '最多',
    '至多',
    '以内',
    '以下',
    'at most',
    '<=',
    '≤'
  ],
  '>=': ['不低于', '不少于', '大于等于', '至少', '以上', 'at least', '>=', '≥'],
  '<': ['低于', '小于', '少于', '不到', 'under', 'below', 'less than', '<'],
  '>': ['高于', '大于', '超过', '多于', 'over', 'above', 'more than', '>'],
  '=': ['等于', '恰好', '正好', 'exactly', '='],
  near: ['大约', '约', '左右', '上下', 'about', 'around']
} as const
const operators = Object.entries(comparisons)
const compareWords = operators
  .flatMap(([, words]) => [...words])
  .sort((a, b) => b.length - a.length)
  .join('|')
const units = '毫米|厘米|公分|米|mm|cm|meters?|metres?|m'
const decimal = String.raw`(?:\d+(?:\.\d+)?|[零一二两三四五六七八九十百千]+)`
const distance = '(?:高度|宽度|长度|深度|高|宽|长|height|width|length|depth|tall|wide|long|high)'
const counts = Object.keys(fields)
  .filter((k) => !fields[k].endsWith('Cm'))
  .join('|')
const range = String.raw`\s*(?:到|至|~|～|–|—|-|to)\s*`
const lengthPattern = new RegExp(
  String.raw`(${distance})?\s*(?:为|在|是|of)?\s*(${compareWords})?\s*(?:(${decimal})\s*(${units})?${range})?(${decimal})\s*(${units})(?![a-z])\s*(${compareWords})?\s*(${distance})?(?:之间)?`,
  'gi'
)
const numberPattern = new RegExp(
  String.raw`(${counts})?\s*(?:为|在|是)?\s*(${compareWords})?\s*(?:(${decimal})\s*(万|k)?${range})?(${decimal})\s*(万|k)?\s*(?:个|级)?\s*(${counts})?\s*(以内|以上|以下|左右)?`,
  'gi'
)

function amount(raw: string, unit = ''): number {
  let n = Number(raw)
  if (Number.isNaN(n)) {
    let item = 0
    n = 0
    for (const c of raw.replaceAll('两', '二')) {
      const place = ({ 十: 10, 百: 100, 千: 1000 } as Record<string, number>)[c]
      if (place) {
        n += (item || 1) * place
        item = 0
      } else item = '零一二三四五六七八九'.indexOf(c)
    }
    n += item
  }
  const factor = /^(mm|毫米)$/i.test(unit)
    ? 0.1
    : /^(m(eters?|etres?)?|米)$/i.test(unit)
      ? 100
      : unit === '万'
        ? 10000
        : unit.toLowerCase() === 'k'
          ? 1000
          : 1
  return Math.round(n * factor * 1e6) / 1e6
}

/** 条件里写明了「高」「面数」这类字段。资产名自带的数字（LOD1、10m、4k）不算。 */
export function namesField({ field, raw }: AssetConstraint): boolean {
  if (field === 'nanite') return false
  if (field === 'pixels') return raw.includes('分辨率')
  if (field === 'lods') return /lod数|lods/i.test(raw)
  return field.endsWith('Cm') ? new RegExp(distance, 'i').test(raw) : true
}

/** Keep the original spans for editable filter chips. No LLM or network is needed. */
export function parseAssetQuery(query: string): DiscoveryQuery {
  const constraints: AssetConstraint[] = []
  const exclude: string[] = []
  const capture = (
    raw: string,
    field: string,
    word: string,
    a: string,
    u: string,
    b: string,
    v: string
  ): string => {
    const value = amount(a || b, a ? u || v : v)
    const op = operators.find(([, words]) => words.some((w) => w === word?.toLowerCase()))?.[0] as
      | AssetConstraint['op']
      | undefined
    const end = amount(b, v || u)
    if (!Number.isFinite(value) || !Number.isFinite(end)) return raw
    // 「一面墙」「地面2」里的「面」不是面数；「5000面」「低于一万面」才是
    if (field === '面' && !op && end < 100) return raw
    const key = fields[field.toLowerCase()]
    constraints.push({
      field: key,
      raw: raw.trim(),
      value,
      op: a || op === 'near' ? 'range' : (op ?? (key.endsWith('Cm') ? 'near' : '=')),
      ...(a ? { end } : op === 'near' ? { value: value * 0.95, end: value * 1.05 } : {})
    })
    return ' '
  }
  let text = query
    .slice(0, 1000)
    .normalize('NFKC')
    .replace(lengthPattern, (raw, field, pre, a, u, b, v, post, tail) =>
      capture(raw, field || tail || '高', pre || post, a, u, b, v)
    )
    .replace(numberPattern, (raw, field, pre, a, u, b, v, tail, post) =>
      field || tail ? capture(raw, field || tail, pre || post, a, u, b, v) : raw
    )
  text = text
    .replace(
      /(?:开启了?|启用了?|支持|未开启|未启用|关闭了?|禁用|无|non-)?\s*nanite(?:已开启|已关闭)?/gi,
      (raw) => {
        constraints.push({
          field: 'nanite',
          raw: raw.trim(),
          op: '=',
          value: /未|关闭|禁用|无|non-/i.test(raw) ? 0 : 1
        })
        return ' '
      }
    )
    .replace(/(?:分辨率\s*)?(\d{1,2})\s*k(?=贴图|纹理|的|[\s,，]|$)/gi, (raw, k) => {
      constraints.push({ field: 'pixels', raw: raw.trim(), op: '=', value: Number(k) * 1024 })
      return ' '
    })
    .replace(/(?:不要|排除|去掉|without\s+)(?:单独的?|独立的?)?([^,，。;；]+)/gi, (_, s) => {
      exclude.push(s.trim())
      return ' '
    })
  text = text
    .replace(/^(?:请|帮我|给我|我要|我想|找出|寻找|查找|搜索|找|搜|一个|一盏|一些|一下|\s)+/, '')
    .replace(/(?:^|[\s,，])的|的(?=\s|$)|[,，。;；]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return { text, constraints, exclude }
}
