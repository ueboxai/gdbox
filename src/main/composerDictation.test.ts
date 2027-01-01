/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** 语音热键该交给前台的对话输入框，还是弹 Spotlight；以及按住不放只算一次 */

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => void>()
const broadcast = vi.hoisted(() => vi.fn())
let focused: ReturnType<typeof fakeWindow> | null = null
const windows: Array<ReturnType<typeof fakeWindow>> = []

function fakeWindow(id: number): {
  isDestroyed: () => boolean
  on: (e: string, cb: () => void) => void
  emit: (e: string) => void
  webContents: {
    id: number
    send: ReturnType<typeof vi.fn>
    isDestroyed: () => boolean
    once: (e: string, cb: () => void) => void
    destroy: () => void
  }
} {
  const destroyed: Array<() => void> = []
  const listeners: Array<[string, () => void]> = []
  const window = {
    isDestroyed: () => false,
    on: (event: string, cb: () => void) => void listeners.push([event, cb]),
    emit: (event: string) => listeners.forEach(([name, cb]) => name === event && cb()),
    webContents: {
      id,
      send: vi.fn(),
      isDestroyed: () => false,
      once: (_event: string, cb: () => void) => void destroyed.push(cb),
      destroy: () => destroyed.forEach((cb) => cb())
    }
  }
  windows.push(window)
  return window
}

vi.mock('electron', () => ({
  BrowserWindow: {
    getFocusedWindow: () => focused,
    fromWebContents: (sender: unknown) => windows.find((item) => item.webContents === sender)
  },
  ipcMain: {
    on: (channel: string, handler: (event: unknown, ...args: unknown[]) => void) =>
      handlers.set(channel, handler)
  }
}))
vi.mock('./appWindows', () => ({ sendToAppWindows: broadcast }))

const ready = (window: ReturnType<typeof fakeWindow>, value: boolean): void =>
  handlers.get('composer-dictation:ready')?.({ sender: window.webContents }, value)

describe('dictateInComposer', () => {
  let dictateInComposer: () => boolean

  beforeEach(async () => {
    vi.resetModules()
    vi.useFakeTimers()
    handlers.clear()
    broadcast.mockClear()
    const module = await import('./composerDictation')
    module.registerComposerDictationIPC()
    dictateInComposer = module.dictateInComposer
  })

  it('没有前台窗口、或前台窗口没有输入框：不接，由 Spotlight 来', () => {
    focused = null
    expect(dictateInComposer()).toBe(false)

    const window = fakeWindow(1)
    focused = window
    expect(dictateInComposer()).toBe(false)

    ready(window, true)
    ready(window, false)
    expect(dictateInComposer()).toBe(false)
    expect(window.webContents.send).not.toHaveBeenCalled()
  })

  it('窗口销毁后不再认它', () => {
    const window = fakeWindow(1)
    focused = window
    ready(window, true)
    window.webContents.destroy()
    expect(dictateInComposer()).toBe(false)
  })

  it('窗口藏起来、最小化都通知它收麦克风，输入框来来去去也只通知一次', () => {
    const window = fakeWindow(1)
    ready(window, true)
    ready(window, false)
    ready(window, true)
    window.emit('hide')
    expect(window.webContents.send.mock.calls).toEqual([['composer-dictation:hidden']])
    window.emit('minimize')
    expect(window.webContents.send).toHaveBeenCalledTimes(2)
  })

  it('按住不放只切换一次，后面的都报「还按着」；松手后马上再按算新的一次', () => {
    const window = fakeWindow(1)
    focused = window
    ready(window, true)

    expect(dictateInComposer()).toBe(true)
    for (let i = 0; i < 5; i += 1) {
      vi.advanceTimersByTime(31)
      expect(dictateInComposer()).toBe(true)
    }
    const channels = (): unknown[] => window.webContents.send.mock.calls.map((c) => c[0])
    expect(channels().filter((c) => c === 'composer-dictation:toggle')).toHaveLength(1)
    expect(channels().filter((c) => c === 'composer-dictation:hold')).toHaveLength(5)
    expect(broadcast).toHaveBeenCalledTimes(1)

    handlers.get('composer-dictation:released')?.({})
    vi.advanceTimersByTime(50)
    dictateInComposer()
    expect(channels().filter((c) => c === 'composer-dictation:toggle')).toHaveLength(2)
  })
})
