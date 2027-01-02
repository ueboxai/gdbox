import type { SkyRect, SkyTarget, SkyWindow } from '../../shared/sky'
import type { DriverResult } from '../agent-v3/capabilities/computerUse/driver'
import type { SkyActResult, SkyHands, SkyTakeover } from './contracts'
import { front, inside, isBox, readWindows, topAt, GODOT_APP } from './windows'

/**
 * Sky 的手：在别的程序窗口里点、打字、按键、滚动、拖。
 *
 * 默认后台投递，不动用户的鼠标，也不抢前台；驱动说送不到（`background_unavailable`）
 * 才用前台重做这一次，做完把原来的前台窗口还回去。
 *
 * 两处实测出来的事（2026-12-28，驱动 0.71.1）：
 *
 * - **坐标**：驱动收的是窗口截图里的像素。原尺寸截图比 `window_bounds` 每边小 1 像素，
 *   不减掉这一圈就每次都偏 1 像素。
 * - **组合键**：后台投递给传统 Win32 窗口时修饰键会丢，`ctrl+a` 变成往输入框里打了个 a，
 *   而驱动照样回「已发送」。所以带修饰键的一律走前台。
 */

type Point = { x: number; y: number }

export type SkyDriverCall = (
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal
) => Promise<DriverResult>

/**
 * `ok` 只在驱动确认生效时为真。`sent` 是发出去了但没人能证实：既不能说成功，
 * 也不能直接重试（多半已经点到了，再点一次就反过来了），要看画面再定。
 */
export interface SkyHandResult extends SkyActResult {
  state: 'done' | 'sent' | 'failed'
}

/** 光标落在哪种输入框里。`line` 单行，`text` 多行（脚本编辑器、多行属性），空串是没落进输入框 */
export interface SkyField {
  kind: 'line' | 'text' | ''
  editable: boolean
  /** 那个框在屏幕上的位置 */
  rect?: SkyRect
  /** 在对话框里。在那儿回车等于点了确定 */
  dialog?: boolean
}

export interface SkyHandsDeps {
  call: SkyDriverCall
  takeover: Pick<SkyTakeover, 'expect' | 'userActive' | 'guard' | 'idle'>
  /** 盒子自己。它的窗口一律不碰 */
  self: { pid: number; exe: string }
  /** 哪些窗口不用先试后台。默认都先试 */
  foregroundFirst?: (window: SkyWindow) => boolean
  /** 问 Godot 插件这个窗口里光标在哪。没连着、插件太旧、不是连着的那个编辑器，回 undefined */
  field?: (window: SkyWindow) => Promise<SkyField | undefined>
}

/** 单独一个驱动会话：截图尺寸和假光标的设置都按会话记，不和 Agent 那边互相影响 */
const SESSION = 'sky-hands'
/** 数字框点一下要过一帧才变成输入框，多问几次 */
const FIELD_TRIES = 4
const FIELD_RETRY_MS = 100
const MODIFIERS: Record<string, string> = {
  ctrl: 'ctrl',
  control: 'ctrl',
  shift: 'shift',
  alt: 'alt',
  option: 'alt',
  win: 'win',
  windows: 'win',
  cmd: 'win',
  meta: 'win'
}
const KEYS: Record<string, string> = {
  enter: 'return',
  esc: 'escape',
  del: 'delete',
  pgup: 'pageup',
  pgdn: 'pagedown'
}

const failed = (detail: string): SkyHandResult => ({ ok: false, state: 'failed', detail })
const center = (rect: SkyRect): Point => ({
  x: Math.round(rect.x + rect.width / 2),
  y: Math.round(rect.y + rect.height / 2)
})

/** 屏幕物理像素 → 窗口截图像素。落在窗口外回 undefined */
export function toWindowPoint(
  point: Point,
  bounds: SkyRect,
  shot: { width: number; height: number }
): Point | undefined {
  // 差几个像素是截图裁掉的边框，差得多才是缩放
  const axis = (value: number, start: number, size: number, pixels: number): number => {
    const border = size - pixels
    if (border >= 0 && border <= 32) return value - start - border / 2
    return ((value - start) * pixels) / size
  }
  const x = Math.round(axis(point.x, bounds.x, bounds.width, shot.width))
  const y = Math.round(axis(point.y, bounds.y, bounds.height, shot.height))
  return x >= 0 && y >= 0 && x < shot.width && y < shot.height ? { x, y } : undefined
}

/** `ctrl+shift+s` → 修饰键和主键。写错了回 undefined */
export function parseChord(chord: string): { modifiers: string[]; key: string } | undefined {
  const parts = chord
    .trim()
    .toLowerCase()
    .split(/\s*\+\s*/)
  const last = parts.pop()
  if (!last || MODIFIERS[last]) return undefined
  const modifiers = parts.map((part) => MODIFIERS[part])
  if (modifiers.some((name) => !name)) return undefined
  return { modifiers: [...new Set(modifiers)], key: KEYS[last] ?? last }
}

const codeOf = (result: DriverResult): unknown => result.structuredContent?.code

function describe(result: DriverResult, action: string, foreground: boolean): SkyHandResult {
  const effect = String(result.structuredContent?.effect ?? '')
  const text = result.content
    .flatMap((block) => (block.type === 'text' && block.text ? [block.text] : []))
    .join(' ')
    .slice(0, 300)
  if (result.isError || effect === 'refused' || effect === 'none') {
    return failed(`没做成：${action}。${text}`)
  }
  const how = foreground ? '（切到前台做的）' : ''
  if (effect === 'confirmed')
    return { ok: true, state: 'done', detail: `${action}${how}，已生效。` }
  return {
    ok: false,
    state: 'sent',
    detail: `${action}${how}，已发出但没法确认生效。先看画面变没变，不要直接重做。`
  }
}

export function createSkyHands(deps: SkyHandsDeps): SkyHands {
  let ready: Promise<unknown> | undefined

  const isSelf = (window: Pick<SkyWindow, 'pid' | 'app'>): boolean => isBox(deps.self, window)
  const top = (list: SkyWindow[]): SkyWindow | undefined =>
    front(list).find((window) => !isSelf(window))

  const windows = async (signal?: AbortSignal): Promise<SkyWindow[]> =>
    readWindows(await deps.call('list_windows', { on_screen_only: false }, signal))

  /** 目标说了是哪个窗口就用它，没说就取那个点最上面的 */
  async function locate(
    point: Point | undefined,
    wanted: { pid?: number; windowId?: number } | undefined,
    signal?: AbortSignal
  ): Promise<{ window: SkyWindow; all: SkyWindow[] } | SkyHandResult> {
    if (wanted?.pid === deps.self.pid) return failed('这是GDBox自己的窗口，不能操作。')
    const all = await windows(signal)
    // 弹出菜单可能不在清单里，那就发给同一个程序在它底下的窗口。Godot 收不收得到还没有真机验证
    const window =
      all.find((item) => item.windowId === wanted?.windowId) ??
      top(
        all.filter(
          (item) =>
            (!wanted?.pid || item.pid === wanted.pid) && (!point || inside(item.bounds, point))
        )
      )
    if (!window) return failed('目标窗口已经不在了，重新看一眼屏幕再定。')
    if (isSelf(window)) return failed('这是GDBox自己的窗口，不能操作。')
    if (window.minimized) return failed(`「${window.title}」最小化了，先把它切到前面。`)
    return { window, all }
  }

  /** 按原尺寸截一次，驱动才知道后面的坐标是按哪张图说的 */
  async function convert(
    window: SkyWindow,
    points: Point[],
    signal?: AbortSignal
  ): Promise<Point[] | SkyHandResult> {
    const shot = await deps.call(
      'get_window_state',
      {
        pid: window.pid,
        window_id: window.windowId,
        session: SESSION,
        include_accessibility_tree: false,
        max_image_dimension: 0
      },
      signal
    )
    const info = shot.structuredContent
    const bounds = info?.window_bounds as SkyRect | undefined
    const width = Number(info?.screenshot_width)
    const height = Number(info?.screenshot_height)
    if (shot.isError || !bounds || !width || !height) return failed('读不到目标窗口，没有动手。')
    const local = points.map((point) => toWindowPoint(point, bounds, { width, height }))
    if (local.some((point) => !point)) return failed('目标位置已经不在这个窗口里，重新定位再试。')
    return local as Point[]
  }

  /**
   * 发一次动作：先后台，送不到再前台。
   * `moves` 是前台时真实鼠标会经过的点，先报备。
   */
  async function act(options: {
    action: string
    tool: string
    args: Record<string, unknown>
    window: SkyWindow
    all: SkyWindow[]
    moves?: Point[]
    foreground?: boolean
    signal?: AbortSignal
  }): Promise<SkyHandResult> {
    const { action, tool, window, all, signal } = options
    const args = {
      ...options.args,
      pid: window.pid,
      window_id: window.windowId,
      session: SESSION
    }
    // 驱动自带的假光标要飞过去才点，慢；Sky 有自己的小光标
    ready ??= deps
      .call('set_agent_cursor_enabled', { enabled: false, session: SESSION })
      .catch(() => undefined)
    await ready
    signal?.throwIfAborted()
    deps.takeover.guard(window)
    signal?.throwIfAborted()
    if (!options.foreground && !deps.foregroundFirst?.(window)) {
      const result = await deps.call(tool, { ...args, delivery_mode: 'background' }, signal)
      if (codeOf(result) !== 'background_unavailable') {
        return { ...describe(result, action, false), area: window.bounds }
      }
    }
    signal?.throwIfAborted()
    if (deps.takeover.userActive || !(await deps.takeover.idle(signal))) {
      return failed(`用户一直在用鼠标，${action}没有做。`)
    }
    signal?.throwIfAborted()
    const before = top(all)
    for (const point of options.moves ?? []) deps.takeover.expect(point)
    const result = await deps.call(tool, { ...args, delivery_mode: 'foreground' }, signal)
    if (!signal?.aborted) await giveBack(window, before, signal)
    return { ...describe(result, action, true), area: window.bounds }
  }

  /** 驱动用完前台会自己还，这里只补它没还成的。弹出了新窗口就不动，那是操作的结果 */
  async function giveBack(
    used: SkyWindow,
    before: SkyWindow | undefined,
    signal?: AbortSignal
  ): Promise<void> {
    if (!before || before.windowId === used.windowId) return
    try {
      if (top(await windows(signal))?.windowId !== used.windowId || signal?.aborted) return
      await deps.call('bring_to_front', { pid: before.pid, window_id: before.windowId }, signal)
    } catch {
      // 还不回去不影响动作本身的结果
    }
  }

  const named = (target: SkyTarget): string => `「${target.name || target.role}」`

  /** 只认包住 `point` 的那个框：点在属性名上，光标还留在之前的框里，那个不能动 */
  async function focusedField(
    window: SkyWindow,
    point: Point,
    signal?: AbortSignal
  ): Promise<SkyField | undefined> {
    let field: SkyField | undefined
    for (let tries = 0; tries < FIELD_TRIES; tries++) {
      if (tries) await new Promise((resolve) => setTimeout(resolve, FIELD_RETRY_MS))
      signal?.throwIfAborted()
      field = await deps.field?.(window)
      if (!field) break
      if (field.kind && field.rect && inside(field.rect, point)) break
      field = { kind: '', editable: false }
    }
    signal?.throwIfAborted()
    return field
  }

  /**
   * 填 Godot 的输入框：点进去，全选换掉原值，回车确认。对话框里的不按回车，那会直接确定。
   *
   * 全选之前一定要问清楚光标落在哪：在脚本编辑器里全选会抹掉整个脚本，点在属性名上时
   * 光标还留在原来的地方。多行文本只插在光标处；问不出来就不打字，让模型看着画面自己来。
   */
  async function fill(
    text: string,
    target: SkyTarget,
    spot: { screen: Point; local: Point },
    found: { window: SkyWindow; all: SkyWindow[] },
    signal?: AbortSignal
  ): Promise<SkyHandResult> {
    const name = named(target)
    const send = (
      action: string,
      tool: string,
      args: Record<string, unknown>,
      more: { moves?: Point[]; foreground?: boolean } = {}
    ): Promise<SkyHandResult> => act({ action, tool, args, ...found, ...more, signal })

    const clicked = await send(`点了${name}`, 'click', { ...spot.local }, { moves: [spot.screen] })
    if (clicked.state === 'failed') return clicked
    const field = await focusedField(found.window, spot.screen, signal)
    if (!field) {
      return failed(
        `点了${name}，但问不到它是单行输入框还是多行文本，没有输入。先 focus 这个窗口：` +
          '单行的 press ctrl+a，再 type（不写 into），再 press enter；多行的直接 type，插在光标处。'
      )
    }
    if (!field.kind) {
      return failed(`点了${name}，光标没有落进输入框，没有输入。要指输入框本身，不是旁边的名称。`)
    }
    if (!field.editable) return failed(`${name}是只读的，没有输入。`)
    const wrote = `输入了 ${text.length} 个字到${name}`
    if (field.kind === 'text') {
      return send(`${wrote}，插在光标处，原来的内容没有动`, 'type_text', { text })
    }
    const selected = await send(
      `选中了${name}原来的值`,
      'hotkey',
      { keys: ['ctrl', 'a'] },
      { foreground: true }
    )
    if (selected.state === 'failed') return failed(`${selected.detail}文字没有输入。`)
    const typed = text
      ? await send(wrote, 'type_text', { text })
      : await send(`清空了${name}`, 'press_key', { key: 'delete' })
    if (typed.state === 'failed' || field.dialog) return typed
    const confirmed = await send(`${wrote}，换掉了原来的值，按了回车`, 'press_key', {
      key: 'return'
    })
    return confirmed.state === 'failed'
      ? failed(`${wrote}，但回车没有按下去，还没确认。`)
      : confirmed
  }

  return {
    async click(target, options = {}, signal) {
      const point = center(target.rect)
      const found = await locate(point, target, signal)
      if ('state' in found) return found
      const local = await convert(found.window, [point], signal)
      if ('state' in local) return local
      const count = options.count ?? 1
      const verb = options.button === 'right' ? '右键点了' : count === 2 ? '双击了' : '点了'
      return act({
        action: verb + named(target),
        tool: 'click',
        args: {
          ...local[0],
          ...(options.button === 'right' ? { button: 'right' } : {}),
          ...(count > 1 ? { count } : {})
        },
        ...found,
        moves: [point],
        signal
      })
    },

    async type(text, target, signal) {
      const point = target && center(target.rect)
      const found = await locate(point, target, signal)
      if ('state' in found) return found
      const local = point && (await convert(found.window, [point], signal))
      if (local && 'state' in local) return local
      if (target && point && local && GODOT_APP.test(found.window.app)) {
        return fill(text, target, { screen: point, local: local[0] }, found, signal)
      }
      return act({
        // 内容不写进结果：可能是密码，结果会进日志和模型上下文
        action: `输入了 ${text.length} 个字${target ? `到${named(target)}` : ''}`,
        tool: 'type_text',
        args: { text, ...(local ? local[0] : {}) },
        ...found,
        ...(point ? { moves: [point] } : {}),
        signal
      })
    },

    async press(chord, window, signal) {
      const keys = parseChord(chord)
      if (!keys) return failed(`看不懂按键「${chord}」。`)
      const found = await locate(undefined, window, signal)
      if ('state' in found) return found
      const combo = keys.modifiers.length > 0
      return act({
        action: `按了 ${chord}`,
        tool: combo ? 'hotkey' : 'press_key',
        args: combo ? { keys: [...keys.modifiers, keys.key] } : { key: keys.key },
        ...found,
        foreground: combo,
        signal
      })
    },

    async scroll(window, amount, signal) {
      const found = await locate(undefined, window, signal)
      if ('state' in found) return found
      const point = center(found.window.bounds)
      const local = await convert(found.window, [point], signal)
      if ('state' in local) return local
      const whole = Number.isInteger(amount.pages) && amount.pages > 0
      return act({
        action: `滚动了${found.window.title ? `「${found.window.title}」` : '窗口'}`,
        tool: 'scroll',
        args: {
          ...local[0],
          direction: amount.direction,
          by: whole ? 'page' : 'line',
          amount: Math.max(1, Math.min(50, Math.round(whole ? amount.pages : amount.pages * 10)))
        },
        ...found,
        moves: [point],
        signal
      })
    },

    async drag(from, to, signal) {
      const points = [center(from.rect), center(to.rect)]
      const found = await locate(points[0], undefined, signal)
      if ('state' in found) return found
      const local = await convert(found.window, points, signal)
      if ('state' in local) return local
      return act({
        action: '拖了一下',
        tool: 'drag',
        args: { from_x: local[0].x, from_y: local[0].y, to_x: local[1].x, to_y: local[1].y },
        ...found,
        moves: points,
        signal
      })
    },

    async focus(window, signal) {
      if (isSelf(window)) return failed('这是GDBox自己的窗口，不能操作。')
      if (deps.takeover.userActive || !(await deps.takeover.idle(signal))) {
        return failed('用户一直在用鼠标，没有切换窗口。')
      }
      signal?.throwIfAborted()
      const result = await deps.call(
        'bring_to_front',
        { pid: window.pid, window_id: window.windowId },
        signal
      )
      // 以系统此刻的窗口顺序为准。驱动说成了不算数；说没成的，窗口也常常已经在最前面，
      // 只是系统没把键盘交给它
      const all = await windows(signal)
      const placed = all.find((item) => item.windowId === window.windowId) ?? window
      const now = topAt(all, center(placed.bounds))
      return now?.windowId === window.windowId
        ? ({
            ok: true,
            state: 'done',
            detail: `「${window.title}」已经在最前面。`
          } as SkyHandResult)
        : result.isError
          ? describe(result, `切到「${window.title}」`, false)
          : failed(`没能把「${window.title}」切到最前面，现在前面是「${now?.title ?? '未知'}」。`)
    }
  }
}
