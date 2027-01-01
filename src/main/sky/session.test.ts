/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SkyEvent, SkyFrame } from '../../shared/sky'
import type { AiProviderSettings } from '../ai/types'

import { SkySession, userEdits, type SkyParts } from './session'
import { quietest } from '../ai/quietThinking'
import { candidates } from './think'

vi.mock('../ai/piCompletion', () => ({ resolveModel: vi.fn(), assistantMessage: vi.fn() }))
vi.mock('../ai/store', () => ({ readSettings: vi.fn() }))

const frame = {
  id: 1,
  width: 960,
  height: 540,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  jpeg: new Uint8Array([1])
} as SkyFrame

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function setup(replies: string[]) {
  const sent: SkyEvent[] = []
  const tools = {
    load: vi.fn(),
    usage: () => [
      { name: 'editor_scene_tree', usage: '{}' },
      { name: 'godot_check', usage: '{}' }
    ],
    target: () => ({ connectionId: 'c', projectPath: 'H:/A', name: 'A' }),
    risk: (name: string) =>
      name === 'set'
        ? 'mutating'
        : ['editor_scene_tree', 'godot_check', 'godot_run'].includes(name)
          ? 'safe'
          : undefined,
    run: vi.fn<SkyParts['tools']['run']>(async () => ({
      ok: true,
      detail: '帧率 60'
    })),
    focus: async () => '',
    call: async () => undefined
  }
  const asked: string[] = []
  const parts = {
    eye: {
      start: vi.fn(async () => undefined),
      stop: vi.fn(),
      running: true,
      latest: () => frame,
      recent: () => [],
      settle: async () => ({ changed: true })
    },
    finder: {
      windows: async () => [],
      at: async () => undefined,
      find: async () => [],
      track: async () => undefined
    },
    pen: {
      draw: vi.fn(),
      erase: vi.fn(),
      clear: vi.fn(),
      fly: vi.fn(),
      hideCursor: vi.fn(),
      list: () => []
    },
    hands: {},
    takeover: {
      guard: vi.fn(),
      idle: vi.fn(async () => true),
      userActive: false,
      expect: vi.fn(),
      onTake: () => () => undefined,
      onRelease: () => () => undefined,
      start: vi.fn(),
      stop: vi.fn()
    },
    mind: {
      seesImages: true,
      open: vi.fn(async () => undefined),
      think: async function* () {
        yield replies.shift() ?? 'done'
      },
      ask: vi.fn(async (_system: string, messages: { text: string }[]) => {
        asked.push(messages.at(-1)!.text)
        return replies.shift() ?? 'no'
      })
    },
    tools,
    store: {
      memoryFor: async () => '- 单位用米',
      remember: vi.fn(async () => undefined),
      listRoutines: async () => []
    }
  }
  const ports = {
    armStop: vi.fn(),
    send: (event: SkyEvent) => void sent.push(event),
    speak: vi.fn<(text: string) => boolean>(() => false),
    hush: vi.fn(),
    running: () => 0,
    speaking: vi.fn(() => false),
    pointer: () => ({ x: 0, y: 0 })
  }
  return {
    sent,
    parts,
    ports,
    tools,
    asked,
    sky: new SkySession(parts as unknown as SkyParts, ports)
  }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('SkySession', () => {
  it('演示采集期间保留停止快捷键，自动到期后释放', async () => {
    const s = setup(['routine record "布光"\ndone'])
    await s.sky.brain.hear('看我演示布光')
    expect(s.sky.brain.busy).toBe(false)
    expect(s.ports.armStop).toHaveBeenLastCalledWith(true)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(s.ports.armStop).toHaveBeenLastCalledWith(false)
    s.sky.close()
  })

  it('说停止也结束演示采集，后续定时器不再读取画面', async () => {
    const s = setup(['routine record "布光"\ndone'])
    const latest = vi.spyOn(s.parts.eye, 'latest')
    await s.sky.open({ disabledTools: [] })
    s.sky.hear('看我演示布光')
    await vi.advanceTimersByTimeAsync(100)
    latest.mockClear()
    await vi.advanceTimersByTimeAsync(1500)
    expect(latest).toHaveBeenCalled()
    s.sky.listener.final('停止')
    latest.mockClear()
    await vi.advanceTimersByTimeAsync(3000)
    expect(latest).not.toHaveBeenCalled()
    expect(s.sent).toContainEqual({ type: 'stop-tasks' })
    s.sky.close()
  })

  it('没在通话就出字幕，在通话就念；记忆和工具进提示词', async () => {
    const s = setup(['say "在呢"\ndone', 'say "好"\ndone'])
    await s.sky.open({ disabledTools: [] })
    expect(s.sky.system()).toContain('单位用米')
    expect(s.sky.system()).toContain('editor_scene_tree {}')
    s.sky.hear('在吗')
    await vi.advanceTimersByTimeAsync(10)
    expect(s.sent).toContainEqual({ type: 'say', text: '在呢' })
    s.ports.speak.mockReturnValue(true)
    s.sky.hear('好的')
    await vi.advanceTimersByTimeAsync(10)
    expect(s.sent).not.toContainEqual({ type: 'say', text: '好' })
    s.sky.close()
    expect(s.parts.eye.stop).toHaveBeenCalled()
  })

  it('交出去的活带名字，主窗口没回应就如实说没交出去', async () => {
    const s = setup(['task "楼梯" "搭十级楼梯"\n', 'done'])
    s.sky.hear('搭个楼梯')
    await vi.advanceTimersByTimeAsync(10)
    const event = s.sent.find((item) => item.type === 'dispatch')
    expect(event).toMatchObject({ name: '楼梯', text: '搭十级楼梯' })
    await vi.advanceTimersByTimeAsync(16_000)
    expect(s.sky.brain.busy).toBe(false)
  })

  it('学过的流程告诉模型叫什么，它才知道该照着做', async () => {
    const s = setup([])
    s.parts.store.listRoutines = async () => [{ name: '灯光规范' }] as never
    expect(s.sky.system()).not.toContain('灯光规范')
    await s.sky.refreshMemory()
    expect(s.sky.system()).toContain('「灯光规范」')
  })

  it('还在念的时候留着停止快捷键；这时按停只让它闭嘴，盯着的留着', async () => {
    const s = setup(['watch "编译完成" then "叫我"\ndone'])
    await s.sky.brain.hear('编译完叫我')
    expect(s.ports.armStop).toHaveBeenLastCalledWith(false)
    s.ports.speaking.mockReturnValue(true)
    s.sky.voiceChanged()
    expect(s.ports.armStop).toHaveBeenLastCalledWith(true)
    s.sky.stop()
    expect(s.ports.hush).toHaveBeenCalled()
    s.ports.speaking.mockReturnValue(false)
    s.sky.voiceChanged()
    expect(s.ports.armStop).toHaveBeenLastCalledWith(false)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(s.asked.length).toBeGreaterThan(0)
    s.sky.close()
  })

  it('没在忙的时候按停，盯着的也放掉', async () => {
    const s = setup(['watch "编译完成" then "叫我"\ndone', 'no', 'no'])
    s.sky.hear('编译完叫我')
    await vi.advanceTimersByTimeAsync(10)
    s.sky.stop()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(s.asked).toHaveLength(0)
  })

  it('倒数三秒，期间按停就不做', async () => {
    const s = setup(['countdown "删除材质"\ngodot set {}\n'])
    s.sky.hear('删了吧')
    await vi.advanceTimersByTimeAsync(1_500)
    expect(s.sent.filter((item) => item.type === 'countdown').map((item) => item.left)).toEqual([
      3, 2
    ])
    s.sky.stop()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(s.tools.run).not.toHaveBeenCalled()
    expect(s.sent.at(-1)).not.toMatchObject({ type: 'countdown', left: 1 })
    expect(s.ports.hush).toHaveBeenCalled()
  })

  it('读对过一次就一直读它，数据没变不再问模型', async () => {
    const s = setup(['watch "帧率到 60" then "叫我"\ndone', 'godot editor_scene_tree {}', 'no'])
    s.sky.hear('帧率到 60 叫我')
    await vi.advanceTimersByTimeAsync(45_000)
    expect(s.asked).toHaveLength(2)
    expect(s.tools.run.mock.calls.length).toBeGreaterThan(2)
    // 隔久了还是会重新看一眼画面
    await vi.advanceTimersByTimeAsync(60_000)
    expect(s.asked.length).toBeGreaterThan(2)
    s.sky.close()
  })

  it('盯着的时候不给试跑游戏的工具，模型自己写了也不执行', async () => {
    const s = setup([
      'watch "没有报错" then "叫我"\ndone',
      'godot godot_check {}',
      'godot godot_run {"seconds":3}'
    ])
    s.sky.hear('没有报错了叫我')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(s.asked.length).toBeGreaterThanOrEqual(2)
    expect(s.asked[0]).toContain('editor_scene_tree')
    expect(s.asked[0]).not.toContain('godot_check')
    expect(s.tools.run).not.toHaveBeenCalled()
    s.sky.close()
  })

  it('读了看不出来，下次告诉它换一个', async () => {
    const s = setup([
      'watch "帧率到 60" then "叫我"\ndone',
      'godot editor_scene_tree {}',
      'unsure',
      'no'
    ])
    s.sky.hear('帧率到 60 叫我')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(s.asked[2]).toContain('换一个：godot editor_scene_tree {}')
    s.sky.close()
  })

  it('盯着的条件画面上看不出来，会先用只读工具查一次', async () => {
    const s = setup([
      'watch "帧率到 60" then "叫我"\ndone',
      'godot editor_scene_tree {}',
      'yes',
      'say "到了"\ndone'
    ])
    s.sky.hear('帧率到 60 叫我')
    await vi.advanceTimersByTimeAsync(12_000)
    expect(s.asked[1]).toContain('帧率 60')
    expect(s.sent).toContainEqual({ type: 'say', text: '到了' })
    s.sky.close()
  })
})

it('关思考：Claude 不传才是关，关不掉的用最低档；别家传 off', () => {
  expect(quietest({ api: 'anthropic-messages' })).toBeUndefined()
  expect(quietest({ api: 'anthropic-messages', thinkingLevelMap: { off: null } })).toBe('low')
  expect(quietest({ api: 'openai-completions' })).toBe('off')
  expect(quietest({ api: 'openai-responses', thinkingLevelMap: { off: null } })).toBe('low')
})

it('用户的改动带事务编号', () => {
  expect(
    userEdits({
      entries: [
        {
          id: '7',
          title: '移动',
          objects: [{ name: '门', class: 'Actor' }],
          properties: ['Z = 200']
        }
      ]
    })
  ).toEqual(['7|移动：门（Actor）：Z = 200'])
})

it('有看得懂图的模型就只在它们里面挑，对话选的排最前', () => {
  const settings = {
    roles: {
      chat: { providerId: 'p', modelId: 'text' },
      vision: { providerId: 'p', modelId: 'see' },
      agent: { providerId: 'p', modelId: 'big' }
    },
    providers: [
      {
        id: 'p',
        kind: 'chat',
        models: [{ id: 'text' }, { id: 'see' }, { id: 'big', supportsVision: true }]
      }
    ]
  } as unknown as AiProviderSettings
  const picked = candidates(settings, { providerId: 'p', modelId: 'big' })
  expect(picked.map((mind) => mind.binding.modelId)).toEqual(['big', 'see'])
  // 没指定用途的，标价低的先进来测
  const priced = candidates(settings, undefined, (id) => (id === 'big' ? 1 : undefined))
  expect(priced.map((mind) => mind.binding.modelId)).toContain('big')
})
