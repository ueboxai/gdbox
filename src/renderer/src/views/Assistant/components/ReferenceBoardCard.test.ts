import { afterEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, mount } from '@vue/test-utils'
import { Input, InputNumber } from 'ant-design-vue'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import { referenceLink, type ReferenceBoard } from '@core/shared/referenceBoard'
import ReferenceBoardCard from './ReferenceBoardCard.vue'

const open = vi.hoisted(() => vi.fn())
vi.mock('@renderer/api/agentV3', () => ({
  agentV3API: { openReference: open, referencePlayer: vi.fn(async () => null) }
}))
const board: ReferenceBoard = {
  title: '山谷飞行',
  items: [
    {
      id: 'I1',
      title: 'Concept',
      kind: 'image',
      origin: 'aigc',
      source: 'C:/a.png',
      direction: '日出'
    },
    {
      id: 'V2',
      title: 'Flight',
      kind: 'video',
      origin: 'web',
      source: 'https://www.bilibili.com/video/BV12345',
      start: 12,
      end: 27
    },
    { id: 'V3', title: 'Draft', kind: 'video', origin: 'aigc', source: 'C:/flight.mp4' }
  ]
}

type Wrapper = ReturnType<typeof mount<typeof ReferenceBoardCard>>
const mounted: Wrapper[] = []
afterEach(() => {
  for (const w of mounted.splice(0)) w.unmount()
})
function render(overrides: Partial<AgentQuestionItem> = {}): Wrapper {
  const wrapper = mount(ReferenceBoardCard, {
    props: {
      board: overrides.questions?.[0].referenceBoard ?? board,
      question: {
        toolCallId: 'q1',
        sessionId: 's',
        questions: [
          {
            header: '',
            question: board.title,
            multiSelect: true,
            options: [],
            referenceBoard: board
          }
        ],
        ...overrides
      }
    },
    global: {
      components: { AInput: Input, AInputNumber: InputNumber }
    }
  })
  mounted.push(wrapper)
  return wrapper
}
const detail = (): DOMWrapper<HTMLElement> =>
  new DOMWrapper(mounted.at(-1)!.get<HTMLElement>('.board-detail').element)
function button(wrapper: Wrapper | DOMWrapper<HTMLElement>, label: string): DOMWrapper<Element> {
  return wrapper.findAll('button').find((b) => b.text() === label)!
}

describe('reference board page', () => {
  it('synchronizes local clips from their own in points and stops together at the shorter end', async () => {
    const w = render({
      questions: [
        {
          header: '',
          question: board.title,
          multiSelect: true,
          options: [],
          referenceBoard: {
            title: board.title,
            items: [
              { ...board.items[2], start: 0.6, end: 3.1 },
              { ...board.items[2], id: 'V4', source: 'C:/two.mp4', start: 1.6, end: 3.4 }
            ]
          }
        }
      ]
    })
    await w.get('.surface').trigger('click')
    await button(w, '对比').trigger('click')
    const clips = detail().findAll('.stage video')
    const media = clips.map((v) => v.element as HTMLVideoElement)
    for (const [i, video] of media.entries()) {
      Object.defineProperties(video, { duration: { value: 5 }, readyState: { value: 4 } })
      video.play = vi.fn(async () => undefined)
      video.pause = vi.fn()
      await clips[i].trigger('loadedmetadata')
    }
    expect(media.map((v) => v.currentTime)).toEqual([0.6, 1.6])
    await detail().get('.timeline input').setValue('1.2')
    expect(media[0].currentTime).toBeCloseTo(1.8)
    expect(media[1].currentTime).toBeCloseTo(2.8)
    await detail().get('.timeline button').trigger('click')
    media[0].currentTime = 2.6
    await clips[0].trigger('timeupdate')
    expect(media[0].currentTime).toBeCloseTo(2.4)
    expect(media[1].currentTime).toBeCloseTo(3.4)
    for (const video of media) {
      expect(video.play).toHaveBeenCalledOnce()
      expect(video.pause).toHaveBeenCalled()
    }
    await detail().get('.go-back').trigger('click')
  })

  it('compares a retained selection with new options without confirming or losing annotations', async () => {
    const w = render({
      questions: [
        {
          header: '',
          question: board.title,
          multiSelect: true,
          options: [],
          referenceBoard: {
            ...board,
            items: [
              ...board.items,
              { ...board.items[0], title: 'New', source: 'C:/b.png', id: 'I4' }
            ],
            note: '保留山谷',
            retained: [{ id: 'I1', exclude: false, uses: ['light'], note: '侧光' }],
            unavailable: 1
          }
        }
      ]
    })
    expect(w.text()).toContain('上次保留')
    expect(w.text()).toContain('不可用')
    await button(w, '对比').trigger('click')
    expect(detail().get('.stage iframe').attributes('src')).toContain('bvid=BV12345')
    expect(detail().text()).toContain('Concept')
    await detail().get('[aria-label="B · 上一项"]').trigger('click')
    expect(detail().text()).toContain('New')
    await button(detail(), '滑动对比').trigger('click')
    await detail().get('.divider').setValue('29')
    expect(detail().findAll('.media')[1].attributes('style')).toContain('29%')
    await button(detail(), '采用').trigger('click')
    expect(w.emitted('answer')).toBeUndefined()
    await detail().get('.go-back').trigger('click')
    await w.get('.confirm').trigger('click')
    const raw = w.emitted('answer')![0][0] as string
    expect(JSON.parse(raw)).toMatchObject({
      action: 'confirm',
      note: '保留山谷',
      picks: [{ id: 'I1', uses: ['light'], note: '侧光' }, { id: 'I4' }]
    })
  })

  it('opens the inline generator without answering and offers first frame for a single complete local image', async () => {
    const w = render()
    await button(w, 'AI 生成').trigger('click')
    expect(w.emitted('generate')).toHaveLength(1)
    expect(button(w, '用这张图做首帧')).toBeUndefined()
    await w.get('.surface').trigger('click')
    await w.findAll('.surface')[1].trigger('click')
    expect(button(w, '用这张图做首帧')).toBeUndefined()
    await w.findAll('.surface')[1].trigger('click')
    await button(w, '用这张图做首帧').trigger('click')
    expect(w.emitted('generate')?.[1]).toEqual(['first'])
    expect(w.emitted('answer')).toBeUndefined()
  })

  it('mixes local and online previews, sends an explicit selection and replays it read-only', async () => {
    const wrapper = render()
    expect(wrapper.find('video').attributes('src')).toBe('local-resource://C:/flight.mp4')
    expect(wrapper.find('img').attributes('src')).toBe('local-resource://C:/a.png')
    expect(button(wrapper, '确认参考').attributes('disabled')).toBeDefined()
    expect(wrapper.findAll('input')).toHaveLength(0)
    expect(wrapper.find('iframe').exists()).toBe(false)
    await wrapper.get('.play').trigger('click')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(open).not.toHaveBeenCalled()
    const frame = detail().get('iframe')
    expect(frame.attributes('sandbox')).toBe('allow-scripts allow-same-origin')
    expect(frame.attributes('src')).toContain('https://player.bilibili.com/player.html?')
    await button(detail(), '原页面').trigger('click')
    expect(open).toHaveBeenCalledWith('https://www.bilibili.com/video/BV12345?t=12')
    await detail().get('.go-back').trigger('click')
    await wrapper.get('.surface').trigger('click')
    expect(wrapper.get('.surface').attributes('aria-pressed')).toBe('true')
    expect(wrapper.findAll('input')).toHaveLength(0)
    await wrapper.get('.expand').trigger('click')
    await button(detail(), '光影').trigger('click')
    const annotation = detail().get('.details input')
    await annotation.setValue('只要侧光')
    expect(detail().get('.details input').element).toBe(annotation.element)
    await detail().get('[aria-label="下一项"]').trigger('click')
    expect((detail().get('.details > input').element as HTMLInputElement).value).toBe('')
    await button(detail(), '排除').trigger('click')
    await button(detail(), '完成标注').trigger('click')
    await wrapper.get('.confirm').trigger('click')
    const answers = wrapper.emitted('answer')![0] as string[]
    expect(JSON.parse(answers[0])).toMatchObject({
      action: 'confirm',
      picks: [
        { id: 'I1', note: '只要侧光', uses: ['light'] },
        { id: 'V2', exclude: true, start: 12, end: 27 }
      ]
    })
    const history = render({ action: 'accept', answers })
    expect(history.text()).toContain('已确认')
    expect(history.text()).toContain('只要侧光')
    expect(history.findAll('input')).toHaveLength(0)
    expect(button(history, '确认参考')).toBeUndefined()
  })

  it('plays verified sources inline without a poster and never auto-opens a blocked site', async () => {
    open.mockClear()
    const w = render({
      questions: [
        {
          header: '',
          question: board.title,
          multiSelect: true,
          options: [],
          referenceBoard: {
            title: board.title,
            items: [
              {
                ...board.items[1],
                source: 'https://example.org/page',
                videoUrl: 'https://cdn.example.org/movie.mp4'
              },
              { ...board.items[1], id: 'V3', source: 'https://example.org/no-embed' }
            ]
          }
        }
      ]
    })
    expect(w.find('video').exists()).toBe(false)
    await w.get('.play').trigger('click')
    const media = detail().get('.movie video')
    expect(media.attributes('src')).toBe('https://cdn.example.org/movie.mp4')
    const video = media.element as HTMLVideoElement
    Object.defineProperty(video, 'duration', { value: 40 })
    await media.trigger('loadedmetadata')
    expect(video.currentTime).toBe(12)
    await detail().get('.transport input').setValue('14.34')
    await button(detail(), '设为起点').trigger('click')
    await detail().get('.transport input').setValue('18.1')
    await button(detail(), '设为终点').trigger('click')
    await media.trigger('error')
    await button(detail(), '重试').trigger('click')
    expect(detail().get('video').attributes('src')).toBe('https://cdn.example.org/movie.mp4')
    await detail().get('[aria-label="下一项"]').trigger('click')
    expect(detail().text()).toContain('暂时无法在参考板内播放')
    expect(detail().find('iframe, video').exists()).toBe(false)
    expect(open).not.toHaveBeenCalled()
    await detail().get('.go-back').trigger('click')
    await w.get('.confirm').trigger('click')
    const raw = w.emitted('answer')![0][0] as string
    expect(JSON.parse(raw).picks).toMatchObject([{ id: 'V2', start: 14.34, end: 18.1 }])
  })

  it('视频信息没读出来时不记起点，收藏的内容能传给主进程', async () => {
    const w = render()
    await w.findAll('.expand')[2].trigger('click')
    const media = detail().get('.movie video')
    Object.defineProperty(media.element, 'duration', { value: NaN, configurable: true })
    await button(detail(), '设为起点').trigger('click')
    expect(w.emitted('edit')).toBeUndefined()
    await button(detail(), '收藏到资产库').trigger('click')
    expect(structuredClone(w.emitted('collect')![0][0])).toMatchObject([{ id: 'V3' }])
  })

  it('keeps selections across filters and supports changing your mind without opening the editor', async () => {
    const w = render()
    await w.get('.surface').trigger('click')
    await button(w, '视频').trigger('click')
    expect(w.findAll('article')).toHaveLength(2)
    await w.get('.surface').trigger('click')
    expect(w.get('.confirm').text()).toContain('2')
    await button(w, '全部').trigger('click')
    expect(w.findAll('.chosen')).toHaveLength(2)
    await w.get('.surface').trigger('click')
    await w.get('[aria-label="补充要求"]').trigger('click')
    await w.get('.controls input').setValue('找更舒缓的镜头')
    await button(w, '找相似').trigger('click')
    const raw = w.emitted('answer')![0][0] as string
    expect(JSON.parse(raw)).toMatchObject({
      action: 'similar',
      picks: [{ id: 'V2', start: 12, end: 27 }],
      note: '找更舒缓的镜头'
    })
  })

  it('allows marking an unselected item and keeps invalid clip edits recoverable', async () => {
    const w = render()
    await w.get('.expand').trigger('click')
    await button(detail(), '构图').trigger('click')
    await detail().get('[aria-label="下一项"]').trigger('click')
    await detail().get('.times input').setValue('50')
    await button(detail(), '完成标注').trigger('click')
    expect(w.get('.confirm').attributes('disabled')).toBeDefined()
    await button(w, '图片').trigger('click')
    await w.get('.problem').trigger('click')
    await detail().get('.times input').setValue('2')
    await button(detail(), '完成标注').trigger('click')
    expect(w.get('.confirm').attributes('disabled')).toBeUndefined()
    await w.get('.confirm').trigger('click')
    const raw = w.emitted('answer')![0][0] as string
    expect(JSON.parse(raw).picks).toMatchObject([
      { id: 'I1', uses: ['layout'] },
      { id: 'V2', start: 2, end: 27 }
    ])
  })

  it.each([
    ['换一批', 'replace'],
    ['停止选择', 'stop']
  ])('does not treat %s as consent', async (label, action) => {
    const w = render()
    if (action === 'stop') await w.get('[aria-label="停止选择"]').trigger('click')
    else await button(w, label).trigger('click')
    const raw = w.emitted('answer')![0][0] as string
    expect(JSON.parse(raw)).toMatchObject({ action, picks: [] })
  })

  it('refuses invalid links and starts supported videos at the chosen time', () => {
    expect(referenceLink({ ...board.items[1], source: 'javascript:alert(1)' })).toBe('')
    expect(referenceLink({ ...board.items[1], source: 'https://youtu.be/clip' }, 4)).toBe(
      'https://youtu.be/clip?t=4'
    )
    expect(referenceLink(board.items[2])).toBe('')
  })
})
