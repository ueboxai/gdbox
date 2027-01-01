import { randomUUID } from 'node:crypto'
import type { SkyFrame, SkyRect, SkyTarget, SkyWindow } from '../../shared/sky'
import type { DriverContentBlock, DriverResult } from '../agent-v3/capabilities/computerUse/driver'
import type { JudgeOptions, JudgeQuestion, JudgeResult, JudgeState } from '../ai/judge'
import { confidentBox } from '../ai/judge'
import type { SkyFinder } from './contracts'
import { centerOf, front, inside, isBox, readWindows, showing, topAt, GODOT_APP } from './windows'

/**
 * Sky 认控件：名字 → 位置，位置 → 名字。
 *
 * 从准到不准依次是：Godot 插件（编辑器自己说控件在哪）→ 系统无障碍接口 → 读屏上的字 → 看图找框。
 * 前面一层给了答案就不问后面的。插件明确说「没有」也算答案：编辑器里没有的东西，
 * 再拿截图去猜只会圈错。只有插件太旧、没连上、出错时，编辑器才当普通窗口处理。
 *
 * 出现在结果里的目标都露在外面：被别的程序窗口盖住的不返回，盒子自己的窗口当作不存在。
 * 只有编辑器例外：插件说得出被盖住的控件在哪，带 `covered` 回去，由调用方决定要不要切到前面。
 */

type Point = { x: number; y: number }

export interface SkyFinderDeps {
  view: (window: SkyWindow) => { signal: AbortSignal; frame?: SkyFrame } | undefined
  self: { pid: number; exe: string }
  driver: (
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ) => Promise<DriverResult>
  /** 调插件命令。没连接、超时抛错；命令不存在时回带 `code: 404` 的对象 */
  ue: <T>(
    method: string,
    params: Record<string, unknown>,
    options: { timeoutMs: number; signal?: AbortSignal }
  ) => Promise<T>
  /** 读出图里的字，每行 `中心x,中心y,宽,高 文字`，数字是占整张图的千分比 */
  ocr: (data: string, signal?: AbortSignal) => Promise<{ lines: string } | ''>
  /** 没配判定模型时回 null */
  judge: (
    state: JudgeState,
    questions: Record<string, JudgeQuestion>,
    options: JudgeOptions
  ) => Promise<JudgeResult | null>
}

/** 编辑器里还有同名的、但没露出来的，路径放在 `others`。带上 `within` 再找一次就能定位 */
export interface SkyFoundTarget extends SkyTarget {
  others?: string[]
}

export type SkyFindQuery = Parameters<SkyFinder['find']>[0]

interface UeTarget {
  id: string
  name: string
  role: string
  value?: string
  path?: string
  rect: SkyRect
  windowId?: number
}

interface UeReply {
  ok?: boolean
  pid?: number
  found?: boolean
  visible?: boolean
  target?: UeTarget
  targets?: UeTarget[]
  others?: string[]
  /** 一个都没找到时，名字最像的几个 */
  near?: string[]
}

interface UiaRow {
  index?: number
  parent?: number
  /** 对它动手时用的凭证，重读一遍就换新的 */
  token?: string
  depth: number
  role: string
  label: string
  value?: string
  actions: string[]
  rect?: SkyRect
}

const SESSION = 'sky-finder'
/** 没指定窗口时，从前往后最多看几个 */
const WINDOWS_TO_READ = 4
const OCR_WINDOWS = 2
/** 读屏认出来的目标没有编号可查，隔这么久重读一次，确认它没滚走 */
const OCR_RECHECK_MS = 3000
/** 判定模型看图的边长上限，再大它不收 */
const JUDGE_IMAGE_EDGE = 1568
const BOX_CONFIDENCE = 0.6
const BOX_PRESENCE = 0.8
const REMEMBER = 200
/** 滚了这么多次还没露出来就算了 */
const MAX_SCROLLS = 6
const SCROLL_SETTLE_MS = 120
/** 指着一长行字里的一处时，只取这么宽 */
const SPOT_WIDTH = 44

const ROLES: Record<string, string> = {
  button: 'button',
  splitbutton: 'button',
  hyperlink: 'button',
  checkbox: 'checkbox',
  radiobutton: 'checkbox',
  combobox: 'combo',
  edit: 'input',
  spinner: 'input',
  slider: 'slider',
  menuitem: 'menu',
  tabitem: 'tab',
  listitem: 'row',
  treeitem: 'row',
  dataitem: 'row',
  headeritem: 'column',
  text: 'text'
}

/** 问法里的角色和控件自报的角色对不上时，哪些算同一种 */
const ALSO: Record<string, string[]> = {
  button: ['menu', 'link', 'icon', 'toolbar'],
  checkbox: ['radio', 'toggle', 'button'],
  combo: ['dropdown', 'button', 'menu'],
  input: ['text', 'field', 'search'],
  menu: ['menuitem', 'item', 'button'],
  row: ['item', 'list', 'tree', 'file'],
  tab: ['panel'],
  text: ['label']
}

/** 比较用：不分大小写，不管空格和句尾的冒号、省略号。插件里是同一套规则 */
export const normalizeName = (text: string): string =>
  text
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[:：.…*]+$/, '')

function matchName(wanted: string, actual: string): 'exact' | 'partial' | undefined {
  const name = normalizeName(actual)
  if (!wanted || !name) return undefined
  // 菜单和按钮常带快捷字母：「保存(S)」就是「保存」
  if (name === wanted || name.replace(/[(（][a-z0-9][)）]$/, '') === wanted) return 'exact'
  return wanted.length >= 2 && name.includes(wanted) ? 'partial' : undefined
}

const matchRole = (wanted: string | undefined, role: string): boolean =>
  !wanted || wanted === role || (ALSO[role]?.includes(wanted) ?? false)

function matchWithin(within: string | undefined, ...where: string[]): boolean {
  let rest = normalizeName(where.join('>'))
  for (const part of (within ?? '').split('>').map(normalizeName)) {
    const at = rest.indexOf(part)
    if (at < 0) return false
    rest = rest.slice(at + part.length)
  }
  return true
}

function readRows(result: DriverResult): UiaRow[] {
  const { elements, observations } = result.structuredContent ?? {}
  if (result.isError) return []
  return [elements, observations].flatMap((list) =>
    (Array.isArray(list) ? list : []).map((row): UiaRow => {
      const frame = row?.frame
      const role = String(row?.role ?? '').toLowerCase()
      return {
        ...(typeof row?.element_index === 'number' ? { index: row.element_index } : {}),
        ...(typeof row?.parent_index === 'number' ? { parent: row.parent_index } : {}),
        ...(typeof row?.element_token === 'string' ? { token: row.element_token } : {}),
        depth: Number(row?.depth) || 0,
        role: ROLES[role] ?? role,
        label: String(row?.label ?? '').trim(),
        ...(row?.is_password || typeof row?.value !== 'string' || !row.value
          ? {}
          : { value: row.value.slice(0, 200) }),
        actions: Array.isArray(row?.actions) ? row.actions.map(String) : [],
        ...(frame && frame.w > 2 && frame.h > 2
          ? { rect: { x: frame.x, y: frame.y, width: frame.w, height: frame.h } }
          : {})
      }
    })
  )
}

/** 网页里的分组只有能点才算一个东西，否则只是排版用的盒子 */
const meaningful = (row: UiaRow): boolean =>
  Object.values(ROLES).includes(row.role) || row.actions.includes('invoke')

/** 占整行宽度的比例：汉字算两格，其余算一格 */
const cells = (text: string): number =>
  [...text].reduce((sum, char) => sum + (char.codePointAt(0)! > 0xff ? 2 : 1), 0)

interface OcrLine {
  text: string
  rect: SkyRect
}

function readLines(lines: string, bounds: SkyRect): OcrLine[] {
  return lines.split(/\r?\n/).flatMap((line): OcrLine[] => {
    const match = /^(\d+),(\d+),(\d+),(\d+) (.+)$/.exec(line.trim())
    if (!match) return []
    const [x, y, width, height] = match.slice(1, 5).map((value) => Number(value) / 1000)
    return [
      {
        text: match[5],
        rect: {
          x: Math.round(bounds.x + (x - width / 2) * bounds.width),
          y: Math.round(bounds.y + (y - height / 2) * bounds.height),
          width: Math.round(width * bounds.width),
          height: Math.round(height * bounds.height)
        }
      }
    ]
  })
}

/**
 * 读屏常把一排菜单读成一行「文件编辑窗口」，按字宽切出要的那几段。
 *
 * 「不同意 同意」里找「同意」，左右都是空格的那一段才是它自己；分不出来的（「不同意同意」）
 * 每一段都交出去，标成没对准。英文单词之间本来就有空格，「Don't Save」里的 Save 不算独立的一段。
 */
export function sliceLine(
  line: OcrLine,
  wanted: string
): { match: 'exact' | 'partial'; rect: SkyRect }[] {
  let text = ''
  /** 这个字前面在原文里是不是空格 */
  const gaps = new Set<number>()
  for (const part of line.text.toLowerCase().split(/\s+/)) {
    gaps.add(text.length)
    text += part
  }
  gaps.add(text.length)
  const total = cells(text)
  const parts: { match: 'exact' | 'partial'; rect: SkyRect }[] = []
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + wanted.length)) {
    const end = at + wanted.length
    const whole =
      !/[a-z]/.test(wanted) &&
      gaps.has(at) &&
      gaps.has(end) &&
      ![...gaps].some((gap) => gap > at && gap < end)
    parts.push({
      match: whole ? 'exact' : 'partial',
      rect: {
        ...line.rect,
        x: Math.round(line.rect.x + (line.rect.width * cells(text.slice(0, at))) / total),
        width: Math.max(1, Math.round((line.rect.width * cells(wanted)) / total))
      }
    })
  }
  const exact = parts.filter((part) => part.match === 'exact')
  return exact.length ? exact : parts
}

export function createSkyFinder(deps: SkyFinderDeps): SkyFinder {
  /** 读屏和看图认出来的目标：当时窗口在哪、读的是什么 */
  const seen = new Map<
    string,
    {
      window: SkyWindow
      checkedAt: number
      name: string
      /** 位置是那行字里的一处，不是整行 */
      spot?: boolean
    }
  >()
  let counter = 0

  async function windows(signal?: AbortSignal): Promise<SkyWindow[]> {
    const result = await deps.driver('list_windows', { on_screen_only: false }, signal)
    return readWindows(result).filter((window) => !isBox(deps.self, window))
  }

  /** 中心点上最前面的是不是它自己的窗口（或同一个程序弹出来的菜单） */
  function exposed(target: SkyTarget, list: SkyWindow[]): boolean {
    const top = topAt(list, centerOf(target.rect))
    // 前后顺序系统没给，说不出谁盖着谁
    if (!top || top.z === null) return true
    // Godot 的下拉菜单是没有标题的弹出窗口，系统清单里没有，只能认是不是同一个程序
    const listed = list.some((window) => window.windowId === target.windowId)
    return listed ? top.windowId === target.windowId : top.pid === target.pid
  }

  /**
   * 调插件。插件不可用（没连接、太旧、出错）回 undefined，由调用方退到后面几层。
   * 用户按停的要抛出去，不能当成「插件不可用」接着干。
   */
  async function askUe(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<UeReply | undefined> {
    try {
      const reply = await deps.ue<UeReply>(method, params, {
        timeoutMs,
        ...(signal ? { signal } : {})
      })
      return reply?.ok === true ? reply : undefined
    } catch {
      signal?.throwIfAborted()
      return undefined
    }
  }

  function fromUe(raw: UeTarget, reply: UeReply, list: SkyWindow[]): SkyTarget {
    const window = list.find((item) => item.windowId === raw.windowId)
    const pid = reply.pid ?? window?.pid
    return {
      id: raw.id,
      source: 'ue',
      name: raw.name,
      role: raw.role,
      ...(raw.value ? { value: raw.value } : {}),
      ...(raw.path ? { path: raw.path } : {}),
      rect: raw.rect,
      ...(pid ? { pid } : {}),
      ...(raw.windowId ? { windowId: raw.windowId } : {})
    }
  }

  async function readTree(
    window: SkyWindow,
    options: { timeoutMs: number; query?: string },
    signal?: AbortSignal
  ): Promise<UiaRow[]> {
    try {
      return readRows(
        await deps.driver(
          'get_window_state',
          {
            pid: window.pid,
            window_id: window.windowId,
            session: SESSION,
            tree_format: 'elements',
            include_screenshot: false,
            max_elements: 5000,
            timeout_ms: options.timeoutMs,
            ...(options.query ? { query: options.query } : {})
          },
          signal
        )
      )
    } catch {
      signal?.throwIfAborted()
      return []
    }
  }

  async function shoot(
    window: SkyWindow,
    edge: number,
    signal?: AbortSignal
  ): Promise<(DriverContentBlock & { permission: AbortSignal }) | undefined> {
    const view = deps.view(window)
    if (!view || view.signal.aborted) return undefined
    const permission = signal ? AbortSignal.any([signal, view.signal]) : view.signal
    permission.throwIfAborted()
    if (view.frame) {
      return {
        type: 'image',
        mimeType: 'image/jpeg',
        data: Buffer.from(view.frame.jpeg).toString('base64'),
        permission
      }
    }
    try {
      const shot = await deps.driver(
        'get_window_state',
        {
          pid: window.pid,
          window_id: window.windowId,
          session: SESSION,
          include_accessibility_tree: false,
          max_image_dimension: edge
        },
        permission
      )
      if (permission.aborted || shot.isError) return undefined
      const image = shot.content.find((b) => b.type === 'image' && b.data)
      return image && { ...image, permission }
    } catch {
      signal?.throwIfAborted()
      return undefined
    }
  }

  function toTarget(row: UiaRow, rows: UiaRow[], window: SkyWindow): SkyTarget {
    const byIndex = new Map(rows.map((item) => [item.index, item]))
    const path = [row.label]
    for (
      let parent = byIndex.get(row.parent), guard = 0;
      parent && row.parent !== undefined && guard < 40;
      parent = parent.parent === undefined ? undefined : byIndex.get(parent.parent), guard++
    ) {
      if (parent.label && !['document', 'window'].includes(parent.role)) path.unshift(parent.label)
    }
    return {
      id: `uia-${++counter}`,
      source: 'uia',
      name: row.label,
      role: row.role,
      ...(row.value ? { value: row.value } : {}),
      path: path.join(' > '),
      rect: row.rect!,
      pid: window.pid,
      windowId: window.windowId
    }
  }

  function remember(target: SkyTarget, window: SkyWindow): SkyTarget {
    seen.set(target.id, { window, checkedAt: Date.now(), name: normalizeName(target.name) })
    if (seen.size > REMEMBER) seen.delete(seen.keys().next().value!)
    return target
  }

  async function readText(window: SkyWindow, signal?: AbortSignal): Promise<OcrLine[]> {
    const image = await shoot(window, 0, signal)
    if (!image?.data || image.permission.aborted) return []
    const text = await deps.ocr(image.data, image.permission)
    if (image.permission.aborted) return []
    signal?.throwIfAborted()
    return text ? readLines(text.lines, window.bounds) : []
  }

  const fromLine = (name: string, rect: SkyRect, window: SkyWindow): SkyTarget =>
    remember(
      {
        id: `ocr-${++counter}`,
        source: 'ocr',
        name,
        role: 'text',
        rect,
        pid: window.pid,
        windowId: window.windowId
      },
      window
    )

  /** 一层里的结果。同名的优先，没有才用「包含」的 */
  class Tier {
    readonly exact: SkyTarget[] = []
    readonly partial: SkyTarget[] = []

    constructor(private readonly all: SkyWindow[]) {}

    add(match: 'exact' | 'partial' | undefined, target: SkyTarget): void {
      if (match && exposed(target, this.all)) {
        this[match].push(match === 'partial' ? { ...target, partial: true } : target)
      }
    }
  }

  function searchTree(query: SkyFindQuery, rows: UiaRow[], window: SkyWindow, tier: Tier): void {
    const wanted = normalizeName(query.name)
    const found = new Tier([])
    for (const row of rows) {
      const match = matchName(wanted, row.label)
      if (!match || !row.rect || !meaningful(row) || !matchRole(query.role, row.role)) continue
      if (!inside(window.bounds, centerOf(row.rect))) continue
      const target = toTarget(row, rows, window)
      if (matchWithin(query.within, window.title, target.path ?? '')) found.add(match, target)
    }
    // 按钮里的字和按钮同名，只留按钮
    for (const match of ['exact', 'partial'] as const) {
      const list = found[match]
      for (const target of list) {
        const wrapped =
          target.role === 'text' &&
          list.some((other) => other.role !== 'text' && inside(other.rect, centerOf(target.rect)))
        if (!wrapped) tier.add(match, target)
      }
    }
  }

  /**
   * 列表里有这一行，只是滚在外面：滚到它露出来。
   * 界面自己报了一共有哪些行、露出来的是哪几行，算得出要往哪边翻几页。
   */
  async function scrollTo(
    query: SkyFindQuery,
    window: SkyWindow,
    first: UiaRow[],
    signal?: AbortSignal
  ): Promise<SkyTarget | undefined> {
    const wanted = normalizeName(query.name)
    let rows = first
    for (let tries = 0; tries <= MAX_SCROLLS; tries++) {
      const row = rows.find(
        (item) =>
          matchName(wanted, item.label) === 'exact' &&
          matchRole(query.role, item.role) &&
          matchWithin(query.within, window.title, toTarget(item, rows, window).path ?? '')
      )
      if (!row) return undefined
      if (row.rect && inside(window.bounds, centerOf(row.rect))) return toTarget(row, rows, window)
      const list = rows.find((item) => item.index !== undefined && item.index === row.parent)
      if (!list?.token || !list.rect || !list.actions.includes('scroll')) return undefined
      const siblings = rows.filter((item) => item.parent === row.parent)
      const shown = siblings.flatMap((item, at) => (item.rect ? [at] : []))
      if (!shown.length || tries === MAX_SCROLLS) return undefined
      const at = siblings.indexOf(row)
      const away = at < shown[0] ? at - shown[0] : at - shown[shown.length - 1]
      const pages = Math.floor(Math.abs(away) / shown.length)
      await deps.driver(
        'scroll',
        {
          pid: window.pid,
          window_id: window.windowId,
          session: SESSION,
          element_token: list.token,
          direction: away < 0 ? 'up' : 'down',
          by: pages ? 'page' : 'line',
          amount: Math.min(50, pages || Math.abs(away))
        },
        signal
      )
      await new Promise((resolve) => setTimeout(resolve, SCROLL_SETTLE_MS))
      signal?.throwIfAborted()
      rows = await readTree(window, { timeoutMs: 2500 }, signal)
    }
    return undefined
  }

  async function searchText(
    query: SkyFindQuery,
    window: SkyWindow,
    tier: Tier,
    signal?: AbortSignal
  ): Promise<void> {
    // 读屏只有字，判断不了它在哪个面板里
    if (!matchWithin(query.within, window.title)) return
    const wanted = normalizeName(query.name)
    for (const line of await readText(window, signal)) {
      const match = matchName(wanted, line.text)
      if (match === 'exact') tier.add(match, fromLine(query.name, line.rect, window))
      if (match !== 'partial') continue
      for (const part of sliceLine(line, wanted)) {
        // 带上它所在的那一行，没对准的由模型看着整行认
        const target = {
          ...fromLine(query.name, part.rect, window),
          path: `${line.text} > ${query.name}`
        }
        tier.add(part.match, target)
      }
    }
  }

  async function searchPicture(
    query: SkyFindQuery,
    window: SkyWindow,
    signal?: AbortSignal
  ): Promise<SkyTarget | undefined> {
    const image = await shoot(window, JUDGE_IMAGE_EDGE, signal)
    if (!image?.data || image.permission.aborted) return undefined
    const ref = randomUUID()
    const what = [
      `"${query.name}"`,
      query.role && `(${query.role})`,
      query.within && `inside "${query.within}"`
    ]
      .filter(Boolean)
      .join(' ')
    const result = await deps.judge(
      { screenshot: ref, window: window.title },
      {
        present: {
          type: 'noul',
          instructions: `Is the on-screen control ${what} visible in the screenshot?`
        },
        target: { type: 'box', instructions: `The on-screen control ${what} in the screenshot.` }
      },
      {
        assets: {
          [ref]: {
            type: 'image',
            format: image.mimeType?.includes('png') === false ? 'jpeg' : 'png',
            data_base64: image.data
          }
        },
        signal: image.permission
      }
    )
    signal?.throwIfAborted()
    if (image.permission.aborted) return undefined
    const box = confidentBox(
      result?.answers.target,
      BOX_CONFIDENCE,
      result?.answers.present,
      BOX_PRESENCE
    )
    if (!box) return undefined
    const { bounds } = window
    return remember(
      {
        id: `vision-${++counter}`,
        source: 'vision',
        name: query.name,
        role: query.role ?? 'control',
        rect: {
          x: Math.round(bounds.x + box.left * bounds.width),
          y: Math.round(bounds.y + box.top * bounds.height),
          width: Math.round((box.right - box.left) * bounds.width),
          height: Math.round((box.bottom - box.top) * bounds.height)
        },
        pid: window.pid,
        windowId: window.windowId
      },
      window
    )
  }

  async function find(query: SkyFindQuery, signal?: AbortSignal): Promise<SkyFoundTarget[]> {
    const wanted = normalizeName(query.name)
    if (!wanted) return []
    const all = await windows(signal)
    const scope = query.window
      ? all.filter((window) => window.windowId === query.window!.windowId && !window.minimized)
      : showing(all).slice(0, WINDOWS_TO_READ)
    // 没指定窗口时，编辑器不在最前面几个里也要问
    const editor = query.window ? undefined : front(all).find((item) => GODOT_APP.test(item.app))
    if (editor && !scope.some((window) => window.pid === editor.pid)) scope.push(editor)

    const tier = new Tier(all)
    const covered: SkyFoundTarget[] = []
    /** 插件答过的编辑器，后面几层不再碰 */
    const answered = new Set<number>()
    let asked = false
    for (const window of scope) {
      if (answered.has(window.pid)) continue
      if (GODOT_APP.test(window.app) && !asked) {
        // 盒子只连着一个编辑器，问一次就够
        asked = !query.window
        const reply = await askUe(
          'ui.find',
          {
            name: query.name,
            ...(query.role ? { role: query.role } : {}),
            ...(query.within ? { within: query.within } : {}),
            ...(query.window ? { windowId: query.window.windowId } : {}),
            reveal: query.reveal === true
          },
          15_000,
          signal
        )
        if (reply?.targets) {
          if (!reply.targets.length && reply.near?.length) query.near?.(reply.near)
          // 答话的不一定是眼前这个：可能同时开着两个编辑器，只连着其中一个
          answered.add(reply.pid ?? window.pid)
          for (const raw of reply.targets) {
            const target: SkyFoundTarget = fromUe(raw, reply, all)
            if (reply.others?.length) target.others = reply.others
            // 名字没对上多半是按提示文字找到的，插件已经比过了，不再否决
            const match = matchName(wanted, raw.name) ?? 'exact'
            tier.add(match, target)
            if (!exposed(target, all)) {
              covered.push({
                ...target,
                covered: true,
                ...(match === 'partial' ? { partial: true } : {})
              })
            }
          }
          if (tier.exact.length) return tier.exact
          if (covered.length && query.reveal) return covered
        }
      }
      if (answered.has(window.pid)) continue
      const rows = await readTree(window, { timeoutMs: 2500 }, signal)
      searchTree(query, rows, window, tier)
      if (tier.exact.length) return tier.exact
      if (query.reveal) {
        const target = await scrollTo(query, window, rows, signal)
        if (target && exposed(target, all)) return [target]
      }
    }
    // 控件清单里只有「保存全部」时，画面上可能还有它没报的「保存」，在同一个窗口里再读一遍屏
    const near = new Set(tier.partial.map((target) => target.windowId))
    const rest = scope.filter(
      (window) => !answered.has(window.pid) && (!near.size || near.has(window.windowId))
    )
    for (const window of rest.slice(0, OCR_WINDOWS)) {
      await searchText(query, window, tier, signal)
      if (tier.exact.length) return tier.exact
    }
    if (tier.partial.length) return tier.partial

    // 看图只看最前面那个：它给的框没有文字可以核对，范围越大越容易认错
    if (rest[0] && rest[0] === scope[0]) {
      const target = await searchPicture(query, rest[0], signal)
      if (target && exposed(target, all)) return [target]
    }
    return []
  }

  async function at(point: Point, signal?: AbortSignal): Promise<SkyTarget | undefined> {
    const all = await windows(signal)
    const window = topAt(all, point)
    if (!window) return undefined
    if (GODOT_APP.test(window.app)) {
      const reply = await askUe('ui.at', { x: point.x, y: point.y }, 2000, signal)
      if (reply && (reply.pid ?? window.pid) === window.pid) {
        return reply.target && fromUe(reply.target, reply, all)
      }
    }

    const rows = await readTree(window, { timeoutMs: 1200 }, signal)
    const hit = rows
      .filter((row) => row.label && row.rect && meaningful(row) && inside(row.rect, point))
      .sort((a, b) => {
        const size = a.rect!.width * a.rect!.height - b.rect!.width * b.rect!.height
        return size || b.depth - a.depth
      })
    // 按钮里的字和按钮同名，要按钮
    const best = hit.find((row) => row.role !== 'text' && row.label === hit[0]?.label) ?? hit[0]
    if (best) return toTarget(best, rows, window)

    const line = (await readText(window, signal)).find((item) => inside(item.rect, point))
    if (!line) return undefined
    if (line.rect.width <= SPOT_WIDTH) return fromLine(line.text, line.rect, window)
    // 一排菜单常被读成一行。名字给整行好认，位置只取指着的那一处：点整行的中间会点到别的菜单
    const spot = { ...line.rect, x: Math.round(point.x - SPOT_WIDTH / 2), width: SPOT_WIDTH }
    const target = fromLine(line.text, spot, window)
    seen.get(target.id)!.spot = true
    return target
  }

  async function track(target: SkyTarget, signal?: AbortSignal): Promise<SkyTarget | undefined> {
    if (target.source === 'ue') {
      // 断线、超时要抛出去：那是没问到，不是控件没了
      const reply = await deps.ue<UeReply>(
        'ui.track',
        { id: target.id },
        { timeoutMs: 2000, ...(signal ? { signal } : {}) }
      )
      if (reply?.ok !== true || !reply.found || !reply.visible || !reply.target) return undefined
      const all = await windows(signal)
      const next = fromUe(reply.target, reply, all)
      return exposed(next, all) ? next : { ...next, covered: true }
    }

    const all = await windows(signal)
    const window = all.find((item) => item.windowId === target.windowId)
    if (!window || window.minimized || !window.visible) return undefined

    if (target.source === 'uia') {
      const rows = await readTree(window, { timeoutMs: 1500, query: target.name }, signal)
      const same = rows
        .filter((row) => row.rect && row.role === target.role && row.label === target.name)
        .map((row) => toTarget(row, rows, window))
        .filter((next) => inside(window.bounds, centerOf(next.rect)))
      // 同名的有好几个时跟离得最近的；窗口刚拖走也不会认错，它们一起动
      const from = centerOf(target.rect)
      const distance = (next: SkyTarget): number => {
        const to = centerOf(next.rect)
        return Math.hypot(to.x - from.x, to.y - from.y)
      }
      const next = same
        .filter((item) => !target.path || item.path === target.path)
        .sort((a, b) => distance(a) - distance(b))[0]
      return next && exposed(next, all) ? { ...next, id: target.id } : undefined
    }

    const memory = seen.get(target.id)
    if (!memory) return undefined
    const before = memory.window.bounds
    // 大小变了，里面重新排过，原来的位置作废
    if (window.bounds.width !== before.width || window.bounds.height !== before.height) {
      return undefined
    }
    let next: SkyTarget = {
      ...target,
      rect: {
        ...target.rect,
        x: target.rect.x + window.bounds.x - before.x,
        y: target.rect.y + window.bounds.y - before.y
      }
    }
    if (!exposed(next, all)) return undefined
    if (target.source === 'ocr' && Date.now() - memory.checkedAt >= OCR_RECHECK_MS) {
      const center = centerOf(next.rect)
      const rects = (await readText(window, signal)).flatMap((line) => {
        const match = matchName(memory.name, line.text)
        if (match === 'exact') return [line.rect]
        return match ? sliceLine(line, memory.name).map((part) => part.rect) : []
      })
      const rect = rects.find((item) => inside(item, center))
      if (!rect) return undefined
      if (!memory.spot) next = { ...next, rect }
      memory.checkedAt = Date.now()
    }
    memory.window = window
    return next
  }

  return { windows, at, find, track }
}

/**
 * 接上真的插件、驱动、读屏和判定模型。
 *
 * `call` 没连着工程时回 undefined。第三个参数要传下去：展开、翻列表最多要 9 秒，
 * 按默认的 5 秒断掉就会退到读屏，圈得没那么准。
 */
export function electronFinder(deps: {
  call: <T>(command: string, params: object, timeoutMs?: number) => Promise<T | undefined>
  driver: SkyFinderDeps['driver']
  view: SkyFinderDeps['view']
}): SkyFinder {
  const ue: SkyFinderDeps['ue'] = async <T>(
    method: string,
    params: Record<string, unknown>,
    { timeoutMs, signal }: { timeoutMs: number; signal?: AbortSignal }
  ): Promise<T> => {
    signal?.throwIfAborted()
    const reply = deps.call<T>(method, params, timeoutMs).then((value) => {
      if (value === undefined) throw new Error('没有连着的 Godot 工程')
      return value
    })
    if (!signal) return reply
    // 用户按了停就不等编辑器答话
    let stop: () => void = () => {}
    const stopped = new Promise<never>((_, reject) => {
      stop = () => reject(signal.reason)
      signal.addEventListener('abort', stop, { once: true })
    })
    try {
      return await Promise.race([reply, stopped])
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }

  let built: Promise<SkyFinder> | undefined
  const finder = (): Promise<SkyFinder> =>
    (built ??= import('../agent-v3/tools/builtin/computer').then(({ selfIdentity }) =>
      createSkyFinder({
        self: selfIdentity(),
        driver: deps.driver,
        view: deps.view,
        ue,
        ocr: async (data, signal) =>
          (await import('../agent-v3/capabilities/computerUse/skyWindowText')).skyWindowText(
            data,
            signal
          ),
        judge: async (state, questions, options) =>
          (await import('../ai/judge')).judge(state, questions, options)
      })
    ))

  return {
    windows: async (signal) => (await finder()).windows(signal),
    at: async (point, signal) => (await finder()).at(point, signal),
    find: async (query, signal) => (await finder()).find(query, signal),
    track: async (target, signal) => (await finder()).track(target, signal)
  }
}
