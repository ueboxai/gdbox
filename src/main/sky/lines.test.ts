/** @vitest-environment node */
import { describe, expect, it } from 'vitest'
import { instant } from './instant'
import { LineStream, acts, parseLine } from './lines'

describe('快脑指令', () => {
  it('目标可以是名字加位置、编号或画面上的点', () => {
    expect(parseLine('circle "模拟生成命中事件" in "细节 > 碰撞" "在这里" id=hit keep')).toEqual({
      do: 'draw',
      kind: 'circle',
      target: { by: 'name', name: '模拟生成命中事件', within: '细节 > 碰撞' },
      text: '在这里',
      id: 'hit',
      keep: true
    })
    expect(parseLine('drag "立方体" in "放置Actor" panel to @500,400')).toMatchObject({
      from: { by: 'name', name: '立方体', within: '放置Actor' },
      to: { by: 'point', x: 500, y: 400 }
    })
    expect(parseLine('godot_spawn {"instances":[]}')).toEqual({
      do: 'godot',
      tool: 'godot_spawn',
      args: { instances: [] }
    })
    expect(parseLine('click #u12')).toMatchObject({ target: { by: 'ref', ref: 'u12' }, count: 1 })
    expect(parseLine('dclick @500,20.5')).toMatchObject({
      target: { by: 'point', x: 500, y: 20.5 },
      count: 2
    })
  })

  it('画的东西可以起中文名，加不加引号都认', () => {
    for (const id of ['猪脸', '"猪脸"']) {
      expect(parseLine(`pen @1,2 @3,4 id=${id} keep`)).toMatchObject({ id: '猪脸', keep: true })
    }
    for (const name of ['猪脸', '"猪脸"', 'id=猪脸', 'id="猪脸"']) {
      expect(parseLine(`erase ${name}`)).toEqual({ do: 'erase', id: '猪脸' })
    }
    for (const all of ['erase', 'erase all', 'erase "all"']) {
      expect(parseLine(all)).toEqual({ do: 'erase' })
    }
    expect(() => parseLine('pen @1,2 @3,4 id=')).toThrow('id=')
  })

  it('名字写在坐标前面、点画出屏幕边、用两个点画箭头和框都认', () => {
    const points = [
      { x: 1, y: 2 },
      { x: 1080, y: -4 }
    ]
    const drawn = { do: 'pen', points, id: 'a', keep: true }
    expect(parseLine('pen id="a" keep @1,2 @1080,-4')).toEqual(drawn)
    expect(parseLine('pen id=a @1,2 @1080,-4 keep')).toEqual(drawn)
    expect(parseLine('arrow @250,580 @900,580 "从左到右"')).toEqual({
      do: 'draw',
      kind: 'arrow',
      target: { by: 'point', x: 250, y: 580 },
      to: { x: 900, y: 580 },
      text: '从左到右',
      keep: false
    })
    expect(parseLine('circle id=脸 "保存" "在这里"')).toMatchObject({
      target: { by: 'name', name: '保存' },
      text: '在这里',
      id: '脸'
    })
    // 指着界面的和要动手的，点必须在画面里
    expect(() => parseLine('circle @1080,20')).toThrow('0 到 1000')
    expect(() => parseLine('click @1080,20')).toThrow('0 到 1000')
    expect(() => parseLine('pen @1,2 "字"')).toThrow('两个点')
  })

  it('文字里的引号、换行和像指令的内容都留在文字里', () => {
    expect(parseLine('type "他说\\"好\\"\\nclick #1" into "搜索"')).toEqual({
      do: 'type',
      text: '他说"好"\nclick #1',
      target: { by: 'name', name: '搜索' }
    })
  })

  it('Godot 工具带嵌套参数', () => {
    expect(parseLine('godot godot_set_property {"a":{"b":[1,2]},"t":"x } y"}')).toEqual({
      do: 'godot',
      tool: 'godot_set_property',
      args: { a: { b: [1, 2] }, t: 'x } y' }
    })
  })

  it.each([
    'click',
    'click "没收尾',
    'click @1200,3',
    'teach "点这里"',
    'click "a" "b"',
    'rm -rf',
    'godot x {坏的}',
    'scroll 左'
  ])('写错的不猜：%s', (raw) => {
    expect(() => parseLine(raw)).toThrow()
  })

  it('一行写完才交出来，坏行带错因且不影响后面的行', () => {
    const stream = new LineStream()
    expect(stream.push('say "我')).toEqual([])
    expect(stream.push('来"\nfly away\nclick "编')).toEqual([
      { ok: true, line: { do: 'say', text: '我来' } },
      { ok: false, raw: 'fly away', error: '没有 fly 这条指令' }
    ])
    expect(stream.push('译"')).toEqual([])
    expect(stream.end()).toMatchObject([{ ok: true, line: { do: 'click' } }])
  })

  it('说和画不算动手，其余会改东西的都算', () => {
    expect(acts(parseLine('box "编译"')!)).toBe(false)
    expect(acts(parseLine('say "好"')!)).toBe(false)
    expect(acts(parseLine('press ctrl+s')!)).toBe(true)
    expect(acts(parseLine('task "做个门"')!)).toBe(true)
  })
})

describe('短指令', () => {
  it.each(['停', '停一下。', '等等！', '算了', 'Stop.', '先停下吧'])('%s 是停', (text) => {
    expect(instant(text)).toEqual({ kind: 'stop' })
  })

  it.each([
    ['帮我保存一下吧', { do: 'press', chord: 'ctrl+s' }],
    ['往下滚', { do: 'scroll', direction: 'down', pages: 1 }],
    ['全部保存', { do: 'godot', tool: 'editor_save_all', args: {} }],
    ['把标记擦掉', { do: 'erase' }]
  ])('%s', (text, line) => {
    expect(instant(text)).toEqual({ kind: 'lines', lines: [line] })
  })

  it('撤回先切到 Godot，不按给最前面的别的程序', () => {
    expect(instant('撤回刚才那步')).toEqual({
      kind: 'lines',
      lines: [
        { do: 'focus', app: 'Godot' },
        { do: 'press', chord: 'ctrl+z' }
      ]
    })
  })

  it.each([
    '往下滚，找到碰撞',
    '保存成新的蓝图',
    '停车场的灯调暗',
    '取消勾选碰撞',
    '撤销的快捷键是什么'
  ])('还有别的意思就交给模型：%s', (text) => expect(instant(text)).toBeUndefined())
})
