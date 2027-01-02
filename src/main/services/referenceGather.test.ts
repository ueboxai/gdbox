import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebSearchItem } from './webSearch'

vi.mock('../ai/judge', () => ({ judge: vi.fn(), judgeSeesImages: vi.fn() }))
vi.mock('./referenceMatch', async () => ({
  ...(await vi.importActual<typeof import('./referenceMatch')>('./referenceMatch')),
  toJudgeImage: async (bytes: Buffer) => bytes.toString()
}))
vi.mock('./referenceSearch', async () => {
  const actual = await vi.importActual<typeof import('./referenceSearch')>('./referenceSearch')
  return { ...actual, readPicture: vi.fn(), firstPicture: vi.fn(), fingerprint: vi.fn() }
})
vi.mock('./webSearch', () => ({ searchWeb: vi.fn() }))

const { gather, openGather, planGather, stopGather } = await import('./referenceGather')
type Tools = import('./referenceGather').GatherTools

const plan = {
  must: [{ need: 'rain', skip: [] as number[] }],
  groups: [
    { name: '远景', look: 'a wide street' },
    { name: '特写', look: 'a close-up' }
  ],
  queries: [
    { group: 0, query: 'rain street', site: 'artstation.com' },
    { group: 0, query: 'neon city' },
    { group: 1, query: 'neon sign' },
    { group: 7, query: 'nowhere' }
  ]
}
const picture = (name: string): WebSearchItem => ({
  title: name,
  url: `https://example.com/${name}`,
  snippet: '',
  previews: [`https://example.com/${name}.jpg`, `https://thumb.example.com/${name}`]
})
/** 名字就是判定结果：group-把握，例如 g0-0.9；带 dry 的缺条件，带 fake 的是 AI 生成的 */
let tools: Tools
let prints: Record<string, bigint>
let id = 0
const run = (): string => 'run' + ++id
beforeEach(() => {
  prints = {}
  tools = {
    search: vi.fn(async () => ({ success: true, items: [] })),
    read: vi.fn(async (link: string) => ({
      url: link,
      type: 'image/jpeg',
      bytes: Buffer.from(link.split('/').at(-1)!)
    })),
    save: vi.fn(async ([link]: string[]) => ({
      preview: 'C:/' + link.split('/').at(-1),
      image: link
    })),
    print: vi.fn(async (path: string) => prints[path] ?? 0n),
    ask: vi.fn(async () => '好的：```json\n' + JSON.stringify(plan) + '\n```'),
    look: vi.fn(async () => undefined),
    judgeReady: vi.fn(async () => true),
    judge: vi.fn(async (_state, _questions, options) => {
      const name = (Object.values(options!.assets!)[0] as { data_base64: string }).data_base64
      const [choice, sure] = name.split('_')
      return {
        answers: {
          clean: { type: 'noul', noul: 0.9 },
          m0: { type: 'noul', noul: name.includes('dry') ? 0.1 : 0.9 },
          made: { type: 'choice', choice: name.includes('fake') ? 'ai' : 'camera' },
          group: {
            type: 'choice',
            choice,
            probabilities: { [choice]: Number(sure) },
            confidence: 1
          }
        }
      } as never
    })
  } as Tools
})
const describeNothing = async (): Promise<undefined> => undefined
async function begin(name = run()): Promise<string> {
  await planGather(name, { goal: '雨夜', need: [], describe: describeNothing }, tools)
  return name
}
const found = (...names: string[]): void => {
  vi.mocked(tools.search).mockResolvedValue({ success: true, items: names.map(picture) })
}

describe('定方向', () => {
  it('读得懂包在代码块里的回答，各方向轮着搜，不存在的方向丢掉', async () => {
    const result = await planGather(
      run(),
      { goal: '雨夜', need: [], describe: describeNothing },
      tools
    )
    expect(result.groups.map((g) => g.name)).toEqual(['远景', '特写'])
    expect(result.queries.map((q) => q.query)).toEqual(['rain street', 'neon sign', 'neon city'])
  })
  it('同名的方向并成一个，搜索词和例外跟着换序号', async () => {
    const look = 'x'
    vi.mocked(tools.ask).mockResolvedValueOnce(
      JSON.stringify({
        must: [
          { need: 'rain', skip: [2] },
          { need: 'night', skip: [1] }
        ],
        groups: [
          { name: '街景', look },
          { name: '街景', look },
          { name: '招牌', look }
        ],
        queries: [
          { group: 2, query: 'sign' },
          { group: 1, query: 'street' },
          { group: 7, query: 'nowhere' }
        ]
      })
    )
    const result = await planGather(
      run(),
      { goal: '雨夜', need: [], describe: describeNothing },
      tools
    )
    expect(result.groups.map((g) => g.name)).toEqual(['街景', '招牌'])
    expect(result.must).toEqual([
      { need: 'rain', skip: [1] },
      { need: 'night', skip: [] }
    ])
    expect(result.queries).toEqual([
      { group: 1, query: 'sign' },
      { group: 0, query: 'street' }
    ])
  })
  it('还在看参考图时就点了停止，不再去问模型', async () => {
    const name = run()
    openGather(name, '雨夜')
    stopGather(name)
    await expect(begin(name)).rejects.toThrow()
    expect(tools.ask).not.toHaveBeenCalled()
  })
  it('格式不对再问一次', async () => {
    vi.mocked(tools.ask).mockResolvedValueOnce('我不太明白')
    await begin()
    expect(tools.ask).toHaveBeenCalledTimes(2)
  })
  it('补搜时只给没收够的方向，带上搜过的词和最贴切那张的样子，搜过的不再搜', async () => {
    const name = await begin()
    found('g1_0.9')
    const query = { group: 1, query: 'neon sign' }
    await gather(name, { query, need: [2, 2], have: [] }, 'C:/', tools)
    vi.mocked(tools.ask).mockResolvedValueOnce(
      JSON.stringify({
        queries: [query, { group: 1, query: 'red neon' }, { group: 0, query: 'x' }]
      })
    )
    const describe = vi.fn(async () => '红色 霓虹')
    const next = await planGather(name, { goal: '', need: [0, 1], describe }, tools)
    expect(next.queries).toEqual([{ group: 1, query: 'red neon' }])
    const sent = JSON.parse(vi.mocked(tools.ask).mock.calls.at(-1)![2])
    expect(sent).toMatchObject({
      lacking: [1],
      tried: [{ query: 'neon sign', seen: 1, kept: 1 }],
      liked: [{ group: 1, look: '红色 霓虹' }]
    })
  })
})

describe('搜一次', () => {
  const query = { group: 0, query: 'rain street', site: 'artstation.com' }
  it('缺条件的、哪类都不像的不要，剩下的按看到的归类，好的先留', async () => {
    const name = await begin()
    found('g0_0.6', 'g0_0.9', 'g1_0.8', 'g0_0.99_dry', 'none_0.9')
    const result = await gather(name, { query, need: [1, 1], have: [] }, 'C:/', tools)
    expect(result).toMatchObject({ seen: 5, unchecked: false })
    expect(result.items.map((i) => [i.title, i.direction])).toEqual([
      ['g0_0.9', '远景'],
      ['g1_0.8', '特写']
    ])
    expect(tools.search).toHaveBeenCalledWith(
      'rain street',
      expect.objectContaining({ site: 'artstation.com', viewed: true })
    )
  })
  it('核对超时的再看一次', async () => {
    const name = await begin()
    found('g0_0.9', 'g0_0.8')
    vi.mocked(tools.judge).mockResolvedValueOnce(null)
    const result = await gather(name, { query, need: [4, 0], have: [] }, 'C:/', tools)
    expect(result.items).toHaveLength(2)
    expect(tools.judge).toHaveBeenCalledTimes(3)
  })
  it('取不到原图的让出名额；同一幅画不收两次；看过的不再看', async () => {
    const name = await begin()
    prints = { 'C:/g0_0.8.jpg': 0xffn, 'C:/g0_0.7.jpg': 0xfen, 'C:/g0_0.6.jpg': 0xff00ff00n }
    vi.mocked(tools.save).mockImplementationOnce(async () => undefined)
    found('g0_0.9', 'g0_0.8', 'g0_0.7', 'g0_0.6')
    const first = await gather(name, { query, need: [2, 0], have: [] }, 'C:/', tools)
    expect(first.items.map((i) => i.title)).toEqual(['g0_0.8', 'g0_0.6'])
    const again = await gather(name, { query, need: [2, 0], have: [] }, 'C:/', tools)
    expect(again).toMatchObject({ seen: 0, items: [] })
  })
  it('同一个作品页只收最贴切的一张，以前收过的页面也算', async () => {
    const name = await begin()
    const same = ['g0_0.7', 'g0_0.9', 'g0_0.8'].map((n) => ({
      ...picture(n),
      url: 'https://example.com/work/'
    }))
    vi.mocked(tools.search).mockResolvedValue({
      success: true,
      items: [...same, picture('g0_0.6'), picture('g0_0.5')]
    })
    const have = [
      { id: 'x', title: '', kind: 'image', origin: 'local', source: 'https://example.com/g0_0.6' }
    ] as never
    const result = await gather(name, { query, need: [5, 0], have }, 'C:/', tools)
    expect(result.items.map((i) => i.title)).toEqual(['g0_0.9', 'g0_0.5'])
  })
  it('标了不用满足的方向，缺条件也留', async () => {
    const name = run()
    vi.mocked(tools.ask).mockResolvedValueOnce(
      JSON.stringify({ ...plan, must: [{ need: 'rain', skip: [1] }] })
    )
    await begin(name)
    found('g0_0.9_dry', 'g1_0.9_dry')
    const result = await gather(name, { query, need: [5, 5], have: [] }, 'C:/', tools)
    expect(result.items.map((i) => i.title)).toEqual(['g1_0.9_dry'])
  })
  it('像 AI 生成的做上标记，名额先给别的图', async () => {
    const name = await begin()
    found('g0_0.9_fake', 'g0_0.6', 'g0_0.5')
    const first = await gather(name, { query, need: [2, 0], have: [] }, 'C:/', tools)
    expect(first.items.map((i) => i.title)).toEqual(['g0_0.6', 'g0_0.5'])
    found()
    const more = await gather(name, { query, need: [1, 0], have: [] }, 'C:/', tools)
    expect(more.items).toMatchObject([{ title: 'g0_0.9_fake', suspectAi: true }])
  })
  it('电影截图、游戏界面这类站，同一页的不同画面都能收', async () => {
    const name = await begin()
    vi.mocked(tools.search).mockResolvedValue({
      success: true,
      items: ['g0_0.7', 'g0_0.9'].map((n) => ({
        ...picture(n),
        url: 'https://film-grab.com/2019/05/24/blade-runner-2049/'
      }))
    })
    const result = await gather(name, { query, need: [5, 0], have: [] }, 'C:/', tools)
    expect(result.items.map((i) => i.title)).toEqual(['g0_0.9', 'g0_0.7'])
  })
  it('没有判定模型时把小图拼起来交给视觉模型挑', async () => {
    const name = await begin()
    const { getSharp } = await import('../utils/sharpLoader')
    const sharp = await getSharp()
    const bytes = await sharp({
      create: { width: 300, height: 200, channels: 3, background: '#345' }
    })
      .jpeg()
      .toBuffer()
    vi.mocked(tools.judgeReady).mockResolvedValue(false)
    vi.mocked(tools.read).mockImplementation(async (url) => ({ url, type: 'image/jpeg', bytes }))
    vi.mocked(tools.look).mockResolvedValue('[[2,"B"],[9,"A"]]')
    found('a', 'b', 'c')
    const result = await gather(name, { query, need: [3, 3], have: [] }, 'C:/', tools)
    expect(result.items.map((i) => [i.title, i.direction])).toEqual([['b', '特写']])
    expect(result.unchecked).toBe(false)
  })
  it('两种看图办法都没有时照搜索的先后收，并且说明没核对过', async () => {
    const name = await begin()
    vi.mocked(tools.judgeReady).mockResolvedValue(false)
    vi.mocked(tools.read).mockResolvedValue({
      url: '',
      type: 'image/jpeg',
      bytes: Buffer.from('不是图')
    })
    found('a', 'b', 'c')
    const result = await gather(name, { query, need: [2, 2], have: [] }, 'C:/', tools)
    expect(result.items.map((i) => i.title)).toEqual(['a', 'b'])
    expect(result.unchecked).toBe(true)
  })
  it('停下以后正在搜的那次不交结果，再规划一次又能接着收', async () => {
    const name = await begin()
    vi.mocked(tools.search).mockImplementationOnce(async () => {
      stopGather(name)
      return { success: true, items: [picture('g0_0.9')] }
    })
    await expect(gather(name, { query, need: [2, 2], have: [] }, 'C:/', tools)).rejects.toThrow()
    await planGather(name, { goal: '', need: [2, 2], describe: describeNothing }, tools)
    found('g0_0.9')
    const result = await gather(name, { query, need: [2, 2], have: [] }, 'C:/', tools)
    expect(result.items).toHaveLength(1)
  })
  it('看到一半停下，那一批接着收时还会再看', async () => {
    const name = await begin()
    found('g0_0.9', 'g0_0.8')
    vi.mocked(tools.save).mockImplementationOnce(async ([link]) => {
      stopGather(name)
      return { preview: 'C:/' + link, image: link }
    })
    await expect(gather(name, { query, need: [2, 0], have: [] }, 'C:/', tools)).rejects.toThrow()
    await planGather(name, { goal: '', need: [2, 0], describe: describeNothing }, tools)
    const result = await gather(name, { query, need: [2, 0], have: [] }, 'C:/', tools)
    expect(result.items.map((i) => i.title)).toEqual(['g0_0.9', 'g0_0.8'])
  })
  it('合要求但没名额的留到下一次用', async () => {
    const name = await begin()
    found('g0_0.9', 'g0_0.8', 'g0_0.2_dry')
    await gather(name, { query, need: [1, 0], have: [] }, 'C:/', tools)
    found('g0_0.7')
    const next = await gather(name, { query, need: [3, 0], have: [] }, 'C:/', tools)
    expect(next.items.map((i) => i.title)).toEqual(['g0_0.8', 'g0_0.7'])
  })
  it('靠网址参数区分的作品各算各的，只差跟踪参数的算同一个', async () => {
    const name = await begin()
    const at = (title: string, search: string): WebSearchItem => ({
      ...picture(title),
      url: 'https://example.com/big.php' + search
    })
    vi.mocked(tools.search).mockResolvedValue({
      success: true,
      items: [at('g0_0.9', '?i=1'), at('g0_0.8', '?i=2'), at('g0_0.7', '?i=1&utm_source=x#top')]
    })
    const result = await gather(name, { query, need: [5, 0], have: [] }, 'C:/', tools)
    expect(result.items.map((i) => i.title)).toEqual(['g0_0.9', 'g0_0.8'])
  })
  it('交给视觉模型看的一批里有一张打不开，别的照看，编号对得上', async () => {
    const name = await begin()
    const { default: sharp } = await import('sharp')
    const good = await sharp({
      create: { width: 200, height: 120, channels: 3, background: 'navy' }
    })
      .png()
      .toBuffer()
    found('broken', 'second', 'third')
    vi.mocked(tools.judgeReady).mockResolvedValue(false)
    vi.mocked(tools.read).mockImplementation(async (link) => ({
      url: link,
      type: 'image/png',
      bytes: link.includes('broken') ? Buffer.from('坏的') : good
    }))
    vi.mocked(tools.look).mockResolvedValue('[[2,"A"]]')
    const result = await gather(name, { query, need: [3, 3], have: [] }, 'C:/', tools)
    expect(result.unchecked).toBe(false)
    expect(result.items.map((i) => i.title)).toEqual([picture('third').title])
  })
})
