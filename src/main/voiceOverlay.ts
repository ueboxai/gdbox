import { app, BrowserWindow, ipcMain, nativeImage, screen } from 'electron'
import { join } from 'node:path'
import skyIcon from '../../resources/icon-sky.ico?asset'
import type { SkyEvent, SkyPhase } from '../shared/sky'
import {
  HEARD_ID,
  voiceOverlayBounds,
  type CaptionSize,
  type VoiceOverlayState,
  type VoiceOverlayView
} from '../shared/voiceOverlay'
import { blankSpot } from './sky/blank'
import { closeSky, currentSky } from './sky/current'
import { HoldKey } from './sky/hotkey'
import { appSettingsManager } from './appSettingsManager'
import type { ModelBinding } from './ai/types'

let readAloud = false
let skyOwner: BrowserWindow | undefined
let recallSky: (() => void) | undefined
/** 正在打开。按住快捷键会一直触发，别开出第二个 */
let opening = false

export function desktopVoiceActive(sender?: Electron.WebContents): boolean {
  return !!skyOwner && (!sender || sender === skyOwner.webContents)
}

/** Sky 开着时的主窗口。没开回 undefined */
export function desktopVoiceOwner(): Electron.WebContents | undefined {
  return skyOwner && !skyOwner.isDestroyed() ? skyOwner.webContents : undefined
}

export function desktopVoiceMuted(): boolean {
  return desktopVoiceActive() && !readAloud
}

/** 审批卡片在主窗口里，而 Sky 开着时主窗口是藏起来的 */
export function showSkyOwner(): void {
  if (!skyOwner || skyOwner.isDestroyed()) return
  if (skyOwner.isMinimized()) skyOwner.restore()
  skyOwner.show()
}

const holdKey = new HoldKey({
  press: () => {
    const target = desktopVoiceOwner()
    const hold = appSettingsManager.getSkySettings().micMode === 'hold'
    target?.send('desktop-voice:action', hold ? 'hold-start' : 'mic')
  },
  release: () => {
    if (appSettingsManager.getSkySettings().micMode !== 'hold') return
    desktopVoiceOwner()?.send('desktop-voice:action', 'hold-end')
  }
})

/** 全局快捷键：没开就打开，开着就管麦克风 */
export function skyShortcut(main: BrowserWindow): void {
  if (desktopVoiceActive()) holdKey.fire()
  else if (!opening) main.webContents.send('sky:launch')
}

export function installVoiceOverlay(owner: BrowserWindow): void {
  if (process.env.GDBOX_VOICE_DESKTOP === '1') {
    void openVoiceOverlay(owner, true).catch(() => app.quit())
    return
  }
  ipcMain.handle(
    'desktop-voice:open',
    async (event, model?: ModelBinding, projectPath?: string) => {
      if (event.sender !== owner.webContents) return { success: false, data: null }
      if (skyOwner) {
        if (skyOwner !== owner || !recallSky) return { success: false, data: null }
        recallSky()
        return { success: true, data: null }
      }
      opening = true
      try {
        await openVoiceOverlay(owner, false, model, projectPath)
        return { success: true, data: null }
      } catch (error) {
        return {
          success: false,
          data: null,
          error: error instanceof Error ? error.message : String(error)
        }
      } finally {
        opening = false
      }
    }
  )
  owner.once('closed', () => ipcMain.removeHandler('desktop-voice:open'))
}

/** 找位置时画面缩到这么宽，一万多个位置几毫秒比完 */
const SCAN_WIDTH = 480
const EDGE_GAP = 24
/** 离鼠标、标记、浮条留点空 */
const CLEAR_GAP = 16

const toDip = (rect: Electron.Rectangle): Electron.Rectangle =>
  process.platform === 'win32' ? screen.screenToDipRect(null, rect) : rect

/** 没有画面（眼睛关着、刚打开）时当成一整块空的，只躲开别的字、标记和浮条 */
const EMPTY = { data: new Uint8Array(4), width: 1, height: 1 }

/** 眼前画面里哪儿空，这段字就放哪儿。放不下回 undefined */
function captionSpot(
  size: { width: number; height: number },
  near: Electron.Point,
  workArea: Electron.Rectangle,
  taken: Electron.Rectangle[]
): Electron.Point | undefined {
  const seen = currentSky()?.view
  const eye = seen?.frame && toDip(seen.frame.bounds)
  const frame = eye ?? workArea
  const share = (rect: Electron.Rectangle, gap = 0): Electron.Rectangle => ({
    x: (rect.x - gap - frame.x) / frame.width,
    y: (rect.y - gap - frame.y) / frame.height,
    width: (rect.width + gap * 2) / frame.width,
    height: (rect.height + gap * 2) / frame.height
  })
  const left = Math.max(frame.x, workArea.x) + EDGE_GAP
  const top = Math.max(frame.y, workArea.y) + EDGE_GAP
  const right = Math.min(frame.x + frame.width, workArea.x + workArea.width) - EDGE_GAP
  const bottom = Math.min(frame.y + frame.height, workArea.y + workArea.height) - EDGE_GAP
  const image =
    seen?.frame &&
    nativeImage.createFromBuffer(Buffer.from(seen.frame.jpeg)).resize({ width: SCAN_WIDTH })
  const cursor = { ...screen.getCursorScreenPoint(), width: 1, height: 1 }
  const spot = blankSpot(
    image ? { data: image.toBitmap(), ...image.getSize() } : EMPTY,
    { width: size.width / frame.width, height: size.height / frame.height },
    {
      near: share({ ...near, ...size }),
      within: share({ x: left, y: top, width: right - left, height: bottom - top }),
      avoid: [cursor, ...taken, ...(seen?.marks ?? []).map(toDip)].map((rect) =>
        share(rect, CLEAR_GAP)
      )
    }
  )
  return (
    spot && {
      x: Math.round(frame.x + spot.x * frame.width),
      y: Math.round(frame.y + spot.y * frame.height)
    }
  )
}

/** 少盖一像素：正好铺满一块屏的置顶窗口会被 Windows 当成全屏程序 */
const sheet = (area: Electron.Rectangle): Electron.Rectangle => ({
  x: area.x,
  y: area.y,
  width: area.width,
  height: area.height - 1
})

const touches = (a: Electron.Rectangle, b: Electron.Rectangle): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

const within = (rect: Electron.Rectangle, area: Electron.Rectangle): boolean =>
  rect.x >= area.x &&
  rect.y >= area.y &&
  rect.x + rect.width <= area.x + area.width &&
  rect.y + rect.height <= area.y + area.height

/** 只有控制条进入任务栏。字幕不截获 Godot 的鼠标和键盘。 */
async function openVoiceOverlay(
  owner: BrowserWindow,
  standalone: boolean,
  model?: ModelBinding,
  projectPath?: string
): Promise<void> {
  const point = process.env.GDBOX_VOICE_SCREEN?.split(',').map(Number)
  const display =
    point?.length === 2 && point.every(Number.isFinite)
      ? screen.getDisplayNearestPoint(screen.screenToDipPoint({ x: point[0], y: point[1] }))
      : screen.getDisplayMatching(owner.getBounds())
  const { bar } = voiceOverlayBounds(display.workArea)
  const create = (rect: typeof bar, toolbar: boolean): BrowserWindow =>
    new BrowserWindow({
      ...rect,
      frame: false,
      transparent: true,
      show: false,
      title: 'Sky',
      ...(toolbar && process.platform === 'win32' ? { icon: skyIcon } : {}),
      skipTaskbar: !toolbar,
      resizable: false,
      focusable: toolbar,
      hasShadow: false,
      thickFrame: false,
      enableLargerThanScreen: !toolbar,
      alwaysOnTop: true,
      webPreferences: {
        preload: join(__dirname, '../preload/voiceOverlay.js'),
        // 字幕要先在藏着时量好大小再显示，限速会让它晚一秒
        backgroundThrottling: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
  const controls = create(bar, true)
  const text = create(sheet(display.workArea), false)
  if (process.platform === 'win32') {
    controls.setAppDetails({ appId: 'com.unreal.agent.sky', appIconPath: skyIcon })
  }
  skyOwner = owner
  readAloud = false
  text.setIgnoreMouseEvents(true)
  // 它自己的浮条和字幕不进自己看的画面
  const hidden = !appSettingsManager.getSkySettings().showInRecording
  controls.setContentProtection(hidden)
  text.setContentProtection(hidden)
  let compact = false
  let phase: SkyPhase = 'idle'
  const positionBar = (): void => {
    if (controls.isDestroyed() || text.isDestroyed()) return
    const current = controls.getBounds()
    const area = screen.getDisplayMatching(current).workArea
    const next = voiceOverlayBounds(area, compact, current)
    if (current.x !== next.bar.x || current.y !== next.bar.y || current.width !== next.bar.width) {
      controls.setBounds(next.bar)
    }
    spreadCaptions()
  }
  const drag = (event: Electron.IpcMainEvent, x: number, y: number): void => {
    if (controls.isDestroyed() || event.sender !== controls.webContents || text.isDestroyed())
      return
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const cursor = screen.getCursorScreenPoint()
    const target = screen.getDisplayNearestPoint(cursor)
    const next = voiceOverlayBounds(target.workArea, compact, {
      x: Math.round(cursor.x - x),
      y: Math.round(cursor.y - y)
    })
    controls.setPosition(next.bar.x, next.bar.y)
    spreadCaptions()
  }
  /** 每段字放在哪。同一段变长时不挪，除非长到出了屏幕或者压到别的字 */
  const placed = new Map<number, Electron.Rectangle>()
  /** 地方不够时收掉的旧段落，不再放回来 */
  const gone = new Set<number>()
  let lastSpot: Electron.Point | undefined
  /** 字幕铺满 Sky 正看着的那块屏，没在看就跟着浮条。换了屏，原来的位置都作废 */
  const spreadCaptions = (): Electron.Rectangle => {
    const seen = currentSky()?.view.frame
    const { workArea } = screen.getDisplayMatching(seen ? toDip(seen.bounds) : controls.getBounds())
    const want = sheet(workArea)
    const now = text.getBounds()
    if (
      now.x !== want.x ||
      now.y !== want.y ||
      now.width !== want.width ||
      now.height !== want.height
    ) {
      text.setBounds(want)
      placed.clear()
      lastSpot = undefined
    }
    return workArea
  }
  const placeCaptions = (event: Electron.IpcMainEvent, sizes: CaptionSize[]): void => {
    if (event.sender !== text.webContents || text.isDestroyed() || !Array.isArray(sizes)) return
    const area = spreadCaptions()
    const shown = new Set(sizes.map((item) => item.id))
    for (const id of placed.keys()) if (!shown.has(id)) placed.delete(id)
    for (const id of gone) if (!shown.has(id)) gone.delete(id)
    for (const { id, width, height } of sizes) {
      if (gone.has(id) || !Number.isFinite(width) || !Number.isFinite(height)) continue
      const old = placed.get(id)
      placed.delete(id)
      const kept = old && { ...old, width, height }
      if (kept && within(kept, area) && ![...placed.values()].some((rect) => touches(rect, kept))) {
        placed.set(id, kept)
        continue
      }
      const near = old ?? lastSpot ?? voiceOverlayBounds(area).captions
      for (;;) {
        const taken = [controls.getBounds(), ...placed.values()]
        const spot = captionSpot({ width, height }, near, area, taken)
        // 整屏都放不下了才收掉最早的一段，给新的让地方
        const oldest = spot ? undefined : [...placed.keys()].find((other) => other > HEARD_ID)
        if (oldest !== undefined) {
          placed.delete(oldest)
          gone.add(oldest)
          continue
        }
        lastSpot = spot ?? { x: near.x, y: near.y }
        placed.set(id, { ...lastSpot, width, height })
        break
      }
    }
    text.webContents.send(
      'desktop-voice:place',
      [...placed].map(([id, rect]) => ({ id, x: rect.x - area.x, y: rect.y - area.y }))
    )
    if (placed.size && !text.isVisible()) text.showInactive()
  }
  screen.on('display-removed', positionBar)
  screen.on('display-metrics-changed', positionBar)
  let view: VoiceOverlayView | undefined
  let loaded = false
  let presented = false
  const draw = (): void => {
    if (!loaded || !view || controls.isDestroyed() || text.isDestroyed()) return
    const state: VoiceOverlayState = {
      compact,
      phase,
      looking: currentSky()?.looking ?? false
    }
    controls.webContents.send('desktop-voice:draw', view, state)
    text.webContents.send('desktop-voice:draw', view)
    if (!presented) {
      presented = true
      controls.showInactive()
      if (!standalone) owner.hide()
      recallSky = () => {
        // 用户从托盘重新打开盒子后再点彩球，把现有浮条带回当前屏幕。
        const area = screen.getDisplayMatching(owner.getBounds()).workArea
        const next = voiceOverlayBounds(area)
        compact = false
        if (controls.isMinimized()) controls.restore()
        controls.setBounds(next.bar)
        spreadCaptions()
        draw()
        owner.hide()
        controls.show()
        controls.moveTop()
      }
    }
    // 有字时由页面量好大小、找好位置再显示
    if (!view.captions.length) text.hide()
  }
  const update = (event: Electron.IpcMainEvent, data: VoiceOverlayView): void => {
    if (event.sender !== owner.webContents) return
    view = data
    readAloud = data.speakingEnabled
    draw()
  }
  const act = (event: Electron.IpcMainEvent, command: string): void => {
    if (event.sender !== controls.webContents || owner.isDestroyed()) return
    if (command === 'fold') {
      compact = !compact
      positionBar()
      draw()
      return
    }
    if (command === 'close') {
      leave()
      return
    }
    if (command === 'stop') {
      currentSky()?.stop()
      return
    }
    if (command === 'look') {
      const sky = currentSky()
      void sky?.look(!sky.looking).finally(draw)
      return
    }
    if (!['mic', 'audio'].includes(command)) return
    owner.webContents.send('desktop-voice:action', command)
  }
  const onSky = (event: SkyEvent): void => {
    if (event.type === 'phase') {
      phase = event.phase
      draw()
    } else if (!owner.isDestroyed()) owner.webContents.send('sky:event', event)
  }
  const type = (event: Electron.IpcMainEvent, text: unknown): void => {
    if (event.sender !== controls.webContents || typeof text !== 'string') return
    currentSky()?.hear(text.slice(0, 4_000))
  }
  // 任务栏右键关闭、Alt+F4 和浮条的 × 必须走同一条收尾路径。
  function leave(): void {
    if (owner.isDestroyed()) return
    owner.webContents.send('desktop-voice:action', 'close')
    dispose()
    if (standalone) app.quit()
    else owner.show()
  }
  function dispose(): void {
    offAccess()
    controls.off('closed', leave)
    closeSky()
    app.off('before-quit', dispose)
    recallSky = undefined
    owner.off('closed', dispose)
    if (!owner.isDestroyed()) owner.webContents.off('did-finish-load', reset)
    skyOwner = undefined
    ipcMain.off('desktop-voice:drag', drag)
    screen.off('display-removed', positionBar)
    screen.off('display-metrics-changed', positionBar)
    ipcMain.off('desktop-voice:view', update)
    ipcMain.off('desktop-voice:click', act)
    ipcMain.off('desktop-voice:type', type)
    ipcMain.off('desktop-voice:caption', placeCaptions)
    if (!controls.isDestroyed()) controls.destroy()
    if (!text.isDestroyed()) text.destroy()
    readAloud = false
  }
  function reset(): void {
    dispose()
    if (!owner.isDestroyed()) owner.show()
  }
  const offAccess = appSettingsManager.onSkyAccessRevoked(leave)
  ipcMain.on('desktop-voice:view', update)
  ipcMain.on('desktop-voice:drag', drag)
  ipcMain.on('desktop-voice:click', act)
  ipcMain.on('desktop-voice:type', type)
  ipcMain.on('desktop-voice:caption', placeCaptions)
  owner.once('closed', dispose)
  controls.once('closed', leave)
  app.once('before-quit', dispose)
  if (!standalone) owner.webContents.once('did-finish-load', reset)
  const load = (win: BrowserWindow, hash: string): Promise<void> => {
    const dev = process.env.ELECTRON_RENDERER_URL
    return dev
      ? win.loadURL(new URL('/voiceOverlay.html#' + hash, dev).href)
      : win.loadFile(join(__dirname, '../renderer/voiceOverlay.html'), { hash })
  }
  try {
    await Promise.all([load(controls, 'bar'), load(text, 'caption')])
    if (controls.isDestroyed() || skyOwner !== owner) return
    const { openSky } = await import('./sky')
    await openSky(onSky, model, projectPath)
    if (controls.isDestroyed() || skyOwner !== owner) {
      // 还没打开完窗口就没了：dispose 那时没东西可关，这里补上
      closeSky()
      return
    }
    loaded = true
    draw()
  } catch (error) {
    console.warn('[Desktop Voice]', error)
    dispose()
    throw error
  }
}
