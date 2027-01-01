/** @vitest-environment node */
import { describe, expect, it } from 'vitest'
import { createSpeechCorrector } from './speechCorrection'
import { GODOT_TERMS } from './godotTerms'

const godot = createSpeechCorrector(GODOT_TERMS)

describe('预置的 Godot 术语', () => {
  it.each([
    ['给 character body 2d 写一段 gd script', '给 CharacterBody2D 写一段 GDScript'],
    ['新建一个 node three d', '新建一个 Node3D'],
    ['把animationplayer拖进来', '把AnimationPlayer拖进来'],
    ['把 animation playerer 拖进来', '把 AnimationPlayer 拖进来'],
    ['用 C sharp 写', '用 C# 写'],
    ['加一张发线贴图', '加一张法线贴图']
  ])('%s', (heard, expected) => {
    expect(godot(heard)).toBe(expected)
  })

  it.each([
    '统计一下行为数据',
    'keep singing about bananas in this area, then tween the first node',
    '把这个文件夹清空',
    '找一张荷兰图书馆和芬兰图片',
    '换掉投篮图标',
    "We're tracing a line",
    'should it act or wait',
    'we stay three nights',
    'the lamp casts two shadows',
    ''
  ])('正常的话一个字不动：%s', (text) => {
    expect(godot(text)).toBe(text)
  })

  it('改过的再改一遍不会变：中间结果和终稿走的是同一套', () => {
    for (const { term, heard } of GODOT_TERMS) {
      for (const form of [term, ...heard]) expect(godot(godot(form))).toBe(godot(form))
      expect(godot(term)).toBe(term)
    }
  })
})

describe('createSpeechCorrector', () => {
  it('英文按整词，中文按字，长的优先', () => {
    const correct = createSpeechCorrector([
      { term: 'BP_Door', heard: ['门蓝图', '大门蓝图'] },
      { term: 'Rig', heard: [] }
    ])
    expect(correct('打开大门蓝图，再打开门蓝图')).toBe('打开BP_Door，再打开BP_Door')
    expect(correct('rig trigger rigid')).toBe('Rig trigger rigid')
  })

  it('换出来的字不会接着被别的词条换掉', () => {
    const correct = createSpeechCorrector([
      { term: '乙', heard: ['甲'] },
      { term: '丙', heard: ['乙'] }
    ])
    expect(correct('甲乙')).toBe('乙丙')
  })

  it('用户加的盖过预置的', () => {
    const correct = createSpeechCorrector([
      ...GODOT_TERMS,
      { term: 'GD_Script', heard: ['gdscript'] }
    ])
    expect(correct('gdscript')).toBe('GD_Script')
  })

  it('空词表原样返回，特殊字符不当正则', () => {
    expect(createSpeechCorrector([])('随便说')).toBe('随便说')
    expect(createSpeechCorrector([{ term: '$&(.*)', heard: ['点星'] }])('说点星吧')).toBe(
      '说$&(.*)吧'
    )
  })
})
