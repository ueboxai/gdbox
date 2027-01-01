import type { SkyInkKind } from '../../shared/sky'

/**
 * 快脑说的话：**一行一条指令**。
 *
 * 不用函数调用，是因为 pi 要等整条回复写完才执行工具；一行写完就能执行一行，
 * 第一下动作不用等后面的话想完。参数里的文字一律用 JSON 字符串，换行和引号不会串行。
 */

/** 指着什么：界面上的名字、现场信息里的编号，或者画面上的点（0~1000） */
export type LineTarget =
  | { by: 'name'; name: string; within?: string }
  | { by: 'ref'; ref: string }
  | { by: 'point'; x: number; y: number }

export type SkyLine =
  | { do: 'say'; text: string }
  | {
      do: 'draw'
      kind: Exclude<SkyInkKind, 'pen'>
      target: LineTarget
      /** 起点到终点的箭头，或者两个角围出来的框和圈。没有就画在 `target` 上 */
      to?: { x: number; y: number }
      text?: string
      step?: number
      id?: string
      keep: boolean
    }
  | { do: 'pen'; points: { x: number; y: number }[]; id?: string; keep: boolean }
  | { do: 'erase'; id?: string }
  | { do: 'click'; target: LineTarget; button: 'left' | 'right'; count: number }
  | { do: 'type'; text: string; target?: LineTarget }
  | { do: 'press'; chord: string }
  | { do: 'scroll'; direction: 'up' | 'down' | 'left' | 'right'; pages: number }
  | { do: 'drag'; from: LineTarget; to: LineTarget }
  | { do: 'focus'; app: string }
  | { do: 'godot'; tool: string; args: Record<string, unknown> }
  | { do: 'countdown'; text: string }
  | { do: 'task'; name: string; text: string }
  | { do: 'teach'; text: string; target?: LineTarget; until: string }
  | { do: 'watch'; condition: string; then: string }
  /** 不盯了。不写是哪件就全部放掉 */
  | { do: 'unwatch'; condition?: string }
  | { do: 'routine'; action: 'record' | 'stop' | 'run' | 'forget'; name: string; note?: string }
  | { do: 'remember'; text: string }
  | { do: 'look' }
  | { do: 'done' }

/** 会改东西、或者会碰到用户鼠标焦点的。话没说完之前不许执行 */
const ACTING = new Set<SkyLine['do']>([
  'click',
  'type',
  'press',
  'scroll',
  'drag',
  'focus',
  'godot',
  'countdown',
  'task',
  'teach',
  'watch',
  'unwatch',
  'routine',
  'remember'
])

export function acts(line: SkyLine): boolean {
  return ACTING.has(line.do)
}

type Token = { quoted: boolean; value: string }

/** 切词：JSON 字符串算一个词。引号没收尾就报错，不猜 */
function tokens(source: string): Token[] {
  const out: Token[] = []
  let at = 0
  while (at < source.length) {
    if (/\s/.test(source[at])) {
      at++
      continue
    }
    if (source[at] === '"') {
      let end = at + 1
      while (end < source.length && source[end] !== '"') end += source[end] === '\\' ? 2 : 1
      if (end >= source.length) throw new Error('引号没有收尾')
      out.push({ quoted: true, value: JSON.parse(source.slice(at, end + 1)) as string })
      at = end + 1
      continue
    }
    let end = at
    while (end < source.length && !/[\s"]/.test(source[end])) end++
    out.push({ quoted: false, value: source.slice(at, end) })
    at = end
  }
  return out
}

const PLACES =
  /^(panel|window|tab|menu|section|category|toolbar|面板|窗口|标签页|菜单|分组|工具栏)$/i

const POINT = /^@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/

function inFrame({ x, y }: { x: number; y: number }): void {
  if (Math.min(x, y) < 0 || Math.max(x, y) > 1000)
    throw new Error('画面上的点只能在 0 到 1000 之间')
}

class Reader {
  private at = 0
  constructor(private readonly items: Token[]) {}

  /** 不带引号的关键字 */
  word(expected?: string): string | undefined {
    const next = this.items[this.at]
    if (!next || next.quoted || (expected && next.value !== expected)) return undefined
    this.at++
    return next.value
  }

  /** 画图的 `id=…` 和 `keep` */
  option(): string | undefined {
    const next = this.items[this.at]
    if (!next || next.quoted || !/^(keep$|id=)/.test(next.value)) return undefined
    this.at++
    return next.value
  }

  text(): string | undefined {
    const next = this.items[this.at]
    if (!next?.quoted) return undefined
    this.at++
    return next.value
  }

  needText(what: string): string {
    const value = this.text()?.trim()
    if (!value) throw new Error(`缺少${what}，要写成 "…"`)
    return value
  }

  /** 只用来画的点。画出屏幕边一点没关系，不像点击那样会点错东西 */
  point(): { x: number; y: number } | undefined {
    const next = this.items[this.at]
    const match = !next || next.quoted ? null : POINT.exec(next.value)
    if (!match) return undefined
    this.at++
    return { x: Number(match[1]), y: Number(match[2]) }
  }

  target(): LineTarget | undefined {
    const next = this.items[this.at]
    if (!next) return undefined
    if (next.quoted) {
      this.at++
      if (!next.value.trim()) throw new Error('目标名是空的')
      const within = this.word('in') ? this.needText('所在位置') : undefined
      // 模型爱顺手写成 in "放置Actor" panel，意思清楚，不值得打回去重写
      const kind = this.items[this.at]
      if (within && kind && !kind.quoted && PLACES.test(kind.value)) this.at++
      return { by: 'name', name: next.value.trim(), ...(within ? { within } : {}) }
    }
    if (/^#\S+$/.test(next.value)) {
      this.at++
      return { by: 'ref', ref: next.value.slice(1) }
    }
    const point = POINT.exec(next.value)
    if (!point) return undefined
    const [x, y] = [Number(point[1]), Number(point[2])]
    inFrame({ x, y })
    this.at++
    return { by: 'point', x, y }
  }

  needTarget(): LineTarget {
    const target = this.target()
    if (!target) throw new Error('缺少目标，要写成 "界面上的名字"、#编号 或 @x,y')
    return target
  }

  end(): void {
    const rest = this.items[this.at]
    if (rest) throw new Error(`多出来的内容：${rest.value.slice(0, 40)}`)
  }
}

const SHAPES = new Set(['circle', 'box', 'arrow', 'label', 'card', 'highlight'])
/** 能用两个点画的：箭头从哪到哪，框和圈占多大 */
const SPANS = new Set(['circle', 'box', 'arrow', 'highlight'])
const DIRECTIONS = new Set(['up', 'down', 'left', 'right'])

/** 解一行。空行和代码围栏回 undefined；写错了抛，错因会原样告诉模型 */
export function parseLine(raw: string): SkyLine | undefined {
  const line = raw.trim()
  if (!line || line.startsWith('```')) return undefined
  const space = line.search(/\s/)
  const verb = (space < 0 ? line : line.slice(0, space)).toLowerCase()
  const rest = space < 0 ? '' : line.slice(space + 1).trim()

  // 参数是 JSON 对象，不能按词切
  // 模型常漏写前面那个 godot，直接写工具名
  if (verb === 'godot' || /^(?:godot|editor)_/.test(verb)) {
    const match = /^([a-z0-9_]+)\s*(\{[\s\S]*\})?$/i.exec(verb === 'godot' ? rest : line)
    if (!match) throw new Error('要写成 godot 工具名 {"参数":值}')
    const args: unknown = match[2] ? JSON.parse(match[2]) : {}
    return { do: 'godot', tool: match[1], args: args as Record<string, unknown> }
  }

  const read = new Reader(tokens(rest))
  const parsed = parseBody(verb, read)
  read.end()
  return parsed
}

function parseBody(verb: string, read: Reader): SkyLine {
  if (SHAPES.has(verb) || verb === 'step') {
    const step = verb === 'step' ? Number(read.word()) : undefined
    if (step !== undefined && !(Number.isInteger(step) && step > 0 && step < 100)) {
      throw new Error('step 后面要跟编号，例如 step 1 "目标"')
    }
    let options = drawOptions(read)
    const first = SPANS.has(verb) ? read.point() : undefined
    const to = first && read.point()
    const target: LineTarget = first ? { by: 'point', ...first } : read.needTarget()
    if (first && !to) inFrame(first)
    options = drawOptions(read, options)
    const text = read.text()?.trim()
    if ((verb === 'label' || verb === 'card') && !text) throw new Error(`${verb} 缺少文字`)
    return {
      do: 'draw',
      kind: verb as Exclude<SkyInkKind, 'pen'>,
      target,
      ...(to ? { to } : {}),
      ...(text ? { text } : {}),
      ...(step ? { step } : {}),
      ...drawOptions(read, options)
    }
  }
  switch (verb) {
    case 'say':
      return { do: 'say', text: read.needText('要说的话') }
    case 'pen': {
      const options = drawOptions(read)
      const points: { x: number; y: number }[] = []
      for (let next = read.point(); next; next = read.point()) points.push(next)
      if (points.length < 2) throw new Error('pen 至少要两个点，只收 @x,y')
      return { do: 'pen', points, ...drawOptions(read, options) }
    }
    case 'erase': {
      const id = read.word()?.replace(/^id=/, '') || read.text()?.trim()
      return { do: 'erase', ...(id && id !== 'all' ? { id } : {}) }
    }
    case 'click':
    case 'dclick':
    case 'rclick':
      return {
        do: 'click',
        target: read.needTarget(),
        button: verb === 'rclick' ? 'right' : 'left',
        count: verb === 'dclick' ? 2 : 1
      }
    case 'type': {
      const text = read.text()
      if (text === undefined) throw new Error('缺少要输入的文字')
      const target = read.word('into') ? read.needTarget() : undefined
      return { do: 'type', text, ...(target ? { target } : {}) }
    }
    case 'press': {
      const chord = read.word()
      if (!chord) throw new Error('缺少按键，例如 press ctrl+s')
      return { do: 'press', chord: chord.toLowerCase() }
    }
    case 'scroll': {
      const direction = read.word() ?? ''
      if (!DIRECTIONS.has(direction)) throw new Error('scroll 后面要跟 up、down、left 或 right')
      const pages = Number(read.word() ?? 1)
      if (!(pages > 0 && pages <= 20)) throw new Error('翻页数要在 0 到 20 之间')
      return { do: 'scroll', direction: direction as 'up', pages }
    }
    case 'drag': {
      const from = read.needTarget()
      if (!read.word('to')) throw new Error('要写成 drag 起点 to 终点')
      return { do: 'drag', from, to: read.needTarget() }
    }
    case 'focus':
      return { do: 'focus', app: read.needText('窗口名') }
    case 'countdown':
      return { do: 'countdown', text: read.needText('要做的事') }
    case 'task': {
      const first = read.needText('任务')
      const text = read.text()?.trim()
      return { do: 'task', name: text ? first : first.slice(0, 12), text: text || first }
    }
    case 'teach': {
      const text = read.needText('这一步要用户做什么')
      const target = read.word('at') ? read.needTarget() : undefined
      if (!read.word('until')) throw new Error('teach 要写 until "怎样算做到"')
      return {
        do: 'teach',
        text,
        ...(target ? { target } : {}),
        until: read.needText('怎样算做到')
      }
    }
    case 'watch': {
      const condition = read.needText('等什么')
      if (!read.word('then')) throw new Error('watch 要写 then "到时做什么"')
      return { do: 'watch', condition, then: read.needText('到时做什么') }
    }
    case 'unwatch': {
      const condition = read.text()
      return { do: 'unwatch', ...(condition ? { condition } : {}) }
    }
    case 'routine': {
      const action = read.word() ?? ''
      if (!['record', 'stop', 'run', 'forget'].includes(action)) {
        throw new Error('routine 后面要跟 record、stop、run 或 forget')
      }
      const name = read.needText('名字')
      const note = read.text()?.trim()
      return { do: 'routine', action: action as 'run', name, ...(note ? { note } : {}) }
    }
    case 'remember':
      return { do: 'remember', text: read.needText('要记住的事') }
    case 'look':
    case 'done':
      return { do: verb }
    default:
      throw new Error(`没有 ${verb.slice(0, 30)} 这条指令`)
  }
}

/** 名字和 keep 写在坐标前面、后面都认。模型两种都写，意思一样 */
function drawOptions(
  read: Reader,
  before: { id?: string; keep: boolean } = { keep: false }
): { id?: string; keep: boolean } {
  let { id, keep } = before
  for (let word = read.option(); word; word = read.option()) {
    if (word === 'keep') keep = true
    else {
      // 模型常给笔画起中文名，也会加引号：id=猪脸、id="猪脸"
      id = (word.slice(3) || read.text())?.trim()
      if (!id) throw new Error('id= 后面要写名字')
    }
  }
  return { ...(id ? { id } : {}), keep }
}

export type ParsedLine = { ok: true; line: SkyLine } | { ok: false; raw: string; error: string }

/** 边收边切行。模型写到一半的那行先攒着 */
export class LineStream {
  private buffer = ''

  push(delta: string): ParsedLine[] {
    this.buffer += delta
    const parts = this.buffer.split(/\r?\n/)
    this.buffer = parts.pop() ?? ''
    return parts.flatMap(toParsed)
  }

  /** 流正常结束时收最后一行。被打断的流不许调：半行指令不能执行 */
  end(): ParsedLine[] {
    const last = this.buffer
    this.buffer = ''
    return toParsed(last)
  }
}

function toParsed(raw: string): ParsedLine[] {
  try {
    const line = parseLine(raw)
    return line ? [{ ok: true, line }] : []
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return [{ ok: false, raw: raw.trim().slice(0, 160), error: message }]
  }
}
