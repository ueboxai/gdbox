import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JudgeOptions, JudgeQuestion, JudgeResult } from '../ai/judge'
import { getSharp } from '../utils/sharpLoader'
import type { WebSearchItem } from './webSearch'

const ai = vi.hoisted(() => ({ judge: vi.fn(), judgeSeesImages: vi.fn() }))
vi.mock('../ai/judge', () => ai)
vi.mock('./logger', () => ({ logger: { warn: vi.fn() } }))

import { referenceMatcher, splitRequirements } from './referenceMatch'
import { logger } from './logger'

const item = (name: string): WebSearchItem => ({
  title: name,
  url: `https://example.org/${name}`,
  snippet: '',
  previews: [`https://example.org/${name}.full.jpg`, `https://example.org/${name}.thumb.jpg`]
})
const picture = async (width = 474, height = 266): Promise<Buffer> =>
  (await getSharp())({ create: { width, height, channels: 3, background: 'navy' } })
    .png()
    .toBuffer()
const names = (items: WebSearchItem[]): string[] => items.map((entry) => entry.title)

type Judge = (
  state: { requirements: string[]; photo: string },
  questions: Record<string, JudgeQuestion>,
  options: JudgeOptions
) => Promise<JudgeResult | null>
const answers = (...values: number[]): JudgeResult => ({
  model: 'jev',
  answers: Object.fromEntries(values.map((noul, i) => [`r${i}`, { type: 'noul' as const, noul }]))
})

beforeEach(() => {
  ai.judge.mockReset()
  vi.mocked(logger.warn).mockReset()
})

describe('拆条件', () => {
  it.each([
    ['中式庭院 雪景 夜晚', ['中式庭院', '雪景', '夜晚']],
    ['雨夜港口，暖色路灯、俯视', ['雨夜港口', '暖色路灯', '俯视']],
    ['cyberpunk alley top down, rain', ['cyberpunk alley top down', 'rain']],
    ['雪景 site:artstation.com 雪景', ['雪景']],
    ['一 二 三 四 五 六 七', ['一', '二', '三', '四', '五', '六 七']],
    ['  site:artstation.com ', []]
  ])('%s', (query, expected) => expect(splitRequirements(query)).toEqual(expected))
})

describe('逐条核对后排序', () => {
  it('缺任何一个条件都排到后面，用小图核对，图片尺寸合乎接口要求', async () => {
    // 用高度认图：核对是并行的，回来的先后不固定
    const verdict: Record<number, number[]> = {
      300: [0.99, 0.99, 0.02],
      340: [0.99, 0.03, 0.99],
      380: [0.8, 0.8, 0.8]
    }
    const heights: Record<string, number> = { day: 300, noSnow: 340, match: 380 }
    const load = vi.fn(async (url: string) => picture(640, heights[/org\/(\w+)\./.exec(url)![1]]))
    const sizes: (number | undefined)[] = []
    ai.judge.mockImplementation((async (state, questions, options) => {
      const asset = options.assets![state.photo]
      const info = await (await getSharp())(Buffer.from(asset.data_base64, 'base64')).metadata()
      sizes.push(info.width, info.height)
      expect(Object.keys(questions)).toEqual(['r0', 'r1', 'r2', 'made'])
      expect(state.requirements).toEqual(['中式庭院', '雪景', '夜晚'])
      return answers(...verdict[info.height!])
    }) satisfies Judge)
    const sorted = await referenceMatcher.sort(
      '中式庭院 雪景 夜晚',
      [item('day'), item('noSnow'), item('match')],
      load
    )
    expect(names(sorted)).toEqual(['match', 'noSnow', 'day'])
    expect(load.mock.calls.every(([url]) => url.endsWith('.thumb.jpg'))).toBe(true)
    expect(sizes.every((side) => side! >= 280 && side! <= 1568)).toBe(true)
  })

  it('看起来是 AI 生成的做上标记，不影响排序', async () => {
    const bytes = await picture()
    const made = (choice: string): JudgeResult => ({
      model: 'jev',
      answers: {
        ...answers(choice === 'ai' ? 0.9 : 0.5).answers,
        made: { type: 'choice', choice, probabilities: { [choice]: 1 }, confidence: 1 }
      }
    })
    ai.judge.mockResolvedValueOnce(made('ai')).mockResolvedValueOnce(made('camera'))
    const sorted = await referenceMatcher.sort('雪景', [item('a'), item('b')], async () => bytes)
    expect(sorted.map((entry) => !!entry.suspectAi)).toEqual([true, false])
  })

  it('细长图补边，不拉伸也不超限', async () => {
    const bytes = await picture(2000, 100)
    ai.judge.mockImplementation((async (state, _questions, options) => {
      const data = options.assets![state.photo].data_base64
      const info = await (await getSharp())(Buffer.from(data, 'base64')).metadata()
      expect([info.width, info.height]).toEqual([640, 280])
      return answers(0.5)
    }) satisfies Judge)
    await referenceMatcher.sort('全景', [item('a'), item('b')], async () => bytes)
    expect(ai.judge).toHaveBeenCalledTimes(2)
  })

  it('个别图下载失败或判不了，排在判过的后面并保持先后', async () => {
    const bytes = await picture()
    ai.judge.mockResolvedValue(answers(0.1))
    const sorted = await referenceMatcher.sort(
      '雪景',
      [item('broken'), { ...item('bare'), previews: undefined }, item('ok')],
      async (url) => {
        if (url.includes('broken')) throw new Error('HTTP 403')
        return bytes
      }
    )
    expect(names(sorted)).toEqual(['ok', 'broken', 'bare'])
  })

  it('判定一开始就不通：保持原顺序，不把剩下的全试一遍，记一次日志', async () => {
    const bytes = await picture()
    ai.judge.mockImplementation((async (_state, _questions, options) => {
      options.onError?.(new Error('HTTP 401'))
      return null
    }) satisfies Judge)
    const items = Array.from({ length: 40 }, (_, i) => item(`p${i}`))
    const sorted = await referenceMatcher.sort('雪景', items, async () => bytes)
    expect(names(sorted)).toEqual(names(items))
    expect(ai.judge.mock.calls.length).toBeLessThanOrEqual(10)
    expect(logger.warn).toHaveBeenCalledOnce()
    expect(vi.mocked(logger.warn).mock.calls[0][0]).toContain('HTTP 401')
  })

  it('用户取消时抛出，不当成排完了', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      referenceMatcher.sort('雪景', [item('a'), item('b')], vi.fn(), controller.signal)
    ).rejects.toThrow()
    expect(ai.judge).not.toHaveBeenCalled()
  })

  it('只有一张图或没有可核对的条件时不花钱', async () => {
    const load = vi.fn()
    await referenceMatcher.sort('雪景', [item('a')], load)
    await referenceMatcher.sort('site:example.org', [item('a'), item('b')], load)
    expect(load).not.toHaveBeenCalled()
  })
})
