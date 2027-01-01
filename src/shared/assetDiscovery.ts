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
/** 「不、不能、不要」这类否定词，紧跟着比较词时把比较反过来：「不小于」就是「大于等于」 */
const negation = String.raw`不(?:能|要|得|可以?|应该?|会|是|许|准)?|没有?|未|(?<![特级类区分])别|勿|非|排除|去掉|(?<![a-z])(?:not?|without)(?![a-z])`
const negated: Partial<Record<AssetConstraint['op'], AssetConstraint['op']>> = {
  '<': '>=',
  '<=': '>',
  '>': '<=',
  '>=': '<'
}
const units = '毫米|厘米|公分|米|mm|cm|meters?|metres?|m'
const decimal = String.raw`(?:\d+(?:\.\d+)?|[零一二两三四五六七八九十百千]+)`
const distance = '(?:高度|宽度|长度|深度|高|宽|长|height|width|length|depth|tall|wide|long|high)'
const counts = Object.keys(fields)
  .filter((k) => !fields[k].endsWith('Cm'))
  .join('|')
const range = String.raw`\s*(?:到|至|~|～|–|—|-|to)\s*`
// Nanite 也能直接接在尺寸后面。删掉它之前和之后，前面的尺寸都必须是同一个条件。
const lengthPattern = new RegExp(
  String.raw`(?:(${negation})\s*)?(?:(${distance})\s*)?(?:(?:为|在|是|of)\s*)?(?:(${negation})\s*)?(?:(${compareWords})\s*)?(?:(${decimal})\s*(${units})?${range})?(${decimal})\s*(${units})(?=nanite|lod|[^a-z]|$)(?:\s*(以上|以下|以内|左右|上下|(?:${compareWords})(?!\s*${decimal})))?(?:\s*之间)?`,
  'gi'
)
const lengthSuffix = new RegExp(String.raw`^(\s*)(${distance})(?!于|度)`, 'i')
const lengthJoin = /^\s*(?:[,、;]\s*)?(?:(?:且|并且|和)\s*)?$/
const nextLength = new RegExp('^\\s*' + lengthPattern.source, 'i')

// 「1 米 宽 2 米 高」每个数值后都有维度。「3 米 宽 2 米 长 4 米」的末项没有，
// 所以中间的「宽」「长」都属于后面的数值。
function hasTrailingDimensions(rest: string): boolean {
  while (lengthSuffix.test(rest)) {
    const next = nextLength.exec(rest)
    if (!next) return true
    rest = rest.slice(next[0].length)
  }
  return false
}

// 「4K LOD3」「4K 材质槽2个」里的数量词有自己的数值，不是 4000 的单位。
const followingCount = String.raw`(?:lod(?:s|数量|数)?|(?<=k\s*)(?:材质槽(?:数量|数)?|materials))\s*(?:为|在|是)?\s*(?:${compareWords})?\s*${decimal}`
// 只在某个词确实存在时才消耗它后面的空白。编辑条件时整段尺寸被遮成空格，
// 多个可选词之间无条件的空白匹配会在这里反复回溯。
const numberPattern = new RegExp(
  String.raw`(?:(${negation})\s*)?(?:(${counts})\s*)?(?:(?:为|在|是)\s*)?(?:(${negation})\s*)?(?:(${compareWords})\s*)?(?:(${decimal})\s*(万|千|k)?${range})?(${decimal})\s*(万|千|k)?\s*(?:个|级)?\s*(?:(?!${followingCount})(${counts})\s*)?(以内|以上|以下|左右)?`,
  'gi'
)

const pixelPattern = new RegExp(
  String.raw`(?:(${negation})\s*)?(?:分辨率\s*)?(?:(${negation})\s*)?(?:(${compareWords})\s*)?(\d{1,2})\s*k(?=\d{1,2}\s*k|${followingCount}|贴图|纹理|的|[\s,，]|$)`,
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
        : unit === '千' || unit.toLowerCase() === 'k'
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

function comparison(word?: string): AssetConstraint['op'] | undefined {
  return operators.find(([, words]) => words.some((w) => w === word?.toLowerCase()))?.[0] as
    | AssetConstraint['op']
    | undefined
}

/** Keep the original spans for editable filter chips. No LLM or network is needed. */
export function parseAssetQuery(query: string): DiscoveryQuery {
  return parseQuery(query)
}

interface FilterSpan {
  start: number
  end: number
  implicit?: string
}

/** 条件可以同名。按解析时的原文位置删除，必要时把下一个条件省略的维度补回去。 */
export function removeAssetConstraint(query: string, index: number): string {
  const spans: FilterSpan[] = []
  const { constraints } = parseQuery(query, spans)
  const span = spans[index]
  if (!span) return query
  const input = query.normalize('NFKC')
  let { start, end } = span
  // 尺寸按原文顺序解析。删掉中间的面数、Nanite 等，也可能让两个尺寸相邻。
  const left = spans.findLastIndex((s, i) => s.end <= start && constraints[i].field.endsWith('Cm'))
  const right = spans.findIndex((s, i) => s.start >= end && constraints[i].field.endsWith('Cm'))
  const before = spans[left]
  const after = spans[right]
  if (constraints[index].field.endsWith('Cm')) {
    if (after && lengthJoin.test(input.slice(end, after.start))) end = after.start
    else if (before && lengthJoin.test(input.slice(before.end, start))) start = before.end
  }
  let rest = input.slice(end)
  if (after?.implicit) {
    const adjacent =
      before &&
      lengthJoin.test(input.slice(before.end, start) + ' ' + input.slice(end, after.start))
    const dimension = adjacent ? constraints[left].field : 'zCm'
    if (dimension !== constraints[right].field) {
      const label = after.implicit + (/[a-z]/i.test(after.implicit) ? ' ' : '')
      rest = input.slice(end, after.start) + label + input.slice(after.start)
    }
  }
  // 例如「三角形 宽度1米 5000」：面数匹配跨过了先识别的宽度，不能一并删除。
  const nested = spans
    .filter((s) => s.start > start && s.end < end)
    .sort((a, b) => a.start - b.start)
    .map((s) => input.slice(s.start, s.end))
  return [input.slice(0, start), ...nested, rest].join(' ').replace(/\s+的/g, ' ').trim()
}

function parseQuery(query: string, spans?: FilterSpan[]): DiscoveryQuery {
  const constraints: AssetConstraint[] = []
  const exclude: string[] = []
  // 编辑时以等长空格遮掉已识别的条件，后面几轮匹配的下标仍指向原句。
  const consume = (raw: string, offset: number, implicit?: string): string => {
    if (!spans) return ' '
    const start = offset + raw.length - raw.trimStart().length
    spans.push({ start, end: start + raw.trim().length, implicit })
    return ' '.repeat(raw.length)
  }
  const capture = (
    raw: string,
    field: string,
    not: string | undefined,
    word: string,
    a: string,
    u: string,
    b: string,
    v: string,
    offset: number,
    implicit?: string
  ): string => {
    const value = amount(a || b, a ? u || v : v)
    const said = comparison(word)
    const op = not && said ? negated[said] : said
    // 「不等于3米」「不要3米高的」说不成一个条件，留在文字里，别反着筛
    if (not && !op) return raw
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
    return consume(raw, offset, implicit)
  }
  const input = query.slice(0, 1000).normalize('NFKC')
  let text = ''
  let cursor = 0
  let previous: string | undefined
  // 先读前置维度和数值，再决定后面的「宽」是本项的后缀还是下一项的开头。
  // 「高3米 宽2米」不能吞掉第二项，「小于1米宽 大于2米高」则要保留两个后缀。
  const lengths = new RegExp(lengthPattern)
  for (let match = lengths.exec(input); match; match = lengths.exec(input)) {
    const [, notField, field, not, pre, a, u, b, v, post] = match
    const rest = input.slice(lengths.lastIndex)
    const tail = lengthSuffix.exec(rest)
    let suffix: string | undefined
    if (tail) {
      const next = nextLength.exec(rest)
      const attached = !tail[1] && /^(高|宽|长)$/.test(tail[2])
      const adjective = /^(wide|high|tall|long)$/i.test(tail[2])
      if (
        field
          ? !next && field === tail[2]
          : !next || attached || adjective || hasTrailingDimensions(rest.slice(next[0].length))
      ) {
        suffix = tail[2]
        lengths.lastIndex += tail[0].length
      }
    }
    const gap = input.slice(cursor, match.index)
    const adjacent = previous && lengthJoin.test(gap)
    const implicit = !field && !suffix && (pre || post)
    const dimension = field || suffix || (implicit && adjacent && previous) || '高'
    const raw = input.slice(match.index, lengths.lastIndex)
    const label = adjacent ? previous : /[\u4e00-\u9fff]/.test(raw) ? '高度' : 'height'
    const result = capture(
      raw,
      dimension,
      notField || not,
      pre || post,
      a,
      u,
      b,
      v,
      match.index,
      implicit ? label : undefined
    )
    text += (adjacent && result !== raw ? ' '.repeat(spans ? gap.length : 1) : gap) + result
    previous = result !== raw ? dimension : undefined
    cursor = lengths.lastIndex
  }
  text = (text + input.slice(cursor)).replace(
    numberPattern,
    (raw, notField, field, not, pre, a, u, b, v, tail, post, offset: number) => {
      if (!pre && !post && !a && field) {
        // 「墙面4K贴图」「地面2048」：前面的「面」是墙面、地面的面，数字说的是贴图大小
        if (field === '面') return raw
        // 「brick materials 4k」同理。材质个数不会写成几 K
        if (/^(?:材质|materials?)/i.test(field) && /^k$/i.test(v ?? '')) return raw
      }
      return field || tail
        ? capture(raw, field || tail, notField || not, pre || post, a, u, b, v, offset)
        : raw
    }
  )
  text = text
    .replace(
      /(?:(?:未|没有?|不(?:要|是|能|带|用)?|非|无|排除|去掉|(?<![a-z])(?:non-?|(?:not?|without)(?![a-z])))\s*(?:开启|启用|支持|使用|开|带|用)?了?|关闭了?|禁用了?|开启了?|启用了?|支持)?\s*nanite(?:(?:已|未|没有?)?(?:开启|启用|关闭|禁用))?/gi,
      (raw, offset: number) => {
        constraints.push({
          field: 'nanite',
          raw: raw.trim(),
          op: '=',
          value: /未|没|不|非|无|关闭|禁用|排除|去掉|no|without/i.test(raw) ? 0 : 1
        })
        return consume(raw, offset)
      }
    )
    .replace(pixelPattern, (raw, before, not, word, k, offset: number) => {
      const said = comparison(word)
      const op = before || not ? said && negated[said] : (said ?? '=')
      if (!op) return raw
      constraints.push({ field: 'pixels', raw: raw.trim(), op, value: Number(k) * 1024 })
      return consume(raw, offset)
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
