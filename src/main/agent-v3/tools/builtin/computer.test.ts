import { describe, expect, it, vi, type Mock } from 'vitest'

import type { DriverResult } from '../../capabilities/computerUse/driver'
import { collectTargets, resolveTargets } from '../../capabilities/computerUse/targets'
import type { AgentToolResult } from '@earendil-works/pi-agent-core'

import type { UnrealAgentTool } from '../defineTool'
import { COMPUTER_TOOL_NAMES } from '../toolNames'
import { HeldInputError, type HeldInputResult } from '../../capabilities/computerUse/heldInput'
import { createComputerTools, type DriverCall, type HeldInputPort } from './computer'

const SELF = { pid: 100, exe: 'gdbox.exe' }

const WINDOWS = [
  { window_id: 1, pid: 100, app_name: 'gdbox.exe', title: 'GDBox' },
  { window_id: 2, pid: 200, app_name: 'blender.exe', title: 'Blender' },
  { window_id: 3, pid: 300, app_name: 'MyGame.exe', title: 'MyGame (64-bit)' }
]

function fakeDriver(): { call: DriverCall; calls: [string, Record<string, unknown>][] } {
  const calls: [string, Record<string, unknown>][] = []
  const call = vi.fn(async (tool: string, args: Record<string, unknown>): Promise<DriverResult> => {
    calls.push([tool, args])
    if (tool === 'list_windows') {
      return {
        content: [
          {
            type: 'text',
            text: [
              '✅ Found 3 window(s)',
              '- gdbox.exe (pid 100) "GDBox" [window_id: 1]',
              '- blender.exe (pid 200) "Blender" [window_id: 2]',
              '- MyGame.exe (pid 300) "MyGame (64-bit)" [window_id: 3]'
            ].join('\n')
          }
        ],
        structuredContent: { windows: WINDOWS }
      }
    }
    if (tool === 'get_window_state') {
      return {
        content: [{ type: 'text', text: 'snapshot_id=s0000000a' }],
        structuredContent: {
          snapshot_id: 's0000000a',
          pid: args.pid,
          window_id: args.window_id,
          app_name: 'blender.exe'
        }
      }
    }
    return { content: [{ type: 'text', text: `ok ${tool}` }] }
  })
  return { call, calls }
}

interface FakePort {
  hold: Mock<HeldInputPort['hold']>
  moveRelative: Mock<HeldInputPort['moveRelative']>
}

function fakePort(result: Partial<HeldInputResult> = {}): FakePort {
  const done = { elapsedMs: 1500, releaseFailures: 0, ...result }
  return {
    hold: vi.fn<HeldInputPort['hold']>(async () => done),
    moveRelative: vi.fn<HeldInputPort['moveRelative']>(async (_hwnd, dx, dy) => ({
      ...done,
      moved: { dx, dy }
    }))
  }
}

function tools(
  call: DriverCall,
  heldInput: HeldInputPort = fakePort()
): Record<string, UnrealAgentTool<never>> {
  const list = createComputerTools({ call, self: SELF, recipient: () => 'Box Plan', heldInput })
  return Object.fromEntries(list.map((t) => [t.name, t]))
}

async function run(
  tool: UnrealAgentTool<never>,
  args: Record<string, unknown>
): Promise<AgentToolResult<never>> {
  return tool.execute('c1', args as never, undefined, undefined)
}

describe('操作电脑工具', () => {
  it('工具清单和登记的名字一致', () => {
    const { call } = fakeDriver()
    expect(Object.keys(tools(call)).sort()).toEqual([...COMPUTER_TOOL_NAMES].sort())
  })

  it('只读的是 safe，单步动作另成一组', () => {
    const { call } = fakeDriver()
    const t = tools(call)
    expect(t.get_window_state.unrealBox.risk).toBe('safe')
    expect(t.run_steps.unrealBox.risk).toBe('mutating')
    expect(t.kill_app.unrealBox.risk).toBe('destructive')
    expect(t.run_steps.unrealBox.namespace).toBe('computer')
    expect(t.click.unrealBox.namespace).toBe('computer.input')
  })

  it('窗口清单里不出现盒子自己', async () => {
    const { call } = fakeDriver()
    const result = await run(tools(call).list_windows, {})
    const text = (result.content[0] as { text: string }).text
    expect(text).not.toContain('pid 100')
    expect(text).toContain('blender.exe')
  })

  it.each([
    ['按 pid', 'click', { pid: 100, window_id: 1, x: 5, y: 5 }],
    ['按程序名', 'click', { app: 'GDBox', x: 5, y: 5 }],
    ['run_steps 里的一步', 'run_steps', { steps: [{ click: { app: 'gdbox.exe' } }] }],
    ['启动盒子自己', 'launch_app', { path: 'C:/Program Files/GODOT BOX/gdbox.exe' }]
  ])('盒子自己的窗口不许碰：%s', async (_label, name, args) => {
    const { call, calls } = fakeDriver()
    await expect(run(tools(call)[name], args)).rejects.toThrow(/GDBox itself/)
    expect(calls.map(([tool]) => tool)).not.toContain(name)
  })

  it.each([
    [
      'target 对象指向盒子',
      { target: { kind: 'window', pid: 100, window_id: 1 }, key: 'a' },
      /GDBox itself/
    ],
    [
      'target 对象指向桌面',
      { target: { kind: 'desktop', display_id: 'primary' }, key: 'a' },
      /scope: "desktop"/
    ],
    ['发给当前前台程序', { scope: 'desktop', key: 'escape' }, /scope: "desktop"/]
  ])('%s：拒绝', async (_label, args, error) => {
    const { call, calls } = fakeDriver()
    await expect(run(tools(call).press_key, args)).rejects.toThrow(error)
    expect(calls.map(([tool]) => tool)).not.toContain('press_key')
  })

  it('target 对象指向别的程序：按那个程序审批', async () => {
    const { call } = fakeDriver()
    const scope = await tools(call).press_key.unrealBox.approvalScope!({
      target: { kind: 'window', pid: 300, window_id: 3 },
      key: 'w'
    })
    expect(scope?.key).toBe('computer:mygame')
  })

  it('屏幕绝对坐标拒绝：说不清落在哪个程序上', async () => {
    const { call, calls } = fakeDriver()
    await expect(run(tools(call).click, { scope: 'desktop', x: 10, y: 10 })).rejects.toThrow(
      /scope: "desktop"/
    )
    expect(calls.map(([tool]) => tool)).not.toContain('click')
  })

  it('审批按程序：pid 认成程序名，带上接收方', async () => {
    const { call } = fakeDriver()
    const scope = await tools(call).click.unrealBox.approvalScope!({
      pid: 200,
      window_id: 2,
      x: 1,
      y: 1
    })
    expect(scope).toEqual({ key: 'computer:blender', label: 'blender.exe', recipient: 'Box Plan' })
  })

  it('读窗口拿到的 element_token 认得回程序', async () => {
    const { call } = fakeDriver()
    const t = tools(call)
    await run(t.get_window_state, { pid: 200, window_id: 2 })
    const scope = await t.click.unrealBox.approvalScope!({ element_token: 's0000000a:3' })
    expect(scope?.key).toBe('computer:blender')
  })

  it('一批里碰两个程序：卡片上两个都写', async () => {
    const { call } = fakeDriver()
    const scope = await tools(call).run_steps.unrealBox.approvalScope!({
      pid: 200,
      window_id: 2,
      steps: [{ tool: 'click', args: { x: 1, y: 1 } }, { click: { app: 'MyGame' } }]
    })
    expect(scope?.label).toBe('blender.exe、MyGame')
  })

  it('列清单不弹审批', async () => {
    const { call } = fakeDriver()
    expect(await tools(call).list_windows.unrealBox.approvalScope!({})).toBeUndefined()
  })

  it('驱动报错原样交给模型', async () => {
    const call: DriverCall = async (tool) =>
      tool === 'list_windows'
        ? { content: [], structuredContent: { windows: WINDOWS } }
        : {
            content: [
              { type: 'text', text: 'background_unavailable: use delivery_mode foreground' }
            ],
            isError: true
          }
    await expect(run(tools(call).click, { pid: 200, window_id: 2, x: 1, y: 1 })).rejects.toThrow(
      /background_unavailable/
    )
  })
})

describe('collectTargets / resolveTargets', () => {
  it('run_steps 没写目标的步落在顶上的默认值上', () => {
    const refs = collectTargets('run_steps', {
      app: 'Blender',
      steps: [{ tool: 'press_key', args: { key: 'a' } }, { press_key: { key: 'b' } }]
    })
    expect(refs).toEqual([{ app: 'Blender' }, { app: 'Blender' }])
  })

  it('wait_for 和 expect 里的窗口也算', () => {
    const refs = collectTargets('run_steps', {
      pid: 200,
      steps: [{ expect: [{ app: 'MyGame', text: 'Ready' }] }]
    })
    expect(refs).toEqual([{ pid: 200 }, { app: 'MyGame' }])
  })

  it('标题片段落到对应程序；找不到的列为解析不出', () => {
    const resolved = resolveTargets(
      [{ window: '64-bit' }, { window: 'nothing' }],
      WINDOWS,
      new Map()
    )
    expect(resolved.apps.map((a) => a.key)).toEqual(['mygame'])
    expect(resolved.unresolved).toEqual([{ window: 'nothing' }])
  })
})

describe('按住输入和相对移动', () => {
  it('先把目标窗口切到前台，再按住', async () => {
    const { call, calls } = fakeDriver()
    const port = fakePort()
    const result = await run(tools(call, port).hold_inputs, {
      pid: 300,
      window_id: 3,
      keys: ['w', 'shift'],
      duration_ms: 1500
    })
    expect(calls.find(([t]) => t === 'bring_to_front')?.[1]).toEqual({ pid: 300, window_id: 3 })
    expect(port.hold).toHaveBeenCalledWith(
      3,
      [
        { vk: 0x57, extended: false },
        { vk: 0xa0, extended: false }
      ],
      [],
      1500,
      undefined
    )
    expect(JSON.stringify(result.content)).toContain('Held w + shift')
  })

  it('盒子自己的窗口照样拒绝，什么都不发', async () => {
    const { call, calls } = fakeDriver()
    const port = fakePort()
    await expect(
      run(tools(call, port).hold_inputs, { pid: 100, window_id: 1, keys: ['w'], duration_ms: 100 })
    ).rejects.toThrow(/GDBox itself/)
    expect(port.hold).not.toHaveBeenCalled()
    expect(calls.some(([t]) => t === 'bring_to_front')).toBe(false)
  })

  it('认不出的键名报出可用的键名', async () => {
    const { call } = fakeDriver()
    await expect(
      run(tools(call).hold_inputs, { pid: 300, window_id: 3, keys: ['jump'], duration_ms: 100 })
    ).rejects.toThrow(/Unknown key name: jump/)
  })

  it('切不到前台就请用户点一下窗口', async () => {
    const { call } = fakeDriver()
    const port = fakePort()
    port.hold.mockRejectedValueOnce(new HeldInputError('foreground_unavailable', 'x'))
    await expect(
      run(tools(call, port).hold_inputs, { pid: 300, window_id: 3, keys: ['w'], duration_ms: 100 })
    ).rejects.toThrow(/click the window once/)
  })

  it('中途换了前台如实说', async () => {
    const { call } = fakeDriver()
    const port = fakePort({ elapsedMs: 400, interrupted: 'focus_lost' })
    const result = await run(tools(call, port).hold_inputs, {
      pid: 300,
      window_id: 3,
      keys: ['w'],
      duration_ms: 2000
    })
    expect(JSON.stringify(result.content)).toContain(
      'Stopped after 400 ms because another window took the foreground'
    )
  })

  it('有键没松开算失败，让模型告诉用户', async () => {
    const { call } = fakeDriver()
    const port = fakePort({ releaseFailures: 1 })
    await expect(
      run(tools(call, port).hold_inputs, { pid: 300, window_id: 3, keys: ['w'], duration_ms: 100 })
    ).rejects.toThrow(/may still be held/)
  })

  it('相对移动按程序审批，和其他工具同一把钥匙', async () => {
    const { call } = fakeDriver()
    const port = fakePort()
    const t = tools(call, port)
    const scope = await t.mouse_move_relative.unrealBox.approvalScope?.({
      pid: 300,
      window_id: 3,
      dx: 200,
      dy: 0
    })
    expect(scope?.key).toBe('computer:mygame')
    const result = await run(t.mouse_move_relative, { pid: 300, window_id: 3, dx: 200, dy: -50 })
    expect(port.moveRelative).toHaveBeenCalledWith(3, 200, -50, 0, undefined)
    expect(JSON.stringify(result.content)).toContain('(200, -50)')
  })
})
