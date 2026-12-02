/**
 * 操作电脑：看见并操作任意桌面程序的窗口。设计见 docs/操作电脑设计-2026-12-02.md。
 *
 * 引擎是随包的 Cua Driver（`capabilities/computerUse/driver.ts`）。工具名、说明和参数表
 * 原样取自驱动（`driverTools.json`，随固定版本导出）—— 它的工具之间互相点名，改了就对不上。
 * 盒子在外面加三件事：
 *
 *   - 按程序审批：同一个程序在一条对话里问一次，看一眼也算（截图会发出去）。
 *   - 盒子自己的窗口不许碰。这是唯一一条硬规则：模型不能替用户点「允许」。
 *   - 目标说不清的不做：屏幕绝对坐标、找不到的进程，都拒绝并说明怎么改。
 *
 * 和浏览器工具一样不进 `buildAllTools()`，在 `resolveTools` 里现造：调试接口直接 execute、
 * 不过审批门，不能让它从那条路点到用户的桌面上。
 */

import { basename } from 'node:path'

import type { AgentToolResult } from '@earendil-works/pi-agent-core'
import type { TSchema } from 'typebox'

import { toPiContent } from '../../capabilities/mcp/McpClientManager'
import { toVendorSafeSchema } from '../../capabilities/mcp/vendorSchema'
import type { DriverResult } from '../../capabilities/computerUse/driver'
import {
  HeldInputError,
  KEY_VOCABULARY,
  virtualKey,
  type HeldInput,
  type HeldInputResult,
  type MouseButton
} from '../../capabilities/computerUse/heldInput'
import driverTools from '../../capabilities/computerUse/driverTools.json'
import {
  appKey,
  collectTargets,
  launchTarget,
  resolveTargets,
  type WindowRecord
} from '../../capabilities/computerUse/targets'
import { runAbortable } from '../abortable'
import type { ToolMeta, ToolRisk, UnrealAgentTool } from '../defineTool'
import { COMPUTER_TOOL_NAMES } from '../toolNames'

/** 驱动的调用口。测试里换成假的 */
export type DriverCall = (
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal
) => Promise<DriverResult>

/** 只读的几个：不改任何东西，Ask 模式照给 */
const READ_TOOLS = new Set([
  'list_windows',
  'list_apps',
  'get_window_state',
  'zoom',
  'verify_state'
])

/** 不需要目标窗口的：列清单本身就是在找目标 */
const UNTARGETED = new Set(['list_windows', 'list_apps', 'launch_app'])

/**
 * 单步动作另成一组按需加载。驱动的说明要模型默认用 `run_steps`（一步也用它），
 * 单步工具的参数表又长，常驻在组里每轮多花上万 token。
 */
const INPUT_TOOLS = new Set([
  'click',
  'double_click',
  'right_click',
  'type_text',
  'press_key',
  'hotkey',
  'scroll',
  'set_value',
  'drag'
])

/**
 * 检索用的短说明（见 `ToolMeta.searchText`）。驱动的说明全文又长又杂，
 * 直接拿来打分会抢走浏览器、PIE 试玩这些工具的查询
 */
const SEARCH_TEXT: Record<string, string> = {
  list_windows: '列出桌面上其他程序的窗口 找窗口 pid window list desktop programs',
  list_apps: '列出已安装和正在运行的程序 installed running apps',
  get_window_state: '读其他程序窗口的控件和截图 看窗口 read desktop app window controls screenshot',
  zoom: '放大其他程序窗口截图的一块区域 zoom window region',
  verify_state: '检查其他程序窗口的状态是否符合预期 verify desktop window state',
  launch_app: '启动桌面程序 打开 exe 导出版 打包版 launch desktop program exe',
  run_steps: '在其他程序窗口里批量点击输入 一次做多步 batch actions desktop app window',
  click: '在其他程序窗口里点击 click desktop app window',
  double_click: '在其他程序窗口里双击 double click desktop app',
  right_click: '在其他程序窗口里右键 right click desktop app',
  type_text: '往其他程序的输入框里打字 type text desktop app',
  press_key: '给其他程序窗口按一个键 press key desktop app',
  hotkey: '给其他程序窗口按组合键 快捷键 hotkey desktop app',
  scroll: '滚动其他程序的窗口 scroll desktop app',
  set_value: '直接设置其他程序输入框的值 set value desktop app field',
  drag: '在其他程序窗口里拖拽 drag desktop app',
  invoke_menu: '点其他程序的菜单栏菜单项 menu bar item desktop app',
  bring_to_front: '把其他程序的窗口切到前台 bring window to front',
  kill_app: '强制结束其他程序 关掉进程 kill desktop program',
  hold_inputs: '按住按键 游戏里走路 奔跑 按住鼠标 导出版试玩 hold key game movement walk',
  mouse_move_relative: '相对移动鼠标 游戏里转视角 转镜头 mouse look turn camera game'
}

function riskOf(name: string): ToolRisk {
  if (READ_TOOLS.has(name)) return 'safe'
  if (name === 'kill_app') return 'destructive'
  return 'mutating'
}

/** 盒子自己：主进程持有它的所有窗口（含 Agent 浏览器）。开发时是 electron.exe */
export interface SelfIdentity {
  pid: number
  exe: string
}

export function selfIdentity(): SelfIdentity {
  return { pid: process.pid, exe: basename(process.execPath) }
}

/**
 * 一个会话共用的状态：窗口清单和快照 → pid。
 *
 * 快照号是驱动进程内的计数（s00000001 起），驱动重启后会重号；清单只拿来认程序，
 * 认错的后果是多问一次或拒绝一次，不会放过盒子自己 —— 盒子那条另按 pid 和程序名查。
 */
class TargetBook {
  windows: WindowRecord[] = []
  readonly snapshots = new Map<string, number>()

  constructor(private readonly call: DriverCall) {}

  async refresh(signal?: AbortSignal): Promise<void> {
    const result = await this.call('list_windows', {}, signal)
    this.remember(result.structuredContent)
  }

  /** 从任何返回里记下窗口和快照 */
  remember(structured: Record<string, unknown> | undefined): void {
    if (!structured) return
    const windows = structured.windows
    if (Array.isArray(windows)) {
      const fresh = windows.filter(
        (w): w is WindowRecord =>
          !!w && typeof w === 'object' && typeof (w as WindowRecord).pid === 'number'
      )
      const known = new Set(fresh.map((w) => w.window_id))
      this.windows = [...fresh, ...this.windows.filter((w) => !known.has(w.window_id))]
    }
    const snapshot = structured.snapshot_id
    const pid = structured.pid
    if (typeof snapshot === 'string' && typeof pid === 'number') {
      this.snapshots.set(snapshot, pid)
      const name = structured.app_name
      const windowId = Number(structured.window_id)
      if (typeof name === 'string' && !this.windows.some((w) => w.window_id === windowId)) {
        this.windows.push({
          window_id: windowId,
          pid,
          app_name: name,
          title: String(structured.window_title ?? '')
        })
      }
    }
  }
}

interface Resolution {
  apps: { key: string; label: string; pids: number[] }[]
  /** 拒绝的理由（给模型看）；undefined 表示可以做 */
  refusal?: string
}

async function resolve(
  name: string,
  args: unknown,
  book: TargetBook,
  self: SelfIdentity,
  signal?: AbortSignal
): Promise<Resolution> {
  if (name === 'launch_app') {
    const target = launchTarget(args)
    if (!target) return { apps: [] }
    if (target.key === appKey(self.exe)) {
      return { apps: [], refusal: SELF_REFUSAL }
    }
    return { apps: [{ ...target, pids: [] }] }
  }
  if (UNTARGETED.has(name)) return { apps: [] }

  const refs = collectTargets(name, args)
  let resolved = resolveTargets(refs, book.windows, book.snapshots)
  // 清单里没有（刚开的窗口、上次没列过）：现查一次再认
  if (resolved.unresolved.length) {
    await book.refresh(signal)
    resolved = resolveTargets(refs, book.windows, book.snapshots)
  }

  const touchesSelf = resolved.apps.some(
    (app) => app.pids.includes(self.pid) || app.key === appKey(self.exe)
  )
  if (touchesSelf) return { apps: resolved.apps, refusal: SELF_REFUSAL }

  if (!refs.length) {
    return {
      apps: [],
      refusal:
        'No target window. Name it with `pid` + `window_id` from `list_windows`, or with `app`.'
    }
  }
  if (resolved.unresolved.length) {
    const desktop = resolved.unresolved.some((ref) => ref.desktop)
    return {
      apps: resolved.apps,
      refusal: desktop
        ? 'Screen-absolute coordinates (`scope: "desktop"`) are not available here: they are not tied to a window, so the user cannot approve which program they reach. Target a window with `pid` + `window_id` and window-local coordinates from `get_window_state`.'
        : 'Could not match the target to a running window (the process may have exited, or the element token comes from a read this session no longer has). Call `list_windows` and `get_window_state` again, then retry with the fresh `pid`, `window_id` or token.'
    }
  }
  return { apps: resolved.apps }
}

const SELF_REFUSAL =
  "That window belongs to GDBox itself, which you cannot operate: an approval prompt there must be answered by the user, not by you. Use GDBox's own tools instead, or ask the user to do it."

/** 盒子自己的窗口不出现在清单里，免得模型去碰 */
function hideSelf(name: string, result: DriverResult, self: SelfIdentity): DriverResult {
  if (name !== 'list_windows' && name !== 'list_apps') return result
  const marker = `(pid ${self.pid})`
  return {
    ...result,
    content: result.content.map((block) =>
      block.type === 'text' && block.text
        ? {
            ...block,
            text: block.text
              .split('\n')
              .filter((line) => !line.includes(marker))
              .join('\n')
          }
        : block
    )
  }
}

function textOf(result: DriverResult): string {
  return result.content
    .filter((b) => b.type === 'text' && b.text)
    .map((b) => b.text)
    .join('\n')
}

interface DriverToolDef {
  name: string
  description: string
  inputSchema: unknown
}

export interface ComputerToolsOptions {
  call: DriverCall
  /** 截图和控件文字发往哪里（审批卡片照写）。拿不到就不写 */
  recipient?: () => string | undefined
  self?: SelfIdentity
  /**
   * 一次会动手的调用（不是只看的）开始时调，返回结束时调的函数。
   * 盒子拿它显示屏幕提示、挂 Esc 急停（见 `capabilities/computerUse/activity.ts`）
   */
  onAction?: (args: Record<string, unknown>) => () => void
  /** 按住输入和相对鼠标移动。不给就没有这两个工具 */
  heldInput?: HeldInputPort
}

/** `capabilities/computerUse/heldInput.ts` 的 `HeldInput` 里这里用到的部分 */
export type HeldInputPort = Pick<HeldInput, 'hold' | 'moveRelative'>

const TARGET_PROPS = {
  pid: { type: 'integer', description: 'Target process ID, from `list_windows`.' },
  window_id: { type: 'integer', description: 'Target window (HWND), from `list_windows`.' }
}

const HOLD_SCHEMA = {
  type: 'object',
  properties: {
    ...TARGET_PROPS,
    keys: {
      type: 'array',
      items: { type: 'string' },
      description: `Keys to hold together, e.g. ["w"] or ["w", "shift"]. Names: ${KEY_VOCABULARY}.`
    },
    buttons: {
      type: 'array',
      items: { type: 'string', enum: ['left', 'right', 'middle'] },
      description: 'Mouse buttons to hold, pressed at the current pointer position.'
    },
    duration_ms: {
      type: 'integer',
      minimum: 1,
      maximum: 5000,
      description: 'How long to hold, 1 to 5000 ms.'
    }
  },
  required: ['pid', 'window_id', 'duration_ms'],
  additionalProperties: false
}

const MOVE_SCHEMA = {
  type: 'object',
  properties: {
    ...TARGET_PROPS,
    dx: { type: 'integer', description: 'Horizontal movement in mouse counts; positive is right.' },
    dy: { type: 'integer', description: 'Vertical movement in mouse counts; positive is down.' },
    duration_ms: {
      type: 'integer',
      minimum: 0,
      maximum: 10000,
      description: 'Spread the movement over this many ms (0 to 10000). Default 0: one step.'
    }
  },
  required: ['pid', 'window_id', 'dx', 'dy'],
  additionalProperties: false
}

const HOLD_DESCRIPTION =
  'Hold keys and/or mouse buttons down in a window for a set time, then release them all. ' +
  'Use it for games and other apps that read whether a key is held each frame (walking, sprinting, holding fire): ' +
  '`press_key` is a tap too short for them to notice. ' +
  'The window is brought to the foreground first and stays there. ' +
  'Input stops early and everything is released if another window takes the foreground or the run is stopped. ' +
  'Look with `get_window_state` afterwards to see what happened.'

const MOVE_DESCRIPTION =
  'Move the mouse by a relative amount, as a physical mouse would, in a window that has captured the pointer, ' +
  'such as turning the camera in a 3D game. Games like this read movement, not position, so coordinates do not work there. ' +
  'The window is brought to the foreground first and stays there. ' +
  'How far the view turns per count depends on the game: move a little, look with `get_window_state`, then adjust.'

const INTERRUPTED: Record<NonNullable<HeldInputResult['interrupted']>, string> = {
  cancelled: 'the run was stopped',
  focus_lost: 'another window took the foreground',
  delivery_failed: 'Windows did not accept the input'
}

const FOREGROUND_REFUSAL =
  'Windows would not bring that window to the foreground, so nothing was sent. Ask the user to click the window once, then retry.'

function heldInputTools(
  port: HeldInputPort,
  options: ComputerToolsOptions,
  book: TargetBook,
  self: SelfIdentity,
  metaFor: (name: string, namespace: string) => ToolMeta
): UnrealAgentTool<never>[] {
  /** 目标窗口切到前台，再交给助手。助手按住期间一直盯着前台 */
  const run = async (
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal | undefined,
    send: (hwnd: number) => Promise<HeldInputResult>
  ): Promise<HeldInputResult> => {
    const { refusal } = await resolve(name, args, book, self, signal)
    if (refusal) throw new Error(refusal)
    const done = options.onAction?.(args)
    try {
      const front = await options.call(
        'bring_to_front',
        { pid: args.pid, window_id: args.window_id },
        signal
      )
      if (front.isError) throw new Error(`${FOREGROUND_REFUSAL}\n${textOf(front)}`)
      return await send(Number(args.window_id)).catch((error: unknown) => {
        if (error instanceof HeldInputError && error.code === 'foreground_unavailable') {
          throw new Error(FOREGROUND_REFUSAL)
        }
        throw error
      })
    } finally {
      done?.()
    }
  }

  const report = (result: HeldInputResult, what: string): AgentToolResult<unknown> => {
    if (result.releaseFailures > 0) {
      throw new Error(
        `${what}, but ${result.releaseFailures} input(s) could not be released and may still be held. Tell the user.`
      )
    }
    const ended = result.interrupted
      ? `Stopped after ${result.elapsedMs} ms because ${INTERRUPTED[result.interrupted]}`
      : `Done in ${result.elapsedMs} ms`
    return {
      content: [{ type: 'text', text: `${what}. ${ended}.` }],
      details: { result }
    }
  }

  const hold = {
    name: 'hold_inputs',
    description: HOLD_DESCRIPTION,
    parameters: toVendorSafeSchema(HOLD_SCHEMA) as TSchema,
    executionMode: 'sequential',
    execute: (_id: string, params: unknown, signal?: AbortSignal) =>
      runAbortable('hold_inputs', signal, async () => {
        const args = (params ?? {}) as Record<string, unknown>
        const names = Array.isArray(args.keys) ? args.keys.map(String) : []
        const buttons = (Array.isArray(args.buttons) ? args.buttons.map(String) : []).filter(
          (b): b is MouseButton => b === 'left' || b === 'right' || b === 'middle'
        )
        const unknown = names.filter((n) => !virtualKey(n))
        if (unknown.length) {
          throw new Error(`Unknown key name: ${unknown.join(', ')}. Names: ${KEY_VOCABULARY}.`)
        }
        if (!names.length && !buttons.length) throw new Error('Give at least one key or button.')
        const duration = Math.min(5000, Math.max(1, Math.round(Number(args.duration_ms) || 0)))
        const keys = names.map((n) => virtualKey(n)!)
        const result = await run('hold_inputs', args, signal, (hwnd) =>
          port.hold(hwnd, keys, buttons, duration, signal)
        )
        return report(
          result,
          `Held ${[...names, ...buttons.map((b) => `${b} button`)].join(' + ')}`
        )
      }),
    unrealBox: metaFor('hold_inputs', 'computer.input')
  }

  const move = {
    name: 'mouse_move_relative',
    description: MOVE_DESCRIPTION,
    parameters: toVendorSafeSchema(MOVE_SCHEMA) as TSchema,
    executionMode: 'sequential',
    execute: (_id: string, params: unknown, signal?: AbortSignal) =>
      runAbortable('mouse_move_relative', signal, async () => {
        const args = (params ?? {}) as Record<string, unknown>
        const dx = Math.round(Number(args.dx) || 0)
        const dy = Math.round(Number(args.dy) || 0)
        const duration = Math.min(10000, Math.max(0, Math.round(Number(args.duration_ms) || 0)))
        const result = await run('mouse_move_relative', args, signal, (hwnd) =>
          port.moveRelative(hwnd, dx, dy, duration, signal)
        )
        const moved = result.moved ?? { dx: 0, dy: 0 }
        return report(result, `Moved the mouse by (${moved.dx}, ${moved.dy})`)
      }),
    unrealBox: metaFor('mouse_move_relative', 'computer.input')
  }

  return [hold, move] as unknown as UnrealAgentTool<never>[]
}

export function createComputerTools(options: ComputerToolsOptions): UnrealAgentTool<never>[] {
  const self = options.self ?? selfIdentity()
  const book = new TargetBook(options.call)
  const defs = (driverTools as { tools: DriverToolDef[] }).tools

  const metaFor = (name: string, namespace: string): ToolMeta => ({
    namespace,
    risk: riskOf(name),
    ...(SEARCH_TEXT[name] ? { searchText: SEARCH_TEXT[name] } : {}),
    approvalScope: async (args) => {
      const { apps, refusal } = await resolve(name, args, book, self).catch(() => ({
        apps: [],
        refusal: 'unresolved'
      }))
      // 要拒绝的不弹卡片：execute 里会拒，问了用户也白问
      if (refusal || !apps.length) return undefined
      const recipient = options.recipient?.()
      return {
        key: `computer:${apps.map((a) => a.key).join('+')}`,
        label: apps.map((a) => a.label).join('、'),
        ...(recipient ? { recipient } : {})
      }
    }
  })

  const driverBacked = defs.map((def) => {
    const meta = metaFor(def.name, INPUT_TOOLS.has(def.name) ? 'computer.input' : 'computer')

    return {
      name: def.name,
      description: def.description,
      parameters: toVendorSafeSchema(def.inputSchema) as TSchema,
      executionMode: 'sequential',
      execute: async (
        _toolCallId: string,
        params: unknown,
        signal?: AbortSignal
      ): Promise<AgentToolResult<unknown>> =>
        runAbortable(def.name, signal, async () => {
          const args = (params ?? {}) as Record<string, unknown>
          const { refusal } = await resolve(def.name, args, book, self, signal)
          if (refusal) throw new Error(refusal)

          const done = READ_TOOLS.has(def.name) ? undefined : options.onAction?.(args)
          let raw: DriverResult
          try {
            raw = await options.call(def.name, args, signal)
          } finally {
            done?.()
          }
          book.remember(raw.structuredContent)
          if (raw.isError) throw new Error(textOf(raw) || `${def.name} failed`)
          const result = hideSelf(def.name, raw, self)
          return {
            content: await toPiContent(result.content),
            details: { tool: def.name }
          }
        }),
      unrealBox: meta
    } as unknown as UnrealAgentTool<never>
  })

  const tools = options.heldInput
    ? [...driverBacked, ...heldInputTools(options.heldInput, options, book, self, metaFor)]
    : driverBacked

  const declared = new Set<string>(COMPUTER_TOOL_NAMES)
  for (const tool of tools) {
    if (!declared.has(tool.name)) {
      throw new Error(`操作电脑工具 ${tool.name} 没有登记到 COMPUTER_TOOL_NAMES`)
    }
  }
  return tools
}
