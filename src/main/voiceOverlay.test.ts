/** @vitest-environment node */
import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'

const quit = vi.fn()
const testApp = Object.assign(new EventEmitter(), { quit })
const ipc = Object.assign(new EventEmitter(), { handle: vi.fn(), removeHandler: vi.fn() })
const area = { x: 0, y: 0, width: 1920, height: 1080 }
const display = { id: 1, workArea: area }
const windows: TestWindow[] = []

class TestWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), { send: vi.fn() })
  setPosition = vi.fn((x: number, y: number) => Object.assign(this.bounds, { x, y }))
  setBounds = (bounds: typeof area): void => {
    this.bounds = { ...this.bounds, ...bounds }
  }
  getBounds = (): typeof area => this.bounds
  setIgnoreMouseEvents = vi.fn()
  setContentProtection = vi.fn()
  setAlwaysOnTop = vi.fn()
  loadFile = vi.fn()
  loadURL = vi.fn()
  isVisible = (): boolean => this.showInactive.mock.calls.length > 0
  isMinimized = (): boolean => true
  setAppDetails = vi.fn()
  restore = vi.fn()
  moveTop = vi.fn()
  isDestroyed = (): boolean => false
  showInactive = vi.fn()
  show = vi.fn()
  hide = vi.fn()
  destroy = vi.fn()

  constructor(private bounds: typeof area) {
    super()
    windows.push(this)
  }
}

/** 画面：右半边全是字，左半边是空的 */
const size = { width: 480, height: 270 }
const bitmap = new Uint8Array(size.width * size.height * 4).map((_, index) => {
  const x = (index >> 2) % size.width
  return x > size.width / 2 && x % 3 === 0 ? 220 : 40
})

vi.mock('electron', () => ({
  app: testApp,
  nativeImage: {
    createFromBuffer: () => ({
      resize: () => ({ toBitmap: () => bitmap, getSize: () => size })
    })
  },
  BrowserWindow: TestWindow,
  ipcMain: ipc,
  screen: Object.assign(new EventEmitter(), {
    getCursorScreenPoint: () => ({ x: 700, y: 450 }),
    screenToDipRect: (_window: unknown, rect: unknown) => rect,
    getDisplayMatching: () => display,
    getDisplayNearestPoint: () => display
  })
}))

const sky = {
  hear: vi.fn(),
  stop: vi.fn(),
  look: vi.fn(async () => undefined),
  looking: true,
  view: { frame: { jpeg: new Uint8Array(1), bounds: area }, marks: [] }
}
let micMode = 'open'
const openSky = vi.fn<(send: (event: unknown) => void, model?: unknown) => Promise<void>>(
  async () => undefined
)
vi.mock('./sky', () => ({ openSky }))
vi.mock('./sky/current', () => ({ closeSky: vi.fn(), currentSky: () => sky }))
vi.mock('./appSettingsManager', () => ({
  appSettingsManager: {
    getSkySettings: () => ({ micMode }),
    onSkyAccessRevoked: vi.fn(() => vi.fn())
  }
}))

it('打字和停止直接到 Sky；状态画在浮条上；别的窗口冒充不了', async () => {
  vi.stubEnv('GDBOX_VOICE_DESKTOP', '')
  vi.stubEnv('GDBOX_VOICE_SCREEN', '')
  const { installVoiceOverlay, skyShortcut } = await import('./voiceOverlay')
  const owner = new TestWindow(area)
  installVoiceOverlay(owner as unknown as BrowserWindow)
  try {
    skyShortcut(owner as unknown as BrowserWindow)
    expect(owner.webContents.send).toHaveBeenLastCalledWith('sky:launch')
    const model = { providerId: 'p', modelId: 'm' }
    await ipc.handle.mock.calls.at(-1)?.[1]({ sender: owner.webContents }, model, 'H:/A')
    expect(openSky).toHaveBeenLastCalledWith(expect.any(Function), model, 'H:/A')
    const [bar] = windows.slice(-2)
    const sender = { sender: bar.webContents }
    ipc.emit('desktop-voice:type', { sender: owner.webContents }, '冒充')
    ipc.emit('desktop-voice:type', sender, '圈出碰撞')
    expect(sky.hear.mock.calls).toEqual([['圈出碰撞']])
    ipc.emit('desktop-voice:click', sender, 'stop')
    expect(sky.stop).toHaveBeenCalledOnce()
    ipc.emit('desktop-voice:view', { sender: owner.webContents }, { listening: true, captions: [] })
    const send = openSky.mock.calls.at(-1)![0]
    send({ type: 'phase', phase: 'acting' })
    expect(bar.webContents.send).toHaveBeenLastCalledWith(
      'desktop-voice:draw',
      { listening: true, captions: [] },
      { compact: false, looking: true, phase: 'acting' }
    )
    send({ type: 'say', text: '好了' })
    expect(owner.webContents.send).toHaveBeenLastCalledWith('sky:event', {
      type: 'say',
      text: '好了'
    })
    micMode = 'hold'
    skyShortcut(owner as unknown as BrowserWindow)
    expect(owner.webContents.send).toHaveBeenLastCalledWith('desktop-voice:action', 'hold-start')
    const { appSettingsManager } = await import('./appSettingsManager')
    vi.mocked(appSettingsManager.onSkyAccessRevoked).mock.calls.at(-1)![0]()
    expect(owner.webContents.send).toHaveBeenLastCalledWith('desktop-voice:action', 'close')
  } finally {
    micMode = 'open'
    owner.emit('closed')
    vi.unstubAllEnvs()
  }
})

it('每段字各占一块空地方：后一段不挪前一段，变长不挪，没字就收起', async () => {
  vi.stubEnv('GDBOX_VOICE_DESKTOP', '')
  const { installVoiceOverlay } = await import('./voiceOverlay')
  const owner = new TestWindow(area)
  installVoiceOverlay(owner as unknown as BrowserWindow)
  try {
    await ipc.handle.mock.calls.at(-1)?.[1]({ sender: owner.webContents })
    const text = windows.at(-1)!
    const show = (
      ...sizes: { id: number; width: number; height: number }[]
    ): { id: number; x: number; y: number }[] => {
      const captions = sizes.map(({ id }) => ({ id, text: '字' }))
      ipc.emit('desktop-voice:view', { sender: owner.webContents }, { captions })
      ipc.emit('desktop-voice:caption', { sender: text.webContents }, sizes)
      return text.webContents.send.mock.calls.findLast(
        ([channel]) => channel === 'desktop-voice:place'
      )![1]
    }
    const one = { id: 1, width: 300, height: 60 }
    const [first] = show(one)
    expect(text.showInactive).toHaveBeenCalledOnce()
    expect(first.x + 300).toBeLessThanOrEqual(970)
    // 不压着鼠标
    const { x, y } = first
    expect(x > 700 || x + 300 < 700 || y > 450 || y + 60 < 450).toBe(true)
    expect(show({ ...one, width: 310 })).toEqual([first])
    const [still, second] = show(one, { ...one, id: 2 })
    expect(still).toEqual(first)
    expect(Math.abs(second.x - x) >= 300 || Math.abs(second.y - y) >= 60).toBe(true)
    // 前一段到时间消失，后一段留在原处
    expect(show({ ...one, id: 2 })).toEqual([second])
    // 整屏放不下了，才收掉最早的一段，而且不再放回来
    const huge = { id: 3, width: 1800, height: 900 }
    ipc.emit('desktop-voice:click', { sender: windows.at(-2)!.webContents }, 'fold')
    sky.view.frame.bounds = area
    const left = show({ ...one, id: 2 }, huge)
    expect(left.map((item) => item.id)).toEqual([3])
    expect(show({ ...one, id: 2 }, huge)).toEqual(left)
    show()
    expect(text.hide).toHaveBeenCalled()
  } finally {
    owner.emit('closed')
    vi.unstubAllEnvs()
  }
})

it('只允许控制条拖动，收起再展开保留位置，退出不唤起聊天窗口', async () => {
  vi.stubEnv('GDBOX_VOICE_DESKTOP', '1')
  vi.stubEnv('GDBOX_VOICE_SCREEN', '')
  const { installVoiceOverlay } = await import('./voiceOverlay')
  const owner = new TestWindow(area)
  try {
    installVoiceOverlay(owner as unknown as BrowserWindow)
    const [bar, captions] = windows.slice(-2)
    expect(bar.getBounds()).toMatchObject({ skipTaskbar: false, focusable: true, title: 'Sky' })
    expect(captions.getBounds()).toMatchObject({ skipTaskbar: true, focusable: false })
    if (process.platform === 'win32') {
      expect(bar.setAppDetails).toHaveBeenCalledWith(
        expect.objectContaining({ appId: 'com.unreal.agent.sky' })
      )
    }
    expect(captions.setIgnoreMouseEvents).toHaveBeenCalledWith(true)
    const sender = { sender: bar.webContents }
    ipc.emit('desktop-voice:drag', { sender: captions.webContents }, 25, 20)
    expect(bar.setPosition).not.toHaveBeenCalled()
    ipc.emit('desktop-voice:drag', sender, 25, 20)
    expect(bar.setPosition).toHaveBeenCalledWith(675, 430)
    const width = bar.getBounds().width
    ipc.emit('desktop-voice:click', sender, 'fold')
    expect(bar.getBounds().width).toBeLessThan(width)
    ipc.emit('desktop-voice:click', sender, 'fold')
    expect(bar.getBounds()).toMatchObject({ width, x: 675, y: 430 })
    expect(owner.webContents.send).not.toHaveBeenCalled()
    ipc.emit('desktop-voice:click', sender, 'close')
    expect(quit).toHaveBeenCalledOnce()
    expect(owner.showInactive).not.toHaveBeenCalled()
  } finally {
    owner.emit('closed')
    vi.unstubAllEnvs()
  }
  expect(ipc.listenerCount('desktop-voice:drag')).toBe(0)
})

it('盒子内启动只隐藏主窗口，退出后能从彩球再次打开', async () => {
  vi.stubEnv('GDBOX_VOICE_DESKTOP', '')
  vi.stubEnv('GDBOX_VOICE_SCREEN', '')
  quit.mockClear()
  const { installVoiceOverlay, desktopVoiceActive, desktopVoiceMuted } = await import(
    './voiceOverlay'
  )
  const owner = new TestWindow(area)
  const sender = { sender: owner.webContents }
  try {
    installVoiceOverlay(owner as unknown as BrowserWindow)
    const open = ipc.handle.mock.calls.at(-1)?.[1]
    expect((await open({ sender: {} })).success).toBe(false)
    for (let i = 0; i < 2; i++) {
      expect((await open(sender)).success).toBe(true)
      expect((await open(sender)).success).toBe(false)
      const bar = windows.at(-2)!
      expect(owner.hide).toHaveBeenCalledTimes(i * 2)
      ipc.emit('desktop-voice:view', sender, { speakingEnabled: false, captions: [] })
      expect(owner.hide).toHaveBeenCalledTimes(i * 2 + 1)
      expect(bar.showInactive).toHaveBeenCalledOnce()
      expect(desktopVoiceActive()).toBe(true)
      expect(desktopVoiceMuted()).toBe(true)
      const count = windows.length
      expect((await open(sender)).success).toBe(true)
      expect(windows).toHaveLength(count)
      expect(bar.restore).toHaveBeenCalledOnce()
      expect(bar.moveTop).toHaveBeenCalledOnce()
      expect(owner.hide).toHaveBeenCalledTimes(i * 2 + 2)
      if (i === 0) ipc.emit('desktop-voice:click', { sender: bar.webContents }, 'close')
      else bar.emit('closed')
      expect(owner.webContents.send).toHaveBeenLastCalledWith('desktop-voice:action', 'close')
      expect(owner.show).toHaveBeenCalledTimes(i + 1)
      expect(desktopVoiceActive()).toBe(false)
      expect(desktopVoiceMuted()).toBe(false)
      expect(bar.destroy).toHaveBeenCalledOnce()
      expect(ipc.listenerCount('desktop-voice:click')).toBe(0)
    }
    expect(quit).not.toHaveBeenCalled()
  } finally {
    owner.emit('closed')
    vi.unstubAllEnvs()
  }
})

it('还在打开时主窗口就重新加载，打开完的 Sky 也要关掉', async () => {
  vi.stubEnv('GDBOX_VOICE_DESKTOP', '')
  const { installVoiceOverlay, desktopVoiceActive } = await import('./voiceOverlay')
  const { closeSky } = await import('./sky/current')
  let ready = (): void => undefined
  openSky.mockImplementationOnce(() => new Promise<void>((resolve) => (ready = resolve)))
  const owner = new TestWindow(area)
  try {
    installVoiceOverlay(owner as unknown as BrowserWindow)
    const opening = ipc.handle.mock.calls.at(-1)?.[1]({ sender: owner.webContents })
    const calls = openSky.mock.calls.length
    await vi.waitFor(() => expect(openSky.mock.calls.length).toBe(calls + 1))
    owner.webContents.emit('did-finish-load')
    expect(desktopVoiceActive()).toBe(false)
    vi.mocked(closeSky).mockClear()
    ready()
    await opening
    expect(closeSky).toHaveBeenCalledOnce()
  } finally {
    owner.emit('closed')
    vi.unstubAllEnvs()
  }
})

it('主窗口先被销毁时，浮窗和监听照样清干净', async () => {
  vi.stubEnv('GDBOX_VOICE_DESKTOP', '')
  vi.stubEnv('GDBOX_VOICE_SCREEN', '')
  const { installVoiceOverlay, desktopVoiceActive } = await import('./voiceOverlay')
  const owner = new TestWindow(area)
  const sender = owner.webContents
  installVoiceOverlay(owner as unknown as BrowserWindow)
  await ipc.handle.mock.calls.at(-1)?.[1]({ sender })
  const [bar, captions] = windows.slice(-2)
  owner.isDestroyed = () => true
  Object.defineProperty(owner, 'webContents', {
    get: () => {
      throw new TypeError('Object has been destroyed')
    }
  })
  expect(() => owner.emit('closed')).not.toThrow()
  expect(desktopVoiceActive()).toBe(false)
  expect(bar.destroy).toHaveBeenCalledOnce()
  expect(captions.destroy).toHaveBeenCalledOnce()
  expect(ipc.listenerCount('desktop-voice:click')).toBe(0)
  vi.unstubAllEnvs()
})

it('等审批时把藏起来的主窗口叫回来，Sky 没开就不动', async () => {
  vi.stubEnv('GDBOX_VOICE_DESKTOP', '')
  vi.stubEnv('GDBOX_VOICE_SCREEN', '')
  const { installVoiceOverlay, showSkyOwner } = await import('./voiceOverlay')
  const owner = new TestWindow(area)
  installVoiceOverlay(owner as unknown as BrowserWindow)
  showSkyOwner()
  expect(owner.show).not.toHaveBeenCalled()
  await ipc.handle.mock.calls.at(-1)?.[1]({ sender: owner.webContents })
  showSkyOwner()
  expect(owner.show).toHaveBeenCalledOnce()
  owner.emit('closed')
  vi.unstubAllEnvs()
})
