/**
 * 一次调用碰的是哪些程序。
 *
 * 驱动的工具有好几种写法指定目标：`pid` + `window_id`、`app` 名、`window` 标题片段、
 * 上一次读窗口拿到的 `element_token`，`run_steps` 里每一步还能各写各的。审批按程序问、
 * 盒子自己的窗口不许碰，都要先把这些写法归到「哪几个进程 / 程序」上。
 *
 * 纯函数，窗口清单和快照表由调用方给。
 */

/** `list_windows` / `launch_app` 返回的窗口记录里用得到的字段 */
export interface WindowRecord {
  window_id: number
  pid: number
  app_name: string
  title: string
}

/** 参数里写出来的一个目标 */
export interface TargetRef {
  pid?: number
  windowId?: number
  app?: string
  window?: string
  token?: string
  /** `scope: "desktop"`：屏幕绝对坐标，不归任何窗口 */
  desktop?: boolean
}

/** 解析结果：落到了哪些程序上；解析不出来的单独列出 */
export interface ResolvedTargets {
  apps: { key: string; label: string; pids: number[] }[]
  unresolved: TargetRef[]
}

/** `run_steps` 里一步可以带的工具名（驱动的 `{<tool>: args}` 写法要认它们） */
const STEP_TOOLS = new Set([
  'click',
  'double_click',
  'right_click',
  'set_value',
  'type_text',
  'press_key',
  'hotkey',
  'scroll',
  'drag',
  'move_cursor'
])

const TOKEN = /^(s[0-9a-f]{8}):\d+$/

function obj(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function int(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return value
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
  return undefined
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** 一组参数（工具本身的，或者一步的）里写的目标；什么都没写返回 undefined */
function refOf(args: Record<string, unknown>): TargetRef | undefined {
  const ref: TargetRef = {}
  const pid = int(args.pid)
  const windowId = int(args.window_id)
  const app = str(args.app)
  const window = str(args.window)
  const token = str(args.element_token)
  if (pid !== undefined) ref.pid = pid
  if (windowId !== undefined) ref.windowId = windowId
  if (app) ref.app = app
  if (window) ref.window = window
  if (token) ref.token = token
  if (args.scope === 'desktop') ref.desktop = true
  // 新写法 `target: {kind: "window", pid, window_id}` / `{kind: "desktop"}`，和上面那几个字段等价
  const target = obj(args.target)
  if (target?.kind === 'desktop') ref.desktop = true
  if (target?.kind === 'window') {
    const targetPid = int(target.pid)
    const targetWindow = int(target.window_id)
    if (targetPid !== undefined) ref.pid = targetPid
    if (targetWindow !== undefined) ref.windowId = targetWindow
  }
  return Object.keys(ref).length ? ref : undefined
}

/** 一步的参数：`{tool, args}`、`{tool, ...字段}`、`{<tool>: args}` 三种写法 */
function stepArgs(step: Record<string, unknown>): Record<string, unknown> {
  const nested = obj(step.args)
  if (nested) return nested
  for (const name of STEP_TOOLS) {
    const inline = obj(step[name])
    if (inline) return inline
  }
  return step
}

/**
 * 参数里写了哪些目标。
 *
 * `run_steps` 顶上的 pid / app 是各步的默认值：某一步自己没写目标，就算落在默认值上。
 * `wait_for` / `expect` 里的 `app` / `window` 也算 —— 它们会去读那个窗口。
 */
export function collectTargets(tool: string, args: unknown): TargetRef[] {
  const top = obj(args) ?? {}
  if (tool !== 'run_steps') {
    const ref = refOf(top)
    return ref ? [ref] : []
  }

  const fallback = refOf(top)
  const refs: TargetRef[] = []
  const steps = Array.isArray(top.steps) ? top.steps : []
  for (const raw of steps) {
    const step = obj(raw)
    if (!step) continue
    const own = refOf(stepArgs(step))
    if (own) refs.push(own)
    else if (fallback) refs.push(fallback)
    for (const check of [step.wait_for, ...(Array.isArray(step.expect) ? step.expect : [])]) {
      const ref = obj(check) && refOf(obj(check)!)
      if (ref) refs.push(ref)
    }
  }
  const observe = obj(top.observe)
  const observeRef = observe && refOf(observe)
  if (observeRef) refs.push(observeRef)
  if (!refs.length && fallback) refs.push(fallback)
  return refs
}

/** 程序名做名单键：大小写、`.exe` 后缀都不算区别 */
export function appKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\.exe$/, '')
}

/**
 * 把目标归到程序上。
 *
 * - pid：在窗口清单里找它的程序名；清单里没有就解析不出来（进程可能已经退出）。
 * - element_token：靠读窗口时记下的快照 → pid。
 * - app：名字本身就是程序（驱动按名字找它最前面的窗口），同名的所有进程都算。
 * - window：标题片段，清单里标题含它的窗口各自的程序都算；一个都没有就解析不出来。
 * - desktop：不归任何窗口，解析不出来。
 */
export function resolveTargets(
  refs: TargetRef[],
  windows: WindowRecord[],
  snapshotPids: ReadonlyMap<string, number>
): ResolvedTargets {
  const apps = new Map<string, { key: string; label: string; pids: Set<number> }>()
  const unresolved: TargetRef[] = []
  const add = (label: string, pids: number[]): void => {
    const key = appKey(label)
    const entry = apps.get(key) ?? { key, label, pids: new Set<number>() }
    for (const pid of pids) entry.pids.add(pid)
    apps.set(key, entry)
  }
  const pidsOf = (name: string): number[] =>
    windows.filter((w) => appKey(w.app_name) === appKey(name)).map((w) => w.pid)
  const nameOfPid = (pid: number): string | undefined =>
    windows.find((w) => w.pid === pid)?.app_name

  for (const ref of refs) {
    if (ref.desktop && ref.pid === undefined && !ref.app && !ref.window && !ref.token) {
      unresolved.push(ref)
      continue
    }
    let pid = ref.pid
    if (pid === undefined && ref.token) {
      const snapshot = TOKEN.exec(ref.token)?.[1]
      pid = snapshot ? snapshotPids.get(snapshot) : undefined
    }
    if (pid !== undefined) {
      const name = nameOfPid(pid)
      if (name) add(name, [pid])
      else unresolved.push(ref)
      continue
    }
    if (ref.app) {
      add(ref.app, pidsOf(ref.app))
      continue
    }
    if (ref.window) {
      const needle = ref.window.toLowerCase()
      const hits = windows.filter((w) => w.title.toLowerCase().includes(needle))
      if (!hits.length) unresolved.push(ref)
      for (const hit of hits) add(hit.app_name, [hit.pid])
      continue
    }
    unresolved.push(ref)
  }

  return {
    apps: [...apps.values()].map((a) => ({ key: a.key, label: a.label, pids: [...a.pids] })),
    unresolved
  }
}

/** `launch_app` 要拉起的程序：名字、路径的文件名、包名，都没有时是默认浏览器（只给了 urls） */
export function launchTarget(args: unknown): { key: string; label: string } | undefined {
  const a = obj(args) ?? {}
  const path = str(a.path) ?? str(a.launch_path)
  const label =
    (path ? path.split(/[\\/]/).pop() : undefined) ??
    str(a.name) ??
    str(a.aumid) ??
    str(a.bundle_id)
  if (label) return { key: appKey(label), label }
  return Array.isArray(a.urls) && a.urls.length
    ? { key: 'default-browser', label: '默认浏览器' }
    : undefined
}
