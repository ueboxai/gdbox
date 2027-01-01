import { globalShortcut, screen } from 'electron'
import { mt } from '../i18n'
import type { SkyEvent, SkySettings, SkyWindow } from '../../shared/sky'
import { appSettingsManager } from '../appSettingsManager'
import type { ModelBinding } from '../ai/types'
import type { SkyHands, SkyPen } from './contracts'
import { closeSky, setCurrentSky, skyStore, skyVoice } from './current'
import { electronEye } from './eye'
import { electronFinder, type SkyFinderDeps } from './finder'
import { createSkyHands, parseChord, type SkyField } from './hands'
import { ScreenPen } from './pen'
import { SkySession } from './session'
import { electronTakeover } from './takeover'
import { SkyMind } from './think'
import { SkyTools } from './tools'
import { editorWindowList, topAt, GODOT_APP } from './windows'

/**
 * 建一个 Sky：把眼、手、笔、模型接到真的屏幕和 Godot 上。牵扯的东西多，打开时才加载；
 * 「现在开着的是哪个」在 `current.ts`。
 */

/** 正在问的那次。同时来问的共用一份 */
interface Asking {
  connection: string
  pid: Promise<number | undefined>
}

export async function openSky(
  send: (event: SkyEvent) => void,
  model?: ModelBinding,
  projectPath?: string
): Promise<void> {
  const requireAccess = (): void => {
    if (!appSettingsManager.getAgentComputerUseEnabled())
      throw new Error(mt('sky.computerDisabled'))
  }
  requireAccess()
  closeSky()
  const settings: SkySettings = appSettingsManager.getSkySettings()
  const { callDriver } = await import('../agent-v3/capabilities/computerUse')
  const { selfIdentity } = await import('../agent-v3/tools/builtin/computer')
  const tools = new SkyTools(projectPath)
  const editorOnly = settings.scope === 'editor'
  let editor: SkyWindow | undefined
  let editorProcess: { connection: string; pid: number } | undefined
  let asking: Asking | undefined
  const boundPid = (): number | undefined =>
    editorProcess && tools.target()?.connectionId === editorProcess.connection
      ? editorProcess.pid
      : undefined
  /** 编辑器重连后是新的进程，要重新问。眼睛关着时没有别人来问，所以动手之前也走这里 */
  const bindEditor = async (): Promise<number | undefined> => {
    const connection = tools.target()?.connectionId
    if (!connection) return undefined
    if (editorProcess?.connection !== connection) {
      if (asking?.connection !== connection) {
        const mine: Asking = {
          connection,
          pid: tools
            .call<{ pid?: number }>('ui.process', {}, 1500, true)
            .then((info) => info?.pid)
            .catch(() => undefined)
            .finally(() => {
              if (asking === mine) asking = undefined
            })
        }
        asking = mine
      }
      const pid = await asking.pid
      if (pid) editorProcess = { connection, pid }
    }
    return boundPid()
  }
  /** 能碰哪些窗口。「仅编辑器」按进程认：编辑器自己弹出来的对话框也是它的 */
  const reach: SkyFinderDeps['driver'] = async (command, args, signal) => {
    requireAccess()
    signal?.throwIfAborted()
    if (!editorOnly) return callDriver(command, args, signal)
    await bindEditor()
    signal?.throwIfAborted()
    if (command === 'list_windows') {
      const result = await callDriver(command, args, signal)
      return editorWindowList(result, boundPid(), selfIdentity())
    }
    if (args.pid !== undefined && args.pid !== boundPid()) {
      throw new Error('当前仅允许访问绑定的Godot 编辑器')
    }
    return callDriver(command, args, signal)
  }
  const driver: SkyFinderDeps['driver'] = async (command, args, signal) => {
    if (command !== 'get_window_state' || args.include_screenshot === false) {
      return reach(command, args, signal)
    }
    const viewing = eye.viewSignal
    if (!viewing) throw new Error('当前不允许查看这个窗口')
    return reach(command, args, signal ? AbortSignal.any([signal, viewing]) : viewing)
  }
  /** 手只用截图对坐标，图不带出来，所以眼睛关着也能点 */
  const handsDriver: SkyFinderDeps['driver'] = async (command, args, signal) => {
    const result = await reach(command, args, signal)
    if (command !== 'get_window_state') return result
    const { window_bounds, screenshot_width, screenshot_height } = result.structuredContent ?? {}
    return {
      content: [],
      ...(result.isError ? { isError: true } : {}),
      structuredContent: { window_bounds, screenshot_width, screenshot_height }
    }
  }
  const finder = electronFinder({
    // GDBox Link 不报编辑器控件的位置，Godot 当普通窗口处理：系统无障碍接口 → 读字 → 看图
    call: async <T>() => ({ code: 404 }) as T,
    driver,
    view: (window) => {
      if (!appSettingsManager.getAgentComputerUseEnabled() || !eye.viewSignal) return undefined
      if (!editorOnly) return { signal: eye.viewSignal }
      if (window.pid !== boundPid()) return undefined
      // 眼睛只拍编辑器主窗口，它的对话框要另外截
      if (editor?.windowId !== window.windowId) return { signal: eye.viewSignal }
      const frame = eye.latest()
      return frame && { signal: eye.viewSignal, frame }
    }
  })
  const selectEditor = async (): Promise<SkyWindow | undefined> => {
    const target = tools.target()
    if (!target) {
      editor = undefined
      return undefined
    }
    const connection = target.connectionId
    const pid = await bindEditor()
    if (!pid) return undefined
    const all = await finder.windows()
    if (tools.target()?.connectionId !== connection) return undefined
    editor = all
      .filter((win) => win.pid === pid && GODOT_APP.test(win.app) && win.visible && !win.minimized)
      .sort((a, b) => b.bounds.width * b.bounds.height - a.bounds.width * a.bounds.height)[0]
    return editor
  }
  const eye = await electronEye(editorOnly ? selectEditor : undefined)
  const takeover = await electronTakeover(
    // 弹出来的菜单、对话框是另一个窗口，同一个程序的都算
    async (point, window) => topAt(await finder.windows(), point)?.pid === window.pid
  )
  const screenPen = new ScreenPen({
    track: async (target) => {
      const now = await finder.track(target)
      // 被别的窗口挡住了，标记不能浮在别人的窗口上
      return now?.covered ? undefined : now
    },
    contentProtection: !settings.showInRecording
  })

  // Sky 干活时 Esc 就是停。平时不占着，别的程序的 Esc 照常用
  let armed = false
  let pressingEscape = false
  const arm = (on: boolean): void => {
    if (armed === on || (on && pressingEscape)) return
    if (on) armed = globalShortcut.register('Escape', () => session.stop())
    else {
      globalShortcut.unregister('Escape')
      armed = false
    }
  }
  const driverHands = createSkyHands({
    call: handsDriver,
    takeover,
    self: selfIdentity(),
    field: async (window) => {
      const reply = await tools
        .call<SkyField & { pid?: number }>('ui.focused', { hwnd: window.windowId }, 1500, true)
        .catch(() => undefined)
      // 可能同时开着两个编辑器，只有连着的那个答得上
      return reply?.pid === window.pid ? reply : undefined
    }
  })
  const hands: SkyHands = {
    ...driverHands,
    press: async (chord, window, signal) => {
      // 它自己按的 Esc 不能把自己叫停
      const own = parseChord(chord)?.key === 'escape' && armed
      if (own) {
        pressingEscape = true
        arm(false)
      }
      try {
        return await driverHands.press(chord, window, signal)
      } finally {
        if (own) {
          pressingEscape = false
          arm(session.needsEscape)
        }
      }
    }
  }

  const mind = new SkyMind(() => session.system(), skyStore().mind)
  requireAccess()
  const session: SkySession = new SkySession(
    {
      eye,
      finder,
      pen: settings.speed === 'fast' ? quickPen(screenPen) : screenPen,
      hands,
      takeover,
      mind,
      tools,
      store: skyStore()
    },
    {
      send,
      armStop: arm,
      speak: (text) => skyVoice().speak(text),
      hush: () => skyVoice().hush(),
      running: () => skyVoice().running(),
      speaking: () => skyVoice().speaking(),
      pointer: () => {
        const point = screen.getCursorScreenPoint()
        return process.platform === 'win32' ? screen.dipToScreenPoint(point) : point
      }
    }
  )
  const close = (): void => {
    arm(false)
    session.close()
    screenPen.dispose()
  }
  setCurrentSky({ session, close })
  try {
    await Promise.all([
      session.open({
        model,
        ...(settings.lookModel ? { lookModel: settings.lookModel } : {}),
        disabledTools: appSettingsManager.getSettings().agentDisabledTools
      }),
      screenPen.prepare()
    ])
  } catch (error) {
    closeSky()
    throw error
  }
}

/** 小光标照样飞过去，只是不等它飞到 */
function quickPen(pen: ScreenPen): SkyPen {
  return {
    draw: (ink, target) => pen.draw(ink, target),
    erase: (id) => pen.erase(id),
    clear: () => pen.clear(),
    fly: async (rect, label) => {
      void pen.fly(rect, label).catch(() => undefined)
    },
    hideCursor: () => pen.hideCursor(),
    list: () => pen.list()
  }
}
