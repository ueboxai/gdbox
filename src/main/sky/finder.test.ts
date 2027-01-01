import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DriverResult } from '../agent-v3/capabilities/computerUse/driver'
import type { JudgeResult } from '../ai/judge'
import {
  createSkyFinder,
  electronFinder,
  normalizeName,
  sliceLine,
  type SkyFinderDeps
} from './finder'

vi.mock('../agent-v3/tools/builtin/computer', () => ({
  selfIdentity: () => ({ pid: 1, exe: 'Unreal Box.exe' })
}))

const SELF = { pid: 1, exe: 'Unreal Box.exe' }
const EDITOR = {
  pid: 20,
  window_id: 200,
  app_name: 'Godot.exe',
  title: '关卡 - Godot 编辑器',
  bounds: { x: 0, y: 0, width: 1000, height: 800 },
  minimized: false,
  is_on_screen: true,
  z_index: 5
}
const NOTES = {
  ...EDITOR,
  pid: 30,
  window_id: 300,
  app_name: 'Notes.exe',
  title: '便笺',
  bounds: { x: -1000, y: 100, width: 1000, height: 500 },
  z_index: 6
}
const shadow = {
  id: 'u1',
  name: '投射阴影',
  role: 'property',
  value: 'true',
  path: '细节 > 光照 > 投射阴影',
  rect: { x: 700, y: 400, width: 250, height: 28 },
  windowId: 200
}
const save = {
  element_index: 4,
  parent_index: 1,
  depth: 3,
  role: 'Button',
  label: '保存',
  actions: ['invoke'],
  frame: { x: -900, y: 200, w: 60, h: 24 }
}

type UeReply = Record<string, unknown> | Error

describe('Sky 认控件', () => {
  let rows: Record<string, unknown>[]
  let elements: Record<string, unknown>[]
  let ueReply: UeReply
  let ocrLines: string
  let verdict: JudgeResult | null

  const driver = vi.fn<SkyFinderDeps['driver']>(async (tool, args): Promise<DriverResult> => {
    if (tool === 'list_windows') return { content: [], structuredContent: { windows: rows } }
    if (args.include_accessibility_tree === false)
      return { content: [{ type: 'image', data: 'cGl4', mimeType: 'image/png' }] }
    return { content: [], structuredContent: { elements } }
  })
  const ue = vi.fn(async () => {
    if (ueReply instanceof Error) throw ueReply
    return ueReply
  })
  const ocr = vi.fn<SkyFinderDeps['ocr']>(async () => (ocrLines ? { lines: ocrLines } : ''))
  const judge = vi.fn<SkyFinderDeps['judge']>(async () => verdict)
  const view: SkyFinderDeps['view'] = () => ({ signal: new AbortController().signal })
  const finder = (access: SkyFinderDeps['view'] = view): ReturnType<typeof createSkyFinder> =>
    createSkyFinder({ self: SELF, driver, ue: ue as SkyFinderDeps['ue'], ocr, judge, view: access })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    rows = [EDITOR, NOTES]
    elements = []
    ueReply = { ok: true, pid: 20, targets: [], others: [] }
    ocrLines = ''
    verdict = null
  })

  it('窗口清单里没有盒子自己', async () => {
    rows = [
      EDITOR,
      { ...NOTES, pid: 1 },
      { ...NOTES, pid: 9, app_name: 'Unreal Box.exe' },
      { ...NOTES, bounds: undefined }
    ]
    expect((await finder().windows()).map((window) => window.pid)).toEqual([20])
  })

  it('关闭看屏或不在允许的窗口内，不截图、不做 OCR 或视觉判定', async () => {
    rows = [NOTES]
    const blocked = finder(() => undefined)
    await blocked.find({ name: '保存' })
    await blocked.at({ x: -900, y: 200 })
    expect(
      driver.mock.calls.some(
        ([tool, args]) => tool === 'get_window_state' && args.include_screenshot !== false
      )
    ).toBe(false)
    expect(ocr).not.toHaveBeenCalled()
    expect(judge).not.toHaveBeenCalled()
  })

  it('截图完成前撤销看屏权限，丢弃在途结果', async () => {
    rows = [NOTES]
    const access = new AbortController()
    const blocked = finder(() => {
      queueMicrotask(() => access.abort())
      return { signal: access.signal }
    })
    await blocked.find({ name: '保存' })
    expect(ocr).not.toHaveBeenCalled()
    expect(judge).not.toHaveBeenCalled()
  })

  describe('按名字找', () => {
    it('编辑器里的走插件，原样带回路径和值', async () => {
      ueReply = { ok: true, pid: 20, targets: [shadow], others: ['细节 > 高级 > 投射阴影'] }
      const found = await finder().find({ name: '投射阴影', within: '细节', reveal: true })
      expect(found).toEqual([
        { ...shadow, source: 'ue', pid: 20, others: ['细节 > 高级 > 投射阴影'] }
      ])
      expect(ue).toHaveBeenCalledWith(
        'ui.find',
        { name: '投射阴影', within: '细节', reveal: true },
        expect.anything()
      )
      expect(ocr).not.toHaveBeenCalled()
    })

    it('插件一个都没找到时，把最像的名字带回来', async () => {
      rows = [EDITOR]
      ueReply = { ok: true, pid: 20, targets: [], near: ['世界场景设置 > 游戏模式重载'] }
      const near = vi.fn()
      expect(await finder().find({ name: '游戏模式重写', near })).toEqual([])
      expect(near).toHaveBeenCalledWith(['世界场景设置 > 游戏模式重载'])
    })

    it('插件说没有就是没有，不拿编辑器的截图去猜', async () => {
      rows = [EDITOR]
      ocrLines = '500,500,100,20 投射阴影'
      expect(await finder().find({ name: '投射阴影' })).toEqual([])
      expect(ocr).not.toHaveBeenCalled()
      expect(judge).not.toHaveBeenCalled()
    })

    it.each<[string, UeReply]>([
      ['插件太旧', { code: 404, error: 'Unknown method: ui.find' }],
      ['没连上', new Error('引擎未连接')]
    ])('%s：退到读屏，不报错', async (_, reply) => {
      rows = [EDITOR]
      ueReply = reply
      ocrLines = '800,500,100,20 投射阴影'
      const found = await finder().find({ name: '投射阴影' })
      expect(found).toMatchObject([
        { source: 'ocr', pid: 20, rect: { x: 750, y: 392, width: 100, height: 16 } }
      ])
    })

    it('答话的是另一个编辑器：眼前这个照样往下找', async () => {
      rows = [EDITOR]
      ueReply = { ok: true, pid: 77, targets: [] }
      elements = [{ ...save, frame: { x: 10, y: 10, w: 60, h: 24 } }]
      expect(await finder().find({ name: '保存' })).toMatchObject([{ source: 'uia', pid: 20 }])
    })

    it('普通窗口走无障碍接口，按钮里同名的字不重复报', async () => {
      elements = [
        { element_index: 1, depth: 1, role: 'ToolBar', label: '工具栏' },
        save,
        { ...save, element_index: 5, parent_index: 4, role: 'Text', actions: [] },
        { ...save, element_index: 6, label: '保存全部' }
      ]
      expect(await finder().find({ name: '保存' })).toEqual([
        {
          id: expect.any(String),
          source: 'uia',
          name: '保存',
          role: 'button',
          path: '工具栏 > 保存',
          rect: { x: -900, y: 200, width: 60, height: 24 },
          pid: 30,
          windowId: 300
        }
      ])
      expect(ue).not.toHaveBeenCalled()
    })

    it('滚在外面的那一行：算好翻几页，滚到露出来再报位置；不许滚时不动', async () => {
      let top = 0
      const list = {
        element_index: 1,
        element_token: 'list',
        depth: 1,
        role: 'List',
        label: '材质',
        actions: ['scroll'],
        frame: { x: -900, y: 200, w: 200, h: 100 }
      }
      const draw = (): void => {
        elements = [
          list,
          ...Array.from({ length: 100 }, (_, at) => ({
            element_index: at + 2,
            parent_index: 1,
            depth: 2,
            role: 'ListItem',
            label: `材质 ${at + 1}`,
            actions: ['select'],
            ...(at >= top && at < top + 10
              ? { frame: { x: -900, y: 200 + (at - top) * 10, w: 180, h: 10 } }
              : {})
          }))
        ]
      }
      draw()
      const scrolls: unknown[] = []
      const plain = driver.getMockImplementation()!
      driver.mockImplementation(async (tool, args) => {
        if (tool !== 'scroll') return plain(tool, args)
        scrolls.push([args.direction, args.by, args.amount])
        const step = Number(args.amount) * (args.by === 'page' ? 10 : 1)
        top = Math.max(0, Math.min(90, top + (args.direction === 'up' ? -step : step)))
        draw()
        return { content: [] }
      })
      try {
        expect(await finder().find({ name: '材质 57' })).toEqual([])
        expect(scrolls).toEqual([])
        const [target] = await finder().find({ name: '材质 57', reveal: true })
        expect(target).toMatchObject({ name: '材质 57', rect: { height: 10 } })
        expect(scrolls.length).toBeLessThanOrEqual(3)
        await finder().find({ name: '材质 2', reveal: true })
        expect(scrolls.at(-1)).toContain('up')
      } finally {
        driver.mockImplementation(plain)
      }
    })

    it('没有同名的才用名字里包含的；角色、范围不符的不要', async () => {
      elements = [
        { element_index: 1, depth: 1, role: 'ToolBar', label: '工具栏' },
        { ...save, label: '保存全部' },
        { ...save, element_index: 7, role: 'CheckBox', label: '自动保存' }
      ]
      const names = async (query: object): Promise<string[]> =>
        (await finder().find({ name: '保存', ...query })).map((target) => target.name)
      expect(await names({})).toEqual(['保存全部', '自动保存'])
      expect(await finder().find({ name: '保存' })).toMatchObject([
        { partial: true },
        { partial: true }
      ])
      expect(await names({ role: 'checkbox' })).toEqual(['自动保存'])
      expect(await names({ within: '便笺 > 工具栏' })).toEqual(['保存全部', '自动保存'])
      expect(await names({ within: '菜单' })).toEqual([])
    })

    it('密码框的内容不带出来', async () => {
      elements = [{ ...save, role: 'Edit', label: '密码', value: 'hunter2', is_password: true }]
      const [target] = await finder().find({ name: '密码' })
      expect(target).toMatchObject({ role: 'input' })
      expect(target.value).toBeUndefined()
    })

    it('被别的程序盖住的不返回，铺满全屏的透明层不算盖住', async () => {
      const cover = { ...NOTES, pid: 40, window_id: 400, app_name: 'Movie.exe', z_index: 9 }
      elements = [save]
      const query = { name: '保存', window: (await finder().windows())[1] }
      rows = [EDITOR, NOTES, cover]
      expect(await finder().find(query)).toEqual([])
      rows = [EDITOR, NOTES, { ...cover, app_name: 'NVIDIA Overlay.exe' }]
      expect(await finder().find(query)).toHaveLength(1)
    })

    it('编辑器的下拉菜单不在窗口清单里，照样算露着', async () => {
      ueReply = { ok: true, pid: 20, targets: [{ ...shadow, windowId: 999 }], others: [] }
      const [found] = await finder().find({ name: '投射阴影', reveal: true })
      expect(found).toMatchObject({ name: '投射阴影' })
      expect(found.covered).toBeUndefined()
    })

    it('编辑器整个被盖住：许动界面时把位置带回来，由调用方切到前面', async () => {
      rows = [EDITOR, { ...EDITOR, pid: 40, window_id: 400, app_name: 'Movie.exe', z_index: 99 }]
      ueReply = { ok: true, pid: 20, targets: [shadow], others: [] }
      expect(await finder().find({ name: '投射阴影' })).toEqual([])
      expect(await finder().find({ name: '投射阴影', reveal: true })).toMatchObject([
        { name: '投射阴影', covered: true }
      ])
    })

    it('都读不出来才看图，存在和位置都有把握才算', async () => {
      rows = [NOTES]
      const box = { top: 0.1, bottom: 0.2, left: 0.5, right: 0.6 }
      const answer = (present: number): JudgeResult =>
        ({
          answers: {
            present: { type: 'noul', noul: present },
            target: { type: 'box', box, confidence: 0.9 }
          }
        }) as unknown as JudgeResult
      verdict = answer(0.95)
      expect(await finder().find({ name: '回收站' })).toMatchObject([
        { source: 'vision', rect: { x: -500, y: 150, width: 100, height: 50 } }
      ])
      verdict = answer(0.4)
      expect(await finder().find({ name: '回收站' })).toEqual([])
      verdict = null
      expect(await finder().find({ name: '回收站' })).toEqual([])
    })

    it('按了停止就抛出去，不接着试后面几层', async () => {
      const stop = new AbortController()
      rows = [EDITOR]
      ue.mockImplementationOnce(async () => {
        stop.abort()
        throw new Error('已取消')
      })
      await expect(finder().find({ name: '保存' }, stop.signal)).rejects.toThrow()
      expect(ocr).not.toHaveBeenCalled()
    })
  })

  describe('这个点上是什么', () => {
    it('最前面的是编辑器就问插件', async () => {
      ueReply = { ok: true, pid: 20, found: true, target: shadow }
      expect(await finder().at({ x: 800, y: 410 })).toMatchObject({ source: 'ue', id: 'u1' })
      expect(ue).toHaveBeenCalledWith('ui.at', { x: 800, y: 410 }, expect.anything())
    })

    it('普通窗口取最小的那个，字和按钮重叠时要按钮', async () => {
      elements = [
        { ...save, element_index: 1, role: 'Pane', label: '整页', actions: [] },
        save,
        {
          ...save,
          element_index: 5,
          role: 'Text',
          actions: [],
          frame: { x: -890, y: 205, w: 30, h: 14 }
        }
      ]
      expect(await finder().at({ x: -880, y: 210 })).toMatchObject({ name: '保存', role: 'button' })
    })

    it('一排菜单读成一行：位置是指着的那一处，不是整行的中间，过一会儿重读也不变', async () => {
      vi.useFakeTimers()
      rows = [EDITOR]
      ueReply = { code: 404 }
      // 整行占 x 0~400
      ocrLines = '200,20,400,24 场景项目调试编辑器帮助'
      const it = finder()
      const hit = (await it.at({ x: 30, y: 16 }))!
      expect(hit).toMatchObject({ source: 'ocr', name: '场景项目调试编辑器帮助' })
      expect(hit.rect.x + hit.rect.width / 2).toBe(30)
      vi.advanceTimersByTime(3500)
      expect(await it.track(hit)).toMatchObject({ rect: hit.rect })
      vi.advanceTimersByTime(3500)
      ocrLines = ''
      expect(await it.track(hit)).toBeUndefined()
    })

    it('空白处、桌面上什么都没有，回 undefined', async () => {
      expect(await finder().at({ x: -500, y: 300 })).toBeUndefined()
      expect(await finder().at({ x: 5000, y: 300 })).toBeUndefined()
    })
  })

  describe('跟着走', () => {
    const target = { ...shadow, source: 'ue' as const, pid: 20 }

    it('插件：看得见才算在，没问到要抛错', async () => {
      const moved = { ...shadow, rect: { ...shadow.rect, y: 100 } }
      ueReply = { ok: true, pid: 20, found: true, visible: true, target: moved }
      expect(await finder().track(target)).toMatchObject({ id: 'u1', rect: { y: 100 } })
      ueReply = { ok: true, pid: 20, found: true, visible: false, target: moved, reason: 'hidden' }
      expect(await finder().track(target)).toBeUndefined()
      ueReply = { ok: true, pid: 20, found: false, visible: false, reason: 'gone' }
      expect(await finder().track(target)).toBeUndefined()
      ueReply = new Error('超时')
      await expect(finder().track(target)).rejects.toThrow('超时')
    })

    it('无障碍接口：编号不变，同名的跟最近的那个', async () => {
      elements = [save]
      const it = finder()
      const [first] = await it.find({ name: '保存' })
      elements = [
        { ...save, frame: { x: -300, y: 400, w: 60, h: 24 } },
        { ...save, frame: { x: -900, y: 230, w: 60, h: 24 } }
      ]
      expect(await it.track(first)).toMatchObject({ id: first.id, rect: { x: -900, y: 230 } })
      elements = []
      expect(await it.track(first)).toBeUndefined()
    })

    it('读屏：窗口挪了跟着挪，大小变了作废，隔一阵重读一次', async () => {
      vi.useFakeTimers()
      ocrLines = '500,500,100,20 投射阴影'
      rows = [NOTES]
      const it = finder()
      const [first] = await it.find({ name: '投射阴影' })
      rows = [{ ...NOTES, bounds: { ...NOTES.bounds, x: -900 } }]
      const next = await it.track(first)
      expect(next?.rect.x).toBe(first.rect.x + 100)
      expect(ocr).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(3500)
      expect(await it.track(next!)).toMatchObject({ rect: next!.rect })
      vi.advanceTimersByTime(3500)
      ocrLines = '500,900,100,20 投射阴影'
      expect(await it.track(next!)).toBeUndefined()

      rows = [{ ...NOTES, bounds: { ...NOTES.bounds, width: 700 } }]
      expect(await it.track(next!)).toBeUndefined()
    })
  })

  it('跟着走，读屏：和别的字读成一行的，重读之后还跟得上', async () => {
    vi.useFakeTimers()
    ocrLines = '500,500,120,20 文件编辑窗口'
    rows = [NOTES]
    const it = finder()
    const [first] = await it.find({ name: '编辑' })
    vi.advanceTimersByTime(3500)
    expect(await it.track(first)).toMatchObject({ rect: first.rect })
    vi.advanceTimersByTime(3500)
    ocrLines = '500,500,120,20 文件窗口编辑'
    expect(await it.track(first)).toBeUndefined()
  })

  describe('接到主进程', () => {
    const query = { name: '投射阴影', reveal: true }

    it('把够长的超时交给插件调用', async () => {
      const call = vi.fn(async () => ({ ok: true, pid: 20, targets: [shadow] }))
      const it = electronFinder({ call: call as never, driver, view })
      expect(await it.find(query)).toMatchObject([{ id: 'u1', source: 'ue' }])
      expect(call).toHaveBeenCalledWith('ui.find', expect.objectContaining(query), 15_000)
    })

    it('没连着工程不算控件没了：跟随时抛错', async () => {
      const it = electronFinder({ call: async () => undefined, driver, view })
      await expect(it.track({ ...shadow, source: 'ue' })).rejects.toThrow('没有连着')
    })

    it('按了停就不等编辑器答话', async () => {
      const stop = new AbortController()
      const call = (): Promise<undefined> => {
        queueMicrotask(() => stop.abort())
        return new Promise(() => {})
      }
      const it = electronFinder({ call, driver, view })
      await expect(it.find(query, stop.signal)).rejects.toThrow()
    })
  })

  it('比较名字时不管空格、大小写和句尾的冒号', () => {
    expect(normalizeName(' Cast  Shadow： ')).toBe('castshadow')
    expect(normalizeName('另存为...')).toBe('另存为')
  })

  it('读屏把一排菜单读成一行时，按字宽切出要的那段', () => {
    const line = { text: '文件编辑Window', rect: { x: 100, y: 10, width: 140, height: 20 } }
    expect(sliceLine(line, '编辑')).toEqual([
      { match: 'partial', rect: { x: 140, y: 10, width: 40, height: 20 } }
    ])
    expect(sliceLine(line, '帮助')).toEqual([])
  })

  it('一行里有「不同意」和「同意」，要「同意」就切独立的那一段；分不清的都算没对准', () => {
    const rect = { x: 0, y: 0, width: 100, height: 20 }
    expect(sliceLine({ text: '不同意 同意', rect }, '同意')).toEqual([
      { match: 'exact', rect: { ...rect, x: 60, width: 40 } }
    ])
    const match = (text: string, wanted: string): string[] =>
      sliceLine({ text, rect }, wanted).map((part) => part.match)
    expect(match('不同意同意', '同意')).toEqual(['partial', 'partial'])
    expect(match('不 同 意', '同意')).toEqual(['partial'])
    expect(match("Don't Save", 'save')).toEqual(['partial'])
  })
})
