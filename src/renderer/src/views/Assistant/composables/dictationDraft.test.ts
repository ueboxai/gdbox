import { describe, expect, it } from 'vitest'
import { createDictationDraft, type DictationDraft } from './dictationDraft'

function setup(
  text = '',
  caret: number | null = null
): { box: { text: string; caret: number | null }; draft: DictationDraft } {
  const box = { text, caret }
  const draft = createDictationDraft({
    read: () => box.text,
    save: (value) => {
      box.text = value
    },
    caret: () => box.caret
  })
  return { box, draft }
}

describe('听写回填草稿', () => {
  it('中间结果就地改写，定稿后下一句往后接', () => {
    const { box, draft } = setup()
    draft.write('打开', false)
    draft.write('打开蓝图', false)
    expect(box.text).toBe('打开蓝图')
    draft.write('打开蓝图。', true)
    draft.write('然后', false)
    expect(draft.write('然后编译。', true)).toBe(10)
    expect(box.text).toBe('打开蓝图。然后编译。')
  })

  it('从光标处写进已有草稿，前后的字都不动', () => {
    const { box, draft } = setup('把改成红色', 1)
    draft.write('材', false)
    draft.write('材质', true)
    expect(box.text).toBe('把材质改成红色')
  })

  it('西文之间补空格，改写时空格不重复累加', () => {
    const { box, draft } = setup('open world', 4)
    draft.write('the', false)
    draft.write('the big', false)
    draft.write('the big', true)
    expect(box.text).toBe('open the big world')
  })

  it('边说边在前面加字：还没定稿的那段照样被替换，不会重复', () => {
    const { box, draft } = setup()
    draft.write('删掉灯', false)
    box.text = `请${box.text}`
    draft.write('删掉灯光', true)
    expect(box.text).toBe('请删掉灯光')
  })

  it('用户删掉了没定稿的字：定稿写在光标处', () => {
    const { box, draft } = setup()
    draft.write('第一句', true)
    draft.write('错的', false)
    box.text = '第一句'
    box.caret = 3
    draft.write('对的', true)
    expect(box.text).toBe('第一句对的')
  })

  it('一轮结束后重新开始，不会改写上一轮留下的字', () => {
    const { box, draft } = setup()
    draft.write('上一轮', false)
    draft.reset()
    box.caret = 3
    draft.write('新一轮', true)
    expect(box.text).toBe('上一轮新一轮')
  })
})
