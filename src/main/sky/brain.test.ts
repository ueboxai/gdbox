/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SkyFrame, SkyInk, SkyTarget } from '../../shared/sky'
import { SkyBrain, type BrainDeps, type BrainMessage } from './brain'
import { ViewRevoked, type SkyActResult, type SkyEye } from './contracts'

const target = (name: string, extra: Partial<SkyTarget> = {}): SkyTarget => ({
  id: name,
  source: 'ue',
  name,
  role: 'button',
  rect: { x: 100, y: 200, width: 80, height: 20 },
  ...extra
})

const frame: SkyFrame = {
  id: 1,
  at: 0,
  displayId: 1,
  width: 960,
  height: 540,
  bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
  jpeg: new Uint8Array(),
  changed: 1
}

type Reply = string | ((signal: AbortSignal) => AsyncIterable<string>)

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function setup(replies: Reply[]) {
  const log: string[] = []
  const seen: BrainMessage[][] = []
  const take = new Set<() => void>()
  const release = new Set<() => void>()
  let userActive = false
  const known = new Map<string, SkyTarget[]>()
  const deps = {
    eye: {
      start: vi.fn(),
      stop: vi.fn(),
      running: true,
      latest: () => frame,
      recent: () => [],
      settle: vi.fn(async (): ReturnType<SkyEye['settle']> => ({ changed: true, frame }))
    },
    finder: {
      windows: vi.fn(async () => []),
      at: vi.fn(async () => undefined as SkyTarget | undefined),
      find: vi.fn(async (query: { name: string; reveal?: boolean }) => {
        return known.get(query.name) ?? [target(query.name)]
      }),
      track: vi.fn(async (item: SkyTarget) => item as SkyTarget | undefined)
    },
    pen: {
      draw: vi.fn(async (ink: { kind: string }) => void log.push(`draw ${ink.kind}`)),
      erase: vi.fn(),
      clear: vi.fn(() => void log.push('clear')),
      fly: vi.fn(async (_rect: unknown, label?: string) => void log.push(`fly ${label}`)),
      hideCursor: vi.fn(),
      list: () => []
    },
    hands: {
      click: vi.fn(async (item: SkyTarget) => {
        log.push(`click ${item.name}`)
        return { ok: true, detail: '点了' }
      }),
      type: vi.fn(async () => ({ ok: true, detail: '输入了' })),
      press: vi.fn(async (chord: string): Promise<SkyActResult> => {
        log.push(`press ${chord}`)
        return { ok: true, detail: '按了' }
      }),
      scroll: vi.fn(async () => ({ ok: true, detail: '滚了' })),
      drag: vi.fn(async () => ({ ok: true, detail: '拖了' })),
      focus: vi.fn(async () => ({ ok: true, detail: '切了' }))
    },
    takeover: {
      guard: vi.fn(),
      idle: vi.fn(async () => true),
      expect: vi.fn(),
      get userActive() {
        return userActive
      },
      onTake: (fn: () => void) => {
        take.add(fn)
        return () => take.delete(fn)
      },
      onRelease: (fn: () => void) => {
        release.add(fn)
        return () => release.delete(fn)
      },
      start: vi.fn(),
      stop: vi.fn()
    },
    think: vi.fn(({ messages, signal }: { messages: BrainMessage[]; signal: AbortSignal }) => {
      seen.push(messages)
      const reply = replies.shift() ?? 'done'
      if (typeof reply !== 'string') return reply(signal)
      return (async function* () {
        yield reply
      })()
    }),
    seesImages: () => true,
    pointer: () => ({ x: 5, y: 5 }),
    focus: async () => '',
    tools: {
      risk: (name: string) =>
        (({ read: 'safe', set: 'mutating', wipe: 'destructive' }) as const)[
          name as 'read' | 'set' | 'wipe'
        ],
      run: vi.fn(async (name: string) => {
        log.push(`godot ${name}`)
        return { ok: true, detail: `${name} 的结果` }
      })
    },
    say: vi.fn((text: string) => void log.push(`say ${text}`)),
    dispatch: vi.fn(async () => ({ ok: true, detail: '派出去了' })),
    stopTasks: vi.fn(() => void log.push('stopTasks')),
    countdown: vi.fn(async (text: string) => {
      log.push(`countdown ${text}`)
      return true
    }),
    remember: vi.fn(async () => undefined),
    skill: vi.fn(async () => ({ ok: true, detail: '好' })),
    phase: vi.fn()
  }
  return {
    deps,
    brain: new SkyBrain(deps as unknown as BrainDeps),
    log,
    seen,
    known,
    take: () => {
      userActive = true
      take.forEach((fn) => fn())
    },
    release: () => {
      userActive = false
      release.forEach((fn) => fn())
    }
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const tick = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

describe('边听边做', () => {
  it('半句话稳定后先想先找位置，整句一致才动手，且不重新问模型', async () => {
    const t = setup(['circle "碰撞预设"\nsay "在这里"\ndone'])
    t.brain.hearPartial('碰撞预设在哪')
    await tick(400)
    expect(t.deps.think).toHaveBeenCalledOnce()
    expect(t.deps.finder.find).toHaveBeenCalledWith(
      expect.objectContaining({ reveal: false }),
      expect.anything()
    )
    expect(t.log).toEqual([])
    await t.brain.hear('碰撞预设在哪？')
    expect(t.log).toEqual(['draw circle', 'say 在这里'])
    expect(t.deps.think).toHaveBeenCalledOnce()
  })

  it('说到一半改口：预备的整份作废，不执行也不进历史', async () => {
    const t = setup(['godot wipe {}\ndone', 'say "好"\ndone'])
    t.brain.hearPartial('把灯全删了')
    await tick(400)
    await t.brain.hear('把灯全删了，算了，先调暗一点')
    expect(t.deps.tools.run).not.toHaveBeenCalled()
    expect(t.log).toEqual(['say 好'])
    expect(JSON.stringify(t.seen[1])).not.toContain('wipe')
  })

  it.each(['-1.5', '1.5', '-15', '+15'])('终稿把 15 改成 %s 时只执行新参数', async (value) => {
    const t = setup(['godot set {"z":15}\ndone', `godot set {"z":${Number(value)}}\ndone`])
    t.brain.hearPartial('把高度改成15')
    await tick(400)
    expect(t.deps.think).toHaveBeenCalledOnce()
    await t.brain.hear(`把高度改成${value}`)
    expect(t.seen[1][0].text).toContain(`把高度改成${value}`)
    expect(t.deps.tools.run).toHaveBeenCalledOnce()
    expect(t.deps.tools.run).toHaveBeenCalledWith('set', { z: Number(value) }, expect.anything())
  })

  it('稳定前就判定为杂音，不再启动预备任务', async () => {
    const t = setup(['godot set {}'])
    t.brain.hearPartial('咳咳')
    await tick(40)
    t.brain.speechIgnored()
    await tick(400)
    expect(t.deps.think).not.toHaveBeenCalled()
    expect(t.brain.busy).toBe(false)
  })

  it('被判成杂音的预备直接丢掉', async () => {
    const t = setup(['godot set {}'])
    t.brain.hearPartial('咳咳')
    await tick(400)
    t.brain.speechIgnored()
    await tick(50)
    expect(t.log).toEqual([])
    expect(t.brain.busy).toBe(false)
    // 报了「在想」就会占住全局 Esc，没人来收
    expect(t.deps.phase).not.toHaveBeenCalled()
  })
})

describe('边想边动手', () => {
  it('倒数只管紧接着的那一个动作，后面的删除要重新倒数', async () => {
    const t = setup(['countdown "发送消息"\nclick "发送"\ngodot wipe {}\ndone'])
    await t.brain.hear('发出去再把旧的删了')
    expect(t.deps.countdown).toHaveBeenCalledTimes(2)
    expect(t.log.indexOf('countdown wipe')).toBeLessThan(t.log.indexOf('godot wipe'))
    expect(t.log).toContain('godot wipe')
  })

  it('第一行写完就执行，不等后面写完；点之前先飞过去再核对位置', async () => {
    let finish = (): void => undefined
    const t = setup([
      async function* () {
        yield 'click "编译"\n'
        await new Promise<void>((resolve) => (finish = resolve))
        yield 'done'
      }
    ])
    const moved = target('编译', { rect: { x: 300, y: 200, width: 80, height: 20 } })
    t.deps.finder.track.mockResolvedValue(moved)
    const run = t.brain.hear('编译一下')
    await tick()
    expect(t.log).toEqual(['fly 编译', 'click 编译'])
    expect(t.deps.hands.click.mock.calls[0][0]).toEqual(moved)
    finish()
    await run
  })

  it('一步没成，后面几行不执行，带错因再想', async () => {
    const t = setup(['click "保存"\nclick "关闭"\ndone', 'say "没找到"\ndone'])
    t.known.set('保存', [])
    await t.brain.hear('保存然后关掉')
    expect(t.deps.hands.click).not.toHaveBeenCalled()
    expect(t.seen[1].at(-1)?.text).toContain('没成｜click "保存"｜界面上没有找到「保存」')
  })

  it('名字没对上时把最像的几个交给模型认', async () => {
    const t = setup(['circle "游戏模式重写"\ndone', 'circle "游戏模式重载"\ndone'])
    t.deps.finder.find.mockImplementationOnce(
      async (query: { name: string; near?: (paths: string[]) => void }) => {
        query.near?.(['世界场景设置 > 游戏模式 > 游戏模式重载'])
        return []
      }
    )
    await t.brain.hear('圈出游戏模式重写')
    expect(t.seen[1].at(-1)?.text).toContain('名字最像的：世界场景设置 > 游戏模式 > 游戏模式重载')
    expect(t.log).toContain('draw circle')
  })

  it('只切窗口、只看不动：告诉它画面已经是新的，别再看一遍', async () => {
    const t = setup(['focus "Godot 编辑器"\nlook', 'click "保存"\ndone'])
    t.deps.finder.windows.mockResolvedValue([
      { app: 'Godot.exe', title: 'Godot 编辑器', visible: true, bounds: frame.bounds }
    ] as never)
    await t.brain.hear('保存一下这个蓝图')
    expect(t.seen[1].at(-1)?.text).toContain('画面已经是最新的')
  })

  it('分很多笔的画：每一笔都画，写坏一笔就告诉模型后面的没画', async () => {
    const t = setup([
      'pen @1,2 @3,4 id=猪脸 keep\npen @5,6 id=左耳\npen @7,8 @9,9 id=右耳 keep\ndone',
      'pen @5,6 @6,7 id=左耳 keep\npen @7,8 @9,9 id=右耳 keep\ndone'
    ])
    await t.brain.hear('画只小猪')
    expect(t.log).toEqual(['draw pen', 'draw pen', 'draw pen'])
    expect(t.seen[1].at(-1)!.text).toContain('后面的都没有执行')
    expect(t.seen[1].at(-2)!.text).toContain('id="猪脸" keep')
  })

  it('两个点画的箭头从起点到终点，圆正好占满两个角', async () => {
    const t = setup(['arrow @100,500 @900,500 "过去"\ncircle @200,200 @400,400 id=脸\ndone'])
    await t.brain.hear('画个箭头和圆')
    const [[line], [ring]] = t.deps.pen.draw.mock.calls as unknown as [SkyInk][]
    const at = (x: number, y: number): { x: number; y: number } => ({
      x: frame.bounds.x + (x / 1000) * frame.bounds.width,
      y: frame.bounds.y + (y / 1000) * frame.bounds.height
    })
    expect(line).toMatchObject({ kind: 'pen', text: '过去' })
    expect(line.points!.slice(0, 2)).toEqual([at(100, 500), at(900, 500)])
    const [from, to] = [at(200, 200), at(400, 400)]
    expect(ring).toMatchObject({
      id: '脸',
      rect: { ...from, width: to.x - from.x, height: to.y - from.y }
    })
  })

  it('写错的行告诉模型哪里错，不猜着执行', async () => {
    const t = setup(['我来点一下\nclick "保存"', 'done'])
    await t.brain.hear('保存一下这个蓝图')
    expect(t.deps.hands.click).not.toHaveBeenCalled()
    expect(t.seen[1].at(-1)?.text).toContain('写法不对')
  })

  it('点完说做完了但画面没变：不认，再看一眼', async () => {
    const t = setup(['click "编译"\ndone', 'say "按钮是灰的"\ndone'])
    t.deps.eye.settle.mockResolvedValueOnce({ changed: false, frame })
    await t.brain.hear('编译')
    expect(t.seen[1].at(-1)?.text).toContain('动作之后画面没有变化')
  })

  it('同样的办法没用就停下说清楚，不会一直试', async () => {
    const t = setup(Array.from({ length: 30 }, () => 'click "编译"'))
    t.deps.eye.settle.mockResolvedValue({ changed: false, frame })
    await t.brain.hear('编译')
    expect(t.deps.hands.click.mock.calls.length).toBeLessThanOrEqual(3)
    expect(t.log.at(-1)).toContain('没有反应')
  })

  it('画面上的点按那张图的位置换算，副屏在左边也对', async () => {
    const t = setup(['circle @500,500\ndone'])
    await t.brain.hear('圈中间那个图标')
    expect(t.deps.finder.at).toHaveBeenLastCalledWith({ x: -960, y: 540 }, expect.anything())
  })

  it('圈没有名字的一个点：不让标记去跟，跟不到会马上被擦掉；认得出的照样跟', async () => {
    const t = setup(['circle @500,500\ndone', 'circle @500,500\ndone'])
    await t.brain.hear('圈中间那个图标')
    t.deps.finder.at.mockResolvedValue(target('场景', { source: 'ocr' }))
    await t.brain.hear('再圈一次')
    const followed = t.deps.pen.draw.mock.calls.map((call) => (call as unknown[])[1])
    expect(followed).toEqual([undefined, expect.objectContaining({ name: '场景' })])
  })

  it('同名的有几个：鼠标指着谁就是谁，没指就让模型用编号挑', async () => {
    const t = setup(['click "可见"\ndone', 'click #u1\ndone'])
    const far = target('可见', { id: 'b', rect: { x: 0, y: 900, width: 50, height: 20 } })
    t.known.set('可见', [target('可见', { id: 'a', path: '细节 > 渲染' }), far])
    await t.brain.hear('勾上可见')
    expect(t.seen[1].at(-1)?.text).toContain('#u1 可见（细节 > 渲染）')
    expect(t.deps.hands.click.mock.calls[0][0]).toMatchObject({ id: 'a' })
  })
})

describe('没对准的名字', () => {
  it('要「保存」只有「保存全部」：不点，让模型看清楚再用编号；画圈可以直接画', async () => {
    const t = setup(['click "保存"\ndone', 'click #u1\ndone', 'circle "保存"\ndone'])
    t.known.set('保存', [target('保存全部', { id: 'a', partial: true })])
    await t.brain.hear('点保存')
    expect(t.seen[1].at(-1)?.text).toContain('没有正好叫「保存」的，名字里带它的有：#u1 保存全部')
    expect(t.deps.hands.click).toHaveBeenCalledOnce()
    await t.brain.hear('圈一下保存')
    expect(t.deps.pen.draw).toHaveBeenCalledOnce()
  })

  it('有正好同名的就不看只是带着它的', async () => {
    const t = setup(['click "同意"\ndone'])
    t.known.set('同意', [
      target('不同意', { id: 'no', partial: true }),
      target('同意', { id: 'yes', rect: { x: 300, y: 0, width: 50, height: 20 } })
    ])
    await t.brain.hear('点同意')
    expect(t.deps.hands.click.mock.calls[0][0]).toMatchObject({ id: 'yes' })
  })
})

describe('打断和接手', () => {
  it('用户开口就停在下一步之前，是杂音就接着做', async () => {
    const t = setup(['press f7\npress ctrl+s\ndone'])
    t.deps.hands.press.mockImplementationOnce(async () => {
      t.brain.speechStarted()
      return { ok: true, detail: '按了' }
    })
    const run = t.brain.hear('编译并保存这个蓝图')
    await tick(100)
    expect(t.deps.hands.press).toHaveBeenCalledOnce()
    t.brain.speechIgnored()
    await run
    expect(t.deps.hands.press).toHaveBeenCalledTimes(2)
  })

  it('最后一次定位期间接管，不发送已经准备好的点击', async () => {
    const t = setup(['click "编译"\ndone', 'done'])
    t.deps.finder.track.mockImplementationOnce(async (item) => {
      t.take()
      return item
    })
    const run = t.brain.hear('点编译')
    await tick(100)
    expect(t.deps.hands.click).not.toHaveBeenCalled()
    t.release()
    await run
    expect(t.deps.think).toHaveBeenCalledTimes(2)
    expect(t.deps.hands.click).not.toHaveBeenCalled()
  })

  it('用户动鼠标：剩下的作废，等他停手后按新画面重想', async () => {
    const t = setup(['press f7\npress ctrl+s\ndone', 'say "接着来"\ndone'])
    t.deps.hands.press.mockImplementationOnce(async () => {
      t.take()
      return { ok: true, detail: '按了' }
    })
    const run = t.brain.hear('编译并保存这个蓝图')
    await tick(100)
    expect(t.deps.think).toHaveBeenCalledOnce()
    t.release()
    await run
    expect(t.deps.hands.press).toHaveBeenCalledOnce()
    expect(t.seen[1].at(-1)?.text).toContain('用户刚才自己动了鼠标')
  })

  it('插话后历史里留着已经做过的和正在做的，不会再交出去一遍', async () => {
    const t = setup(['task "门" "做一个门"\npress f7\ndone', 'done'])
    t.deps.hands.press.mockImplementationOnce(
      (...args: unknown[]) =>
        new Promise((_, reject) => {
          const signal = args[2] as AbortSignal
          signal.addEventListener('abort', () => reject(signal.reason))
        })
    )
    void t.brain.hear('做个门再编译')
    await tick()
    await t.brain.hear('窗户也要')
    const told = t.seen[1].map((message) => message.text)
    expect(told).toContain('task "门" "做一个门"\npress f7')
    expect(told.join('\n')).toContain('成｜task "门" "做一个门"｜派出去了')
    expect(told.join('\n')).toContain('press f7｜做到一半被打断')
  })

  it('写到一半画面不许看了：写完的行照做，半行不做，带着新画面再想', async () => {
    const t = setup([
      async function* () {
        yield 'say "在填"\ntype "abc"'
        throw new ViewRevoked('画面没了')
      },
      'say "好"\ndone'
    ])
    await t.brain.hear('把名字改成 abc')
    expect(t.deps.hands.type).not.toHaveBeenCalled()
    expect(t.log).toEqual(['say 在填', 'say 好'])
    expect(t.seen[1].at(-1)?.text).toContain('写到一半的那行没有执行')
  })

  it('插话后模型看得到前一件事没做完', async () => {
    const t = setup([
      async function* (signal) {
        yield 'godot set {}\n'
        await new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason))
        )
      },
      'say "三盏"\ndone'
    ])
    void t.brain.hear('把灯都调暗')
    await tick()
    await t.brain.hear('现在有几盏灯')
    const told = t.seen[1].map((message) => message.text).join('\n')
    expect(told).toContain('把灯都调暗')
    expect(told).toContain('被打断了，还没做完')
  })

  it('叫停之后再问别的，模型知道那件事不用接着做', async () => {
    const t = setup([
      async function* (signal) {
        yield 'say "先说第一点"\n'
        await new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason))
        )
      },
      'say "好"\ndone'
    ])
    void t.brain.hear('讲讲光照')
    await tick()
    t.brain.stop()
    await tick()
    await t.brain.hear('窗口菜单在哪')
    const told = t.seen[1].map((message) => message.text).join('\n')
    expect(told).toContain('用户叫停了')
    expect(told).not.toContain('还没做完')
  })

  it('要圈的在编辑器里，编辑器被别的窗口挡着：先切到前面再圈', async () => {
    const t = setup(['circle "窗口"\ndone'])
    t.known.set('窗口', [target('窗口', { windowId: 7, covered: true })])
    t.deps.finder.windows.mockResolvedValue([{ windowId: 7 }] as never)
    t.deps.finder.track.mockResolvedValue(target('窗口', { windowId: 7 }))
    await t.brain.hear('圈出窗口菜单')
    expect(t.deps.hands.focus).toHaveBeenCalledOnce()
    expect(t.deps.finder.track).toHaveBeenCalled()
    expect(t.log).toContain('draw circle')
  })

  it.each([
    'routine record "灯光规范"\nsay "你来做"',
    'watch "编译完成" then "叫我"',
    'task "楼梯" "搭十级楼梯"'
  ])('交代出去就完的，忘了写 done 也不再问一轮：%s', async (reply) => {
    const t = setup([reply, 'look'])
    await t.brain.hear('来吧')
    expect(t.seen).toHaveLength(1)
  })

  it('只看着不动手，看两轮就收，不说没做成', async () => {
    const t = setup(['say "我看着"\nlook', 'look', 'look', 'look'])
    await t.brain.hear('看我做')
    expect(t.seen).toHaveLength(2)
    expect(t.log).toEqual(['say 我看着'])
  })

  it('图标格子和它的字同名算一个；真有两个就报各自的位置', async () => {
    const t = setup(['dclick "BP_A" in "内容浏览器"\n', 'done', 'dclick "BP_A"\n', 'done'])
    const tile = target('BP_A', { id: 'tile', rect: { x: -1000, y: 200, width: 100, height: 140 } })
    const text = target('BP_A', { id: 'text', rect: { x: -980, y: 310, width: 60, height: 20 } })
    t.known.set('BP_A', [text, tile])
    await t.brain.hear('打开它')
    expect(t.deps.hands.click.mock.calls[0][0]).toMatchObject({ id: 'tile' })
    expect(t.seen[1].map((message) => message.text)).toContain('dclick "BP_A" in "内容浏览器"')
    t.known.set('BP_A', [tile, { ...tile, id: 'far', rect: { ...tile.rect, y: 600 } }])
    await t.brain.hear('再打开一次')
    expect(t.seen[3].at(-1)?.text).toMatch(/@505,250；#u\d+ BP_A @505,620/)
  })

  it('只是点它，编辑器挡着也不抢到前面', async () => {
    const t = setup(['click "投射阴影"\ndone'])
    t.known.set('投射阴影', [target('投射阴影', { covered: true })])
    await t.brain.hear('打开投射阴影')
    expect(t.deps.hands.focus).not.toHaveBeenCalled()
    expect(t.log).toEqual(['click 投射阴影'])
  })

  it('没找到而编辑器最小化着：告诉模型先还原它', async () => {
    const t = setup(['circle "投射阴影"\n', 'done'])
    t.known.set('投射阴影', [])
    t.deps.finder.windows.mockResolvedValue([
      { app: 'Godot.exe', title: '我的工程', minimized: true }
    ] as never)
    await t.brain.hear('圈出投射阴影')
    expect(t.seen[1].at(-1)?.text).toContain('「我的工程」最小化了')
  })

  it.each(['语音叫停', '按键叫停', '改口'])('上一条还在收尾时%s，排队的保存也作废', async (how) => {
    const t = setup(['godot set {}\ndone'])
    const pending = Promise.withResolvers<{ ok: boolean; detail: string }>()
    t.deps.tools.run.mockReturnValueOnce(pending.promise)
    const first = t.brain.hear('调暗主灯')
    await tick()
    expect(t.deps.tools.run).toHaveBeenCalledOnce()
    const save = t.brain.hear('保存')
    await tick(20)
    const next =
      how === '按键叫停' ? t.brain.stop() : t.brain.hear(how === '改口' ? '向下滚' : '停')
    pending.resolve({ ok: true, detail: '已调暗' })
    await Promise.all([first, save, next])
    expect(t.deps.hands.press).not.toHaveBeenCalled()
    expect(t.deps.hands.scroll).toHaveBeenCalledTimes(how === '改口' ? 1 : 0)
    expect(t.brain.busy).toBe(false)
    await t.brain.hear('保存')
    expect(t.log.at(-1)).toBe('press ctrl+s')
  })

  it('说停：想的做的都停，后台的活也停', async () => {
    const t = setup([
      async function* (signal) {
        yield 'press f7\n'
        await new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason))
        )
      }
    ])
    const run = t.brain.hear('一直编译到通过')
    await tick()
    await t.brain.hear('停一下')
    await run
    expect(t.log).toEqual(['press f7', 'clear', 'stopTasks'])
    expect(t.brain.busy).toBe(false)
  })

  it('半句「停」就停下的，也记成用户叫停', async () => {
    const t = setup([
      async function* (signal) {
        yield 'press f7\n'
        await new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason))
        )
      },
      'done'
    ])
    const run = t.brain.hear('一直编译到通过')
    await tick()
    t.brain.hearPartial('停')
    await run
    await t.brain.hear('停')
    await t.brain.hear('现在几点')
    expect(t.seen[1].map((message) => message.text).join('\n')).toContain('用户叫停了')
  })

  it('擦不存在的标记要说没成', async () => {
    const t = setup(['erase "猪脸"\ndone', 'done'])
    await t.brain.hear('把猪脸擦了')
    expect(t.deps.pen.erase).not.toHaveBeenCalled()
    expect(t.seen[1].at(-1)!.text).toContain('没有叫「猪脸」的标记')
  })

  it('正在找要圈的东西时喊停：标记清掉，之后也不再画上去', async () => {
    const t = setup(['circle "编译" keep\ndone'])
    let found = (): void => undefined
    t.deps.finder.find.mockImplementationOnce(
      () => new Promise((resolve) => (found = () => resolve([target('编译')])))
    )
    const run = t.brain.hear('圈一下编译')
    await tick()
    t.brain.stop()
    found()
    await run
    expect(t.log).toEqual(['clear'])
  })
})

describe('兜底', () => {
  it('删除类工具一定倒数；喊停就整件事停', async () => {
    const t = setup(['godot wipe {}\ngodot set {}\ndone'])
    t.deps.countdown.mockResolvedValue(false)
    await t.brain.hear('清空关卡')
    expect(t.deps.tools.run).not.toHaveBeenCalled()
    expect(t.deps.think).toHaveBeenCalledOnce()
  })

  it('模型自己数过就不重复数', async () => {
    const t = setup(['countdown "删掉全部灯"\ngodot wipe {}\ndone'])
    await t.brain.hear('删灯')
    expect(t.deps.countdown).toHaveBeenCalledOnce()
    expect(t.log).toContain('godot wipe')
  })

  it('没有的工具不执行', async () => {
    const t = setup(['godot made_up {}', 'done'])
    await t.brain.hear('做点什么')
    expect(t.deps.tools.run).not.toHaveBeenCalled()
  })

  it('短指令不问模型', async () => {
    const t = setup([])
    await t.brain.hear('保存一下')
    expect(t.log).toEqual(['press ctrl+s'])
    expect(t.deps.think).not.toHaveBeenCalled()
  })

  it('撤回：先切到 Godot 编辑器再按，不按给最前面的别的程序，也不按给跑着的游戏', async () => {
    const t = setup([])
    const at = { visible: true, bounds: frame.bounds }
    t.deps.finder.windows.mockResolvedValue([
      { ...at, z: 9, windowId: 1, app: 'chrome.exe', title: 'Godot Engine 文档' },
      { ...at, z: 8, windowId: 2, app: 'Godot_v4.4.exe', title: '跳跃 (DEBUG)' },
      { ...at, z: 7, windowId: 3, app: 'Godot_v4.4.exe', title: 'main.tscn - 跳跃 - Godot Engine' }
    ] as never)
    await t.brain.hear('撤回')
    expect(t.deps.hands.focus.mock.calls).toEqual([
      [expect.objectContaining({ windowId: 3 }), expect.anything()]
    ])
    expect(t.deps.hands.press.mock.calls).toEqual([
      ['ctrl+z', expect.objectContaining({ windowId: 3 }), expect.anything()]
    ])
  })

  it('撤回时切不到 Godot：不按键，告诉用户没有执行', async () => {
    const t = setup([])
    await t.brain.hear('撤回')
    expect(t.deps.hands.press).not.toHaveBeenCalled()
    expect(t.log).toEqual(['say 没能切到 Godot，这一步没有执行。'])
  })

  it('短指令没看到变化：说给用户听的话，不念写给模型的结果', async () => {
    const t = setup([])
    t.deps.hands.press.mockResolvedValueOnce({ ok: false, state: 'sent', detail: '不要直接重做' })
    t.deps.eye.settle.mockResolvedValueOnce({ changed: false })
    await t.brain.hear('保存')
    expect(t.log).toEqual(['say 操作已发出，但画面没有变化，请确认结果。'])
  })

  it('眼睛关着：发出去的动作不算失败，后面接着做，也告诉模型不知道生效没有', async () => {
    const t = setup(['press f7\npress f8', 'done'])
    t.deps.eye.running = false
    t.deps.eye.settle.mockResolvedValue({ changed: false, blind: true })
    t.deps.hands.press.mockResolvedValue({ ok: false, state: 'sent', detail: '' })
    await t.brain.hear('编译再运行')
    expect(t.deps.hands.press).toHaveBeenCalledTimes(2)
    expect(t.seen[0].at(-1)?.text).toContain('用户关了看屏幕')
    const told = t.seen[1].at(-1)!.text
    expect(told).toContain('不确定｜press f7')
    expect(told).not.toContain('画面没有变化')
  })

  it('面板名写得不准：只按名字再找一遍', async () => {
    const t = setup(['click "编译" in "随便写的面板"\ndone'])
    const find = t.deps.finder.find
    const plain = find.getMockImplementation()!
    find.mockImplementation(async (query) => ('within' in query ? [] : plain(query)))
    await t.brain.hear('点编译')
    expect(t.deps.hands.click).toHaveBeenCalledOnce()
  })

  it('鼠标停在一大段正文上：只取开头，不把整段塞给模型', async () => {
    const t = setup(['done'])
    const long = '正文'.repeat(3_000)
    t.deps.finder.at.mockResolvedValue({
      ...t.known.values().next().value!,
      name: long,
      path: `窗口 > ${long}`
    } as never)
    await t.brain.hear('在吗')
    expect(JSON.stringify(t.seen[0]).length).toBeLessThan(1_000)
  })

  it('画面只随最后一条发，旧画面不重复发', async () => {
    const t = setup(['press f7', 'done'])
    await t.brain.hear('编译')
    expect(t.seen[1].filter((message) => message.frame)).toHaveLength(1)
    expect(t.seen[1].at(-1)?.frame).toBeDefined()
  })

  it('模型出错说出来，不闷着', async () => {
    const t = setup([
      // eslint-disable-next-line require-yield
      async function* () {
        throw new Error('额度用完了')
      }
    ])
    await t.brain.hear('编译')
    expect(t.log).toEqual(['say 额度用完了'])
    expect(t.brain.busy).toBe(false)
  })
})
