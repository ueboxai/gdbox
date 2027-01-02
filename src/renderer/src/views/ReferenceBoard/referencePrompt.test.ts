import { describe, expect, it } from 'vitest'
import type { ReferenceCandidate, ReferencePick } from '@core/shared/referenceBoard'
import { generationPrompt, replaceTags, tagsOf, type Picked } from './referencePrompt'

const name = (kind: string, n: number): string => (kind === 'image' ? '图' : '视频') + n
const use = (value: string): string => ({ light: '光影', camera: '运镜' })[value] ?? value
const picked = (item: Partial<ReferenceCandidate>, pick: Partial<ReferencePick> = {}): Picked => ({
  item: { id: 'x', title: 'T', kind: 'image', origin: 'local', source: 'C:/a.png', ...item },
  pick: { id: 'x', exclude: false, uses: [], note: '', ...pick }
})
const online = {
  kind: 'video',
  origin: 'web',
  source: 'https://www.bilibili.com/video/BV1x'
} as const

describe('编号', () => {
  it('图和视频各数各的', () => {
    expect(tagsOf(['image', 'video', 'image'], name)).toEqual(['图1', '视频1', '图2'])
  })
  it('一次换完，「图1」不会误伤「图10」，换进去的字也不再换', () => {
    expect(replaceTags('图1 放到 图2 里，图10 不变', ['图1', '图2'], ['图2', '图1'])).toBe(
      '图2 放到 图1 里，图10 不变'
    )
    expect(replaceTags('图1', [], [])).toBe('图1')
  })
})

describe('发给模型的要求', () => {
  it('标注跟在要求后面，和图对得上', () => {
    const list = [picked({}), picked({ source: 'C:/b.png' }, { uses: ['light'], note: '冷一点' })]
    const { prompt, sent } = generationPrompt('图1 的机甲，图2 的光', list, 'image', name, use)
    expect(prompt).toBe('图1 的机甲，图2 的光\n图2 · 光影 冷一点')
    expect(sent).toHaveLength(2)
  })
  it('在线视频发不出去：改说标题，后面的编号往前补', () => {
    const list = [
      picked({ ...online, title: '追车' }, { uses: ['camera'] }),
      picked({ kind: 'video', source: 'C:/b.mp4' })
    ]
    const { prompt, sent } = generationPrompt('视频1 的运镜，视频2 的人', list, 'video', name, use)
    expect(sent).toEqual([list[1]])
    expect(prompt).toBe('「追车」 的运镜，视频1 的人\n「追车」 · 运镜')
  })
})
