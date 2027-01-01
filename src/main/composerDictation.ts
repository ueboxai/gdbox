import { BrowserWindow, ipcMain, type WebContents } from 'electron'
import { sendToAppWindows } from './appWindows'

/**
 * 语音热键在盒子自己的窗口里按下时，把字写进眼前那条对话的草稿。
 *
 * 前台窗口里有对话输入框才走这条；在别的软件里、或者停在没有输入框的页面，
 * 照旧弹 Spotlight（`spotlightManager.showForDictation`）。
 *
 * 有没有输入框由渲染层报上来（`composer-dictation:ready`）：主进程看不见页面切到了哪儿，
 * 先发过去等它回话的话，每次在别的页面按热键都要白等一个超时才弹窗。
 */
const ready = new Set<number>()

/**
 * 按住不放时，两次热键回调隔这么久以内算同一次按住。
 * 数值和理由同 `SpotlightWindowManager.HOLD_REPEAT_WINDOW_MS`：盖住系统里最慢那档首次重复延迟。
 */
const HOLD_REPEAT_WINDOW_MS = 1_100

let lastFire: { sender: number; at: number } | null = null

function setReady(sender: WebContents, isReady: boolean): void {
  const id = sender.id
  if (!isReady) {
    ready.delete(id)
    return
  }
  if (ready.has(id)) return
  ready.add(id)
  watchHidden(sender)
  sender.once('destroyed', () => ready.delete(id))
}

/** 已经盯着的窗口。输入框来来去去，同一个窗口只挂一次 */
const watched = new WeakSet<WebContents>()

/**
 * 窗口藏起来时让它收掉麦克风。
 *
 * 关主窗口、按显示/隐藏热键都只是藏起来，页面照常在跑，而且这几个窗口关了后台节流，
 * 渲染层收不到「看不见了」的通知。不管的话用户以为关掉了，麦克风还在收音、转写还在发。
 */
function watchHidden(sender: WebContents): void {
  const window = BrowserWindow.fromWebContents(sender)
  if (!window || watched.has(sender)) return
  watched.add(sender)
  const notify = (): void => {
    if (!sender.isDestroyed()) sender.send('composer-dictation:hidden')
  }
  window.on('hide', notify)
  window.on('minimize', notify)
}

/** 前台窗口接得住就把这次热键交给它，回 true；接不住回 false，由调用方弹 Spotlight */
export function dictateInComposer(): boolean {
  const window = BrowserWindow.getFocusedWindow()
  if (!window || window.isDestroyed() || !ready.has(window.webContents.id)) {
    lastFire = null
    return false
  }

  const sender = window.webContents.id
  const now = Date.now()
  const held = lastFire?.sender === sender && now - lastFire.at < HOLD_REPEAT_WINDOW_MS
  lastFire = { sender, at: now }
  // 键盘自动重复每 31 毫秒来一次，只有第一下算按下，后面的只报「还按着」
  if (held) {
    window.webContents.send('composer-dictation:hold')
    return true
  }
  // 正在朗读的窗口先停，念的话会被麦克风收进来
  sendToAppWindows('voice:dictation-started')
  window.webContents.send('composer-dictation:toggle')
  return true
}

export function registerComposerDictationIPC(): void {
  ipcMain.on('composer-dictation:ready', (event, isReady: unknown) =>
    setReady(event.sender, isReady === true)
  )
  // 收到了 keyup：这次按住结束，下一次按下不管隔多近都是新的一次
  ipcMain.on('composer-dictation:released', () => {
    lastFire = null
  })
}
