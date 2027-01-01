/** @vitest-environment node */
import { expect, it, vi } from 'vitest'
import type { BrainMessage } from './brain'
import type { SkyWindow } from '../../shared/sky'

const enabled = vi.fn(() => false)
let scope: 'screen' | 'editor' = 'editor'
let connection: string | undefined
const prompts: string[] = []
let script = 'done'
let escape: (() => void) | undefined
const callDriver = vi.fn()
const callEditor = vi.fn(async (command: string) =>
  command === 'ui.process' ? { pid: 10 } : undefined
)
vi.mock('electron', () => ({
  app: { getPath: () => '' },
  globalShortcut: {
    register: (key: string, callback: () => void) => {
      if (key === 'Escape') escape = callback
      return true
    },
    unregister: (key: string) => {
      if (key === 'Escape') escape = undefined
    }
  },
  screen: { getCursorScreenPoint: () => ({ x: 20, y: 20 }), dipToScreenPoint: (p: unknown) => p }
}))
vi.mock('../appSettingsManager', () => ({
  appSettingsManager: {
    getAgentComputerUseEnabled: enabled,
    getSkySettings: () => ({ scope }),
    getSettings: () => ({ agentDisabledTools: [] })
  }
}))
vi.mock('../i18n', () => ({ mt: (key: string) => key }))
vi.mock('../agent-v3/capabilities/computerUse', () => ({ callDriver }))
vi.mock('../agent-v3/tools/builtin/computer', () => ({
  selfIdentity: () => ({ pid: 1, exe: 'electron.exe' })
}))
vi.mock('../ai/judge', () => ({ confidentBox: vi.fn() }))
vi.mock('./store', () => ({
  SkyStore: class {
    memoryFor = async (): Promise<string> => ''
    listRoutines = async (): Promise<never[]> => []
  }
}))
vi.mock('./tools', () => ({
  SkyTools: class {
    load = vi.fn()
    target = (): { connectionId: string } | undefined =>
      connection ? { connectionId: connection } : undefined
    call = callEditor
    focus = async (): Promise<string> => ''
  }
}))
vi.mock('./think', () => ({
  SkyMind: class {
    open = vi.fn()
    async *think({ messages }: { messages: BrainMessage[] }): AsyncIterable<string> {
      prompts.push(messages.at(-1)!.text)
      yield script
    }
  }
}))
vi.mock('./pen', () => ({
  ScreenPen: class {
    prepare = vi.fn()
    hideCursor = vi.fn()
    clear = vi.fn()
    fly = vi.fn()
    dispose = vi.fn()
  }
}))
vi.mock('./eye', () => ({
  electronEye: vi.fn(async (select?: () => Promise<SkyWindow | undefined>) => ({
    start: async () => select?.(),
    latest: () => undefined,
    settle: async () => ({ changed: false, blind: true }),
    stop: vi.fn()
  }))
}))
vi.mock('./takeover', () => ({
  electronTakeover: vi.fn(async () => ({
    onTake: () => vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    guard: vi.fn(),
    idle: async () => true
  }))
}))

it('电脑权限关闭时主进程拒绝启动，不创建截屏或输入监听', async () => {
  const { openSky } = await import('./index')
  const { electronEye } = await import('./eye')
  const { electronTakeover } = await import('./takeover')
  await expect(openSky(vi.fn())).rejects.toThrow('sky.computerDisabled')
  expect(electronEye).not.toHaveBeenCalled()
  expect(electronTakeover).not.toHaveBeenCalled()
})

it('Sky 开始演示后回到空闲，Esc 仍能取消采集并释放快捷键', async () => {
  const { openSky } = await import('./index')
  const { currentSky, closeSky } = await import('./current')
  enabled.mockReturnValue(true)
  script = 'routine record "布光"\ndone'
  const send = vi.fn()
  try {
    await openSky(send)
    await currentSky()!.brain.hear('看我演示布光')
    expect(currentSky()!.needsEscape).toBe(true)
    expect(escape).toBeDefined()
    escape?.()
    expect(send).toHaveBeenCalledWith({ type: 'stop-tasks' })
    expect(currentSky()!.needsEscape).toBe(false)
    expect(escape).toBeUndefined()
  } finally {
    closeSky()
    enabled.mockReturnValue(false)
    script = 'done'
    callDriver.mockClear()
    callEditor.mockClear()
    prompts.length = 0
  }
})

it.each(['editor', 'screen'] as const)('%s 模式下只把授权窗口交给模型', async (mode) => {
  const { openSky } = await import('./index')
  const { currentSky, closeSky } = await import('./current')
  enabled.mockReturnValue(true)
  scope = mode
  connection = 'A'
  const editor = {
    pid: 10,
    window_id: 1,
    app_name: 'Godot.exe',
    title: '绑定工程',
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    is_on_screen: true,
    z_index: 1
  }
  const windows = [
    editor,
    { ...editor, pid: 20, window_id: 2, title: '其他工程', minimized: true },
    { ...editor, pid: 30, window_id: 3, app_name: 'Notes.exe', title: '私人便笺', z_index: 3 }
  ]
  callDriver.mockImplementation(async (command: string) =>
    command === 'list_windows' ? { structuredContent: { windows }, content: [] } : { content: [] }
  )
  try {
    await openSky(vi.fn())
    const brain = currentSky()!.brain
    await brain.hear('有哪些窗口')
    expect(prompts.at(-1)).toContain('绑定工程')
    if (mode === 'screen') {
      expect(prompts.at(-1)).toContain('私人便笺')
      expect(prompts.at(-1)).toContain('其他工程')
    } else {
      expect(prompts.at(-1)).not.toMatch(/私人便笺|Notes|其他工程/)
      // 便笺盖在编辑器上，不能透过它认后面的控件，也不许去读便笺。
      expect(callDriver.mock.calls.every(([command]) => command === 'list_windows')).toBe(true)
      expect(callEditor.mock.calls).toEqual([['ui.process', {}, 1500, true]])
      connection = undefined
      await brain.hear('断开后呢')
      expect(prompts.at(-1)).not.toContain('窗口（从前到后）')
    }
  } finally {
    closeSky()
    enabled.mockReturnValue(false)
    callDriver.mockReset()
    callEditor.mockClear()
    prompts.length = 0
  }
})

it('仅编辑器、眼睛关着：编辑器自己的对话框点得到，图不带出来；别的程序照样不许碰', async () => {
  const { openSky } = await import('./index')
  const { currentSky, closeSky } = await import('./current')
  enabled.mockReturnValue(true)
  scope = 'editor'
  connection = 'A'
  const editor = {
    pid: 10,
    window_id: 1,
    app_name: 'Godot.exe',
    title: '绑定工程',
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    is_on_screen: true,
    z_index: 1
  }
  const dialog = { ...editor, window_id: 5, title: '请确认', z_index: 2 }
  const notes = { ...editor, pid: 30, window_id: 3, app_name: 'Notes.exe', title: '便笺' }
  let windows = [editor, dialog]
  const button = {
    element_index: 1,
    depth: 1,
    role: 'Button',
    label: '确定',
    actions: ['invoke'],
    frame: { x: 100, y: 100, w: 60, h: 24 }
  }
  callDriver.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command === 'list_windows') return { structuredContent: { windows }, content: [] }
    if (command !== 'get_window_state') return { content: [], structuredContent: {} }
    return args.include_screenshot === false
      ? { content: [], structuredContent: { elements: [button] } }
      : {
          content: [{ type: 'image', data: 'cGl4' }],
          structuredContent: {
            window_bounds: dialog.bounds,
            screenshot_width: 800,
            screenshot_height: 600
          }
        }
  })
  const clicks = (): unknown[] =>
    callDriver.mock.calls.filter(([command]) => command === 'click').map(([, args]) => args)
  try {
    await openSky(vi.fn())
    const brain = currentSky()!.brain
    script = 'click "确定"\ndone'
    await brain.hear('点确定')
    expect(clicks()).toMatchObject([{ pid: 10, window_id: 5, x: 130, y: 112 }])

    windows = [editor, { ...notes, z_index: 9 }]
    callDriver.mockClear()
    script = 'press enter\ndone'
    await brain.hear('按一下回车')
    expect(callDriver.mock.calls.every(([command]) => command === 'list_windows')).toBe(true)
  } finally {
    closeSky()
    enabled.mockReturnValue(false)
    script = 'done'
    callDriver.mockReset()
    callEditor.mockClear()
    prompts.length = 0
  }
})
