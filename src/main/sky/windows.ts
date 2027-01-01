import type { SkyRect, SkyWindow } from '../../shared/sky'
import type { DriverResult } from '../agent-v3/capabilities/computerUse/driver'

/** 桌面上的窗口：读清单、谁在最前面、某个点上露着的是谁 */

type Point = { x: number; y: number }

export const GODOT_APP = /^Godot/i
/** 铺满全屏的透明层，在最上面但什么也没挡住。最后一个是驱动自己的 */
const OVERLAY = /^(NVIDIA Overlay|TextInputHost|cua-driver)/i
/** 比这还矮的是输入法状态条、提示条，不是用户在用的窗口 */
const MIN_HEIGHT = 64

export const exeName = (name: string): string => name.toLowerCase().replace(/\.exe$/, '')

export const inside = (rect: SkyRect, point: Point): boolean =>
  point.x >= rect.x &&
  point.y >= rect.y &&
  point.x < rect.x + rect.width &&
  point.y < rect.y + rect.height

export const centerOf = (rect: SkyRect): Point => ({
  x: rect.x + rect.width / 2,
  y: rect.y + rect.height / 2
})

/** 盒子自己的窗口。开发时盒子叫 electron.exe，别的程序也可能叫这个名字，那就只认 pid */
export const isBox = (
  self: { pid: number; exe: string },
  window: Pick<SkyWindow, 'pid' | 'app'>
): boolean =>
  window.pid === self.pid ||
  (exeName(self.exe) !== 'electron' && exeName(window.app) === exeName(self.exe))

/** 仅编辑器模式下，其他窗口只用于本地遮挡判断。驱动的文本副本也不能带出去。 */
export function editorWindowList(
  result: DriverResult,
  pid: number | undefined,
  self: { pid: number; exe: string }
): DriverResult {
  const rows = result.structuredContent?.windows
  if (result.isError || !Array.isArray(rows)) return { content: [], isError: true }
  const windows = rows.flatMap((row) => {
    if (typeof row?.pid !== 'number') return []
    const app = String(row.app_name ?? '')
    if (pid === row.pid && GODOT_APP.test(app)) return [row]
    if (OVERLAY.test(app) || row.minimized) return []
    return [
      {
        pid: row.pid,
        window_id: row.window_id,
        bounds: row.bounds,
        is_on_screen: row.is_on_screen,
        z_index: row.z_index,
        app_name: isBox(self, { pid: row.pid, app }) ? app : ''
      }
    ]
  })
  return { content: [], structuredContent: { windows } }
}

export function readWindows(result: DriverResult): SkyWindow[] {
  const rows = result.structuredContent?.windows
  if (result.isError || !Array.isArray(rows)) throw new Error('读不到桌面上的窗口')
  return rows.flatMap((row): SkyWindow[] => {
    const bounds = row?.bounds
    if (typeof row?.pid !== 'number' || typeof row.window_id !== 'number' || !bounds) return []
    return [
      {
        pid: row.pid,
        windowId: row.window_id,
        app: String(row.app_name ?? ''),
        title: String(row.title ?? ''),
        bounds,
        minimized: row.minimized === true,
        visible: row.is_on_screen === true,
        z: typeof row.z_index === 'number' ? row.z_index : null
      }
    ]
  })
}

const isApp = (window: SkyWindow): boolean =>
  !OVERLAY.test(window.app) && (window.minimized || window.bounds.height >= MIN_HEIGHT)

/** 露在桌面上的窗口，最前面的排第一 */
export const front = (list: SkyWindow[]): SkyWindow[] =>
  list
    .filter((window) => window.visible && !window.minimized && isApp(window))
    .sort((a, b) => (b.z ?? -1) - (a.z ?? -1))

/** 说给模型听的窗口：露着的在前，最小化的在后 */
export const listed = (list: SkyWindow[]): SkyWindow[] =>
  [...front(list), ...list.filter((window) => window.minimized && isApp(window))].filter(
    (window) => window.title || window.app
  )

/** 这个点上露在最前面的窗口 */
export const topAt = (list: SkyWindow[], point: Point): SkyWindow | undefined =>
  front(list).find((window) => inside(window.bounds, point))

/** 每边取这么多个点，看窗口有没有露出来的地方 */
const PROBES = 8

/** 露着哪怕一块的窗口，最前面的排第一。被前面的窗口整个盖住的，用户看不见，不算 */
export const showing = (list: SkyWindow[]): SkyWindow[] =>
  front(list).filter((window) => {
    // 前后顺序系统没给，说不出谁盖着谁
    if (window.z === null) return true
    const { x, y, width, height } = window.bounds
    return Array.from({ length: PROBES * PROBES }, (_, at) => ({
      x: x + (((at % PROBES) + 0.5) / PROBES) * width,
      y: y + ((Math.floor(at / PROBES) + 0.5) / PROBES) * height
    })).some((point) => topAt(list, point) === window)
  })
