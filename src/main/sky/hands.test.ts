import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SkyTarget, SkyWindow } from '../../shared/sky'
import type { DriverResult } from '../agent-v3/capabilities/computerUse/driver'
import {
  createSkyHands,
  parseChord,
  toWindowPoint,
  type SkyDriverCall,
  type SkyField
} from './hands'

const SELF = { pid: 1, exe: 'Unreal Box.exe' }
const APP = {
  pid: 20,
  window_id: 200,
  app_name: 'Paint.exe',
  title: '画板',
  bounds: { x: -1000, y: 100, width: 506, height: 453 },
  minimized: false,
  is_on_screen: true,
  z_index: 3
}
const OTHER = { ...APP, pid: 30, window_id: 300, app_name: 'Code.exe', title: '编辑器', z_index: 9 }
const target: SkyTarget = {
  id: 'a',
  source: 'uia',
  name: '保存',
  role: 'button',
  rect: { x: -900, y: 200, width: 40, height: 20 },
  pid: 20,
  windowId: 200
}

describe('Sky 的手', () => {
  let rows: Record<string, unknown>[]
  let reply: (tool: string, args: Record<string, unknown>) => Partial<DriverResult> | undefined
  /** 插件依次答的：光标落在哪种输入框里 */
  let fields: (SkyField | undefined)[]
  const expectPoint = vi.fn()
  const takeover = {
    expect: expectPoint,
    userActive: false,
    guard: vi.fn(),
    idle: vi.fn(async () => true)
  }
  const call = vi.fn<SkyDriverCall>(async (tool, args) => {
    const custom = reply(tool, args)
    if (custom) return { content: [], ...custom }
    if (tool === 'list_windows') return { content: [], structuredContent: { windows: rows } }
    if (tool === 'get_window_state')
      return {
        content: [],
        structuredContent: {
          window_bounds: APP.bounds,
          screenshot_width: 504,
          screenshot_height: 451
        }
      }
    return { content: [], structuredContent: { effect: 'unverifiable' } }
  })
  const hands = (): ReturnType<typeof createSkyHands> =>
    createSkyHands({ call, takeover, self: SELF, field: async () => fields.shift() })
  const sent = (tool: string): Record<string, unknown>[] =>
    call.mock.calls.filter(([name]) => name === tool).map(([, args]) => args)

  beforeEach(() => {
    call.mockClear()
    expectPoint.mockClear()
    takeover.userActive = false
    rows = [APP, OTHER]
    fields = []
    reply = () => undefined
  })

  it('屏幕像素减掉窗口位置和截图裁掉的边框，负坐标的副屏也对', async () => {
    const result = await hands().click(target)
    // 中心 (-880, 210)：-880 - -1000 - 1，210 - 100 - 1
    expect(sent('click')[0]).toMatchObject({ x: 119, y: 109, delivery_mode: 'background' })
    expect(result).toMatchObject({ ok: false, state: 'sent' })
    expect(result.detail).toContain('没法确认')
    expect(expectPoint).not.toHaveBeenCalled()
  })

  it('下拉菜单不在窗口清单里：点击发给同一个程序在它底下的窗口', async () => {
    await hands().click({ ...target, windowId: 999 })
    expect(sent('click')[0]).toMatchObject({ pid: 20, window_id: 200, x: 119, y: 109 })
  })

  it('驱动确认生效才算做成', async () => {
    reply = (tool) =>
      tool === 'click' ? { structuredContent: { effect: 'confirmed' } } : undefined
    await expect(hands().click(target)).resolves.toMatchObject({ ok: true, state: 'done' })
  })

  it('后台送不到才切前台，先报备落点，没还回去的前台窗口补还一次', async () => {
    let done = false
    reply = (tool, args) => {
      if (tool === 'scroll' && args.delivery_mode === 'background')
        return { isError: true, structuredContent: { code: 'background_unavailable' } }
      if (tool === 'scroll') done = true
      if (tool === 'list_windows' && done)
        return { structuredContent: { windows: [{ ...APP, z_index: 10 }, OTHER] } }
      return undefined
    }
    const window = { pid: 20, windowId: 200, app: '', title: '' } as SkyWindow
    await hands().scroll(window, { direction: 'down', pages: 1 })
    expect(sent('scroll').map((args) => args.delivery_mode)).toEqual(['background', 'foreground'])
    expect(expectPoint).toHaveBeenCalledWith({ x: -747, y: 327 })
    expect(sent('bring_to_front')).toEqual([{ pid: 30, window_id: 300 }])
  })

  it('前台操作弹出了新窗口就不抢回去', async () => {
    reply = (tool, args) => {
      if (tool === 'click')
        return args.delivery_mode === 'background'
          ? { isError: true, structuredContent: { code: 'background_unavailable' } }
          : { structuredContent: { effect: 'confirmed' } }
      return undefined
    }
    rows = [APP, OTHER, { ...APP, window_id: 201, title: '另存为', z_index: 12 }]
    await hands().click(target)
    expect(sent('bring_to_front')).toEqual([])
  })

  it('用户正在动鼠标时不做前台操作', async () => {
    takeover.userActive = true
    const result = await hands().press('ctrl+s', undefined)
    expect(result).toMatchObject({ ok: false, state: 'failed' })
    expect(sent('hotkey')).toEqual([])
  })

  it('带修饰键的走前台，单键走后台', async () => {
    const window = { pid: 20, windowId: 200 } as SkyWindow
    await hands().press('Ctrl+Shift+S', window)
    expect(sent('hotkey')[0]).toMatchObject({
      keys: ['ctrl', 'shift', 's'],
      delivery_mode: 'foreground'
    })
    await hands().press('Enter', window)
    expect(sent('press_key')[0]).toMatchObject({ key: 'return', delivery_mode: 'background' })
  })

  it('盒子自己的窗口一律拒绝，按进程号和程序名都认', async () => {
    rows = [{ ...APP, pid: 1 }]
    await expect(hands().click({ ...target, pid: 1 })).resolves.toMatchObject({ state: 'failed' })
    rows = [{ ...APP, pid: 77, app_name: 'unreal box.exe' }]
    await expect(hands().click({ ...target, pid: undefined })).resolves.toMatchObject({
      state: 'failed'
    })
    expect(sent('click')).toEqual([])
  })

  it('窗口关了、最小化了、目标移出窗口都不动手', async () => {
    rows = []
    expect((await hands().click(target)).detail).toContain('不在了')
    rows = [{ ...APP, minimized: true }]
    expect((await hands().click(target)).detail).toContain('最小化')
    rows = [APP]
    const outside = { ...target, rect: { ...target.rect, x: 400 } }
    expect((await hands().click(outside)).detail).toContain('不在这个窗口')
    expect(sent('click')).toEqual([])
  })

  it('结果里不带打进去的内容', async () => {
    const result = await hands().type('hunter2', target)
    expect(sent('type_text')[0]).toMatchObject({ text: 'hunter2', x: 119, y: 109 })
    expect(result.detail).toContain('7 个字')
    expect(result.detail).not.toContain('hunter2')
  })

  describe('填 Godot 的输入框', () => {
    const keys = (): unknown[] =>
      call.mock.calls.flatMap(([tool, args]) =>
        ['click', 'hotkey', 'type_text', 'press_key'].includes(tool)
          ? [args.keys ?? args.text ?? args.key ?? tool]
          : []
      )
    beforeEach(() => {
      rows = [{ ...APP, app_name: 'Godot_v4.4-stable_win64.exe' }, OTHER]
    })
    /** 包住点击位置的那个框 */
    const rect = target.rect

    it('单行的：点进去、全选、输入、回车。数字框晚一点才变成输入框，多问一次', async () => {
      fields = [
        { kind: '', editable: false },
        { kind: 'line', editable: true, rect }
      ]
      const result = await hands().type('Enemy', target)
      expect(keys()).toEqual(['click', ['ctrl', 'a'], 'Enemy', 'return'])
      expect(result).toMatchObject({ state: 'sent' })
      expect(result.detail).toContain('换掉了原来的值')
    })

    it('脚本编辑器这类多行文本：只插在光标处，不全选、不回车', async () => {
      fields = [{ kind: 'text', editable: true, rect }]
      const result = await hands().type('x = 1', target)
      expect(keys()).toEqual(['click', 'x = 1'])
      expect(result.detail).toContain('原来的内容没有动')
    })

    it.each<[string, SkyField[]]>([
      ['插件答不上，分不清是不是脚本', []],
      ['点在属性名上，光标还在别处', Array(4).fill({ kind: '', editable: false })],
      [
        '点在属性名上，光标留在之前那个框里',
        Array(4).fill({ kind: 'line', editable: true, rect: { ...rect, y: rect.y + 500 } })
      ],
      ['只读', [{ kind: 'line', editable: false, rect }]]
    ])('%s：一个字都不打，说没成', async (_, answers) => {
      fields = answers
      await expect(hands().type('Enemy', target)).resolves.toMatchObject({
        ok: false,
        state: 'failed'
      })
      expect(keys()).toEqual(['click'])
    })

    it('对话框里的：换掉原值，不按回车，那会直接确定', async () => {
      fields = [{ kind: 'line', editable: true, rect, dialog: true }]
      await hands().type('level_2', target)
      expect(keys()).toEqual(['click', ['ctrl', 'a'], 'level_2'])
    })

    it('没能全选就不输入，免得和原来的值混在一起', async () => {
      fields = [{ kind: 'line', editable: true, rect }]
      reply = (tool) => (tool === 'hotkey' ? { isError: true } : undefined)
      await expect(hands().type('Enemy', target)).resolves.toMatchObject({ state: 'failed' })
      expect(sent('type_text')).toEqual([])
    })
  })

  it('切窗口以系统报的顺序为准，不信「已切换」', async () => {
    const window = { pid: 20, windowId: 200, app: 'Paint.exe', title: '画板' } as SkyWindow
    const result = await hands().focus(window)
    expect(result.ok).toBe(false)
    expect(result.detail).toContain('编辑器')
    rows = [{ ...APP, z_index: 20 }, OTHER]
    await expect(hands().focus(window)).resolves.toMatchObject({ ok: true })
    // 驱动说没成，但窗口已经在最前面了
    reply = (tool) => (tool === 'bring_to_front' ? { isError: true } : undefined)
    await expect(hands().focus(window)).resolves.toMatchObject({ ok: true })
    rows = [APP, OTHER]
    await expect(hands().focus(window)).resolves.toMatchObject({ ok: false })
  })
})

it('截图被缩小时按比例换算，出界回空', () => {
  const bounds = { x: 0, y: 0, width: 2000, height: 1000 }
  expect(toWindowPoint({ x: 1000, y: 500 }, bounds, { width: 1000, height: 500 })).toEqual({
    x: 500,
    y: 250
  })
  expect(toWindowPoint({ x: 2100, y: 5 }, bounds, { width: 1998, height: 998 })).toBeUndefined()
})

it('按键写法', () => {
  expect(parseChord('control + Shift+Esc')).toEqual({ modifiers: ['ctrl', 'shift'], key: 'escape' })
  expect(parseChord('f5')).toEqual({ modifiers: [], key: 'f5' })
  expect(parseChord('ctrl')).toBeUndefined()
  expect(parseChord('foo+s')).toBeUndefined()
})
