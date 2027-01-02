/**
 * 参考板的自动收集：定方向 → 搜 → 逐张看 → 不合要求的丢掉、合要求的归类，缺的那几类再来一轮。
 *
 * 循环由界面推进，这里只提供两步：`planGather` 写出接下来搜什么，`gather` 搜一次并筛完。
 * 停下就是界面不再叫下一步，已经留下的图不受影响。
 *
 * 筛图有三档：判定模型逐条核对最快；没有它就把小图拼成一张，交给用户绑的视觉模型；
 * 两样都没有只能按搜索的先后收，结果里标 `unchecked`，由界面如实告诉用户。
 */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type {
  GatherGroup,
  GatherMust,
  GatherPlan,
  GatherQuery,
  ReferenceCandidate
} from '../../shared/referenceBoard'
import { judge, judgeSeesImages, type JudgeQuestion } from '../ai/judge'
import { getSharp } from '../utils/sharpLoader'
import { logger } from './logger'
import { MADE_BY, madeByAi, toJudgeImage } from './referenceMatch'
import {
  fingerprint,
  firstPicture,
  lookalike,
  publicUrl,
  readPicture,
  readResource,
  saveFound
} from './referenceSearch'
import { searchWeb, type WebSearchItem } from './webSearch'

const WORKERS = 10
const PICTURE_MS = 4_000
const JUDGE_MS = 6_000
/** 搜索站的小图本来就这么大，放大了只是多传数据 */
const JUDGE_SIDE = 448
const SAVE_MS = 10_000
const SEARCH_POOL = 40
/** 一张大图里拼几张小图。再多就看不清了 */
const SHEET = 12

interface Verdict {
  group: number
  score: number
  /** 看起来是 AI 生成的 */
  ai?: boolean
}
interface Run {
  goal: string
  must: GatherMust[]
  groups: GatherGroup[]
  /** 搜过的词和收成，下一轮据此换词 */
  tried: (GatherQuery & { seen: number; kept: number })[]
  seen: Set<string>
  prints: Map<string, bigint>
  /** 收过图的作品页。一个作品常有十来张角度差不多的图，只收最贴切的一张 */
  pages: Set<string>
  /** 每一类里最贴切的一张，下一轮照着它找相似 */
  best: Map<number, { score: number; item: ReferenceCandidate; used?: boolean }>
  /** 合要求、当时没名额的。再要几张时和新搜到的一起挑 */
  spare: [WebSearchItem, Verdict][]
  stop: AbortController
}
const runs = new Map<string, Run>()

export interface GatherTools {
  search: typeof searchWeb
  read: typeof readPicture
  save: (links: string[], folder: string, signal: AbortSignal) => ReturnType<typeof firstPicture>
  print: typeof fingerprint
  /** 问一句，要一段 JSON */
  ask: (
    role: 'chat' | 'summary',
    system: string,
    text: string,
    signal: AbortSignal
  ) => Promise<string>
  /** 看一张图回答。没有能看图的模型就回 undefined */
  look: (jpeg: Buffer, prompt: string) => Promise<string | undefined>
  judge: typeof judge
  judgeReady: typeof judgeSeesImages
}
const tools: GatherTools = {
  search: searchWeb,
  read: readPicture,
  save: (links, folder, signal) => firstPicture(links, folder, signal, readResource, saveFound),
  print: fingerprint,
  async ask(role, system, text, signal) {
    const { completeText, resolveBinding, userMessage } = await import('../ai/piCompletion')
    const { provider, modelId } = await resolveBinding({ role })
    return completeText(provider, modelId, {
      system,
      messages: [userMessage(text)],
      maxTokens: 4000,
      reasoning: 'off',
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)])
    })
  },
  async look(jpeg, prompt) {
    const { analyzeImageWithConfiguredModel } = await import('./configuredImageAnalysis')
    const answer = await analyzeImageWithConfiguredModel({
      imageData: jpeg.toString('base64'),
      mimeType: 'image/jpeg',
      prompt
    })
    if (answer && !answer.success) logger.warn(`[ReferenceGather] 看图失败：${answer.error}`)
    return answer?.content
  },
  judge,
  judgeReady: judgeSeesImages
}

const WRITE_QUERIES = `queries：拿去图片搜索的词。
- 每个方向写 2 条，换着角度写，不要只换同义词；group 是方向的序号，从 0 开始
- 一条只有 2 到 5 个词，用空格隔开，都是画面里看得见的东西，不写「参考」「高清」「壁纸」
- 每条都带上目标的题材，特写也一样：写 cyberpunk neon signboard，只写 neon sign 会搜来店铺招牌和派对装饰
- site 可以不填（全网），也可以填一个站，同一个方向的两条尽量去不同的地方：
  artstation.com 游戏和影视概念设计，用英文；pixiv.net 日系插画和角色，用日文；huaban.com、zcool.com.cn 中文设计，用中文；pinterest.com 什么都有，用英文；behance.net 平面和品牌，用英文；
  gameuidatabase.com、interfaceingame.com 游戏界面，用英文写界面类型；store.steampowered.com 游戏实机截图，用英文写题材；film-grab.com 电影截图，看光影和构图，用英文写片名或画面；imfdb.org 影视和游戏里的枪，用英文写枪名；realtimevfx.com 游戏特效，用英文；polyhaven.com、ambientcg.com 材质，用英文；flickr.com 实景照片，用英文
- 有专门站点的方向先去那里。实景、摄影类的参考优先全网`
const PLAN = `你在帮人收集视觉参考图。把他的目标拆成几个方向，再写出搜图的词。只回一个 JSON：
{"must":[{"need":"...","skip":[]}],"groups":[{"name":"...","look":"..."}],"queries":[{"group":0,"query":"...","site":"..."}]}

must：看图就能判断的必须条件，最多 4 条。need 用英文短句，一条只说一件事；只写目标里明确说了的，照原话往宽里写，不加细节，例如「小巷」写 an alley or narrow street，「雨夜」写 rain or wet ground 和 night 两条，不写两边有墙、正在下雨；题材和用途不写，「FPS 游戏」「做关卡用」从一张图上看不出来。skip 写不用满足它的方向序号：拍特写、局部、单个物件、界面的方向，看不到整个地点和环境，要求地点、天气、时间的条件都把它们写进 skip。一条都没有就回 []。「参考图的样子」是看图写出来的，用来定方向，不是条件；只给了参考图就写一条它们的主体。
groups：3 到 5 个方向，放在一起能让人看出差别、方便挑选。每个方向看的东西不一样，不要「整体氛围」「综合参考」这种什么图都能归进去的。他自己说了怎么分就照他的分。
- name 用目标的语言，不超过 8 个字
- look 用英文写这类图里主要是什么，不超过 10 个词，例如 a whole courtyard seen from a distance。写宽一点，能和别的类分开就行；不写光线、颜色、机位、材料，也不重复 must 里的条件
${WRITE_QUERIES}`
const REFINE = `你在帮人收集视觉参考图，方向已经定好，有几类还没收够。看看哪些词搜得到、哪些搜不到，给还缺的方向写新的搜图词。只回一个 JSON：
{"queries":[{"group":0,"query":"...","site":"..."}]}

- 只写 lacking 里列出的方向
- tried 里的词别再写。seen 是看过的新图，kept 是合要求的：seen 很少说明词太窄，seen 多 kept 少说明词跑偏了
- liked 是这个方向里最合适的一张图的样子，照着它写能找到更多同类的
${WRITE_QUERIES}`

const queryShape = z.object({
  group: z.number().int().min(0),
  query: z.string().trim().min(1).max(200),
  site: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/)
    .optional()
    .catch(undefined)
})
const planShape = z.object({
  must: z
    .array(
      z.object({
        need: z.string().trim().min(1).max(300),
        skip: z.array(z.number().int()).catch([])
      })
    )
    .catch([]),
  groups: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(40),
        look: z.string().trim().min(1).max(500)
      })
    )
    .min(1),
  queries: z.array(queryShape).min(1)
})
const refineShape = planShape.pick({ queries: true })

/** 模型常在 JSON 外面包一层代码块或者说两句话 */
function readJson(answer: string, open = '{', close = '}'): unknown {
  return JSON.parse(answer.slice(answer.indexOf(open), answer.lastIndexOf(close) + 1))
}
async function askPlan<T>(
  shape: z.ZodType<T>,
  role: 'chat' | 'summary',
  system: string,
  text: string,
  signal: AbortSignal,
  ask: GatherTools['ask']
): Promise<T> {
  try {
    return shape.parse(readJson(await ask(role, system, text, signal)))
  } catch (error) {
    // 没配模型、被停下都不用再问；格式不对再问一次通常就对了
    if (signal.aborted || !(error instanceof SyntaxError || error instanceof z.ZodError))
      throw error
    return shape.parse(readJson(await ask(role, system, text, signal)))
  }
}

/** 登记一次收集。之后随时可以停 */
export function openGather(id: string, goal: string): Run {
  const old = runs.get(id)
  if (old) return old
  const run: Run = {
    goal,
    must: [],
    groups: [],
    tried: [],
    seen: new Set(),
    prints: new Map(),
    pages: new Set(),
    best: new Map(),
    spare: [],
    stop: new AbortController()
  }
  runs.set(id, run)
  if (runs.size > 20) runs.delete(runs.keys().next().value!)
  return run
}
/** 还没开始就结束了 */
export function dropGather(id: string): void {
  runs.delete(id)
}
/** 第一次定方向，之后给还差 `need` 张的方向换词 */
export async function planGather(
  id: string,
  args: {
    goal: string
    need: number[]
    /** 看一张图写出它的样子。看不了就回 undefined */
    describe: (item: ReferenceCandidate) => Promise<string | undefined>
  },
  { ask } = tools
): Promise<GatherPlan> {
  const old = openGather(id, args.goal)
  if (!old.groups.length) {
    const run = old
    run.goal = args.goal
    try {
      run.stop.signal.throwIfAborted()
      const plan = await askPlan(planShape, 'chat', PLAN, args.goal, run.stop.signal, ask)
      // 两类同名会混成一堆，并到第一个里。模型写的序号是原来的，要跟着换
      const first = plan.groups.map((g) => plan.groups.findIndex((o) => o.name === g.name))
      const kept = [...new Set(first)].slice(0, 8)
      run.groups = kept.map((n) => plan.groups[n])
      run.must = plan.must.slice(0, 6).map(({ need, skip }) => ({
        need,
        skip: kept.flatMap((old, n) => (skip.includes(old) ? [n] : []))
      }))
      const queries = plan.queries.flatMap((entry) => {
        const group = kept.indexOf(first[entry.group])
        return group < 0 ? [] : [{ ...entry, group }]
      })
      return { must: run.must, groups: run.groups, queries: usable(run, queries) }
    } catch (error) {
      runs.delete(id)
      throw error
    }
  }
  if (old.stop.signal.aborted) old.stop = new AbortController()
  const lacking = old.groups.flatMap((_, group) => (args.need[group] > 0 ? [group] : []))
  const liked = await Promise.all(
    lacking.map(async (group) => {
      const best = old.best.get(group)
      if (!best || best.used) return undefined
      best.used = true
      const look = await args.describe(best.item).catch(() => undefined)
      return look ? { group, look } : undefined
    })
  )
  const { queries } = await askPlan(
    refineShape,
    // 只是换几个词，用快的模型，不让人等
    'summary',
    REFINE,
    JSON.stringify({
      goal: old.goal,
      must: old.must,
      groups: old.groups.map((entry, group) => ({ group, ...entry })),
      lacking,
      tried: old.tried,
      liked: liked.filter(Boolean)
    }),
    old.stop.signal,
    ask
  )
  return {
    must: old.must,
    groups: old.groups,
    queries: usable(old, queries).filter((entry) => lacking.includes(entry.group))
  }
}
/** 搜过的不再搜。各方向轮着来，先搜的不会只有第一类 */
function usable(run: Run, queries: GatherQuery[]): GatherQuery[] {
  const keys = new Set(run.tried.map((entry) => entry.query + '\n' + (entry.site ?? '')))
  const turn = new Map<number, number>()
  return queries
    .filter((entry) => {
      const key = entry.query + '\n' + (entry.site ?? '')
      if (entry.group >= run.groups.length || keys.has(key)) return false
      keys.add(key)
      return true
    })
    .map((entry) => {
      const n = turn.get(entry.group) ?? 0
      turn.set(entry.group, n + 1)
      return { entry, n }
    })
    .filter(({ n }) => n < 3)
    .sort((a, b) => a.n - b.n)
    .map(({ entry }) => entry)
}

/** 这几个站一页放的是一部电影、一个游戏的几十张不同画面，不是同一个作品的几个角度 */
const COLLECTIONS = /(?:^|\.)(?:film-grab|gameuidatabase|interfaceingame|imfdb)\.(?:com|org)$/
/** 认出同一个作品页。有的网站靠网址参数区分作品，只去掉跟踪用的那几个 */
function pageOf(address: string, image?: string): string {
  try {
    const url = new URL(address)
    if (image && COLLECTIONS.test(url.hostname)) return image
    url.hash = ''
    for (const name of [...url.searchParams.keys()])
      if (/^(?:utm_\w+|fbclid|gclid|spm)$/i.test(name)) url.searchParams.delete(name)
    return url.href.replace(/\/+(?=\?|$)/, '')
  } catch {
    return address
  }
}

async function each<T>(
  list: T[],
  workers: number,
  work: (item: T) => Promise<void>
): Promise<void> {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(workers, list.length) }, async () => {
      while (next < list.length) await work(list[next++])
    })
  )
}

/** 几次搜索同时进行，核对图片共用这几个位置。各开各的会互相挤到超时 */
let free = WORKERS
const line: (() => void)[] = []
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (free) free--
  else await new Promise<void>((resolve) => line.push(resolve))
  try {
    return await work()
  } finally {
    const next = line.shift()
    if (next) next()
    else free++
  }
}

/** 判定模型一张一张核对。一张都没判成就回 undefined，换下一种办法 */
async function judgeAll(
  run: Run,
  photos: Map<WebSearchItem, Buffer>,
  ask: typeof judge
): Promise<Map<WebSearchItem, Verdict> | undefined> {
  const verdicts = new Map<WebSearchItem, Verdict>()
  let judged = 0
  let failed = 0
  let failure: unknown
  const missed: [WebSearchItem, Buffer][] = []
  /** 各是因为哪一条没要的。收得太少时看日志就知道是哪条太严 */
  const dropped = new Map<string, number>()
  const drop = (id: string): void => {
    const why =
      id === 'clean'
        ? '画面不完整'
        : id === 'group'
          ? '哪类都不像'
          : run.must[Number(id.slice(1))].need
    dropped.set(why, (dropped.get(why) ?? 0) + 1)
  }
  async function check([item, bytes]: [WebSearchItem, Buffer]): Promise<void> {
    // 一轮下来一张都没成，是配置或网络的问题，剩下的不用再试
    if (run.stop.signal.aborted || (!judged && failed >= WORKERS)) return
    const photo = randomUUID()
    const questions: Record<string, JudgeQuestion> = {
      clean: {
        type: 'noul',
        instructions:
          'Is `photo` one complete picture (artwork, photograph or render) that an artist could study? Game screenshots, menus, HUDs and interface designs count. Answer no for pictures of an ordinary web page, advertisements, product listings, memes, logos, and several pictures pasted together.'
      },
      group: {
        type: 'choice',
        instructions: 'Which description fits what `photo` shows best?',
        criteria: {
          ...Object.fromEntries(run.groups.map((group, n) => ['g' + n, group.look])),
          none: 'None of the other descriptions fits'
        }
      },
      made: MADE_BY
    }
    run.must.forEach((_, n) => {
      questions['m' + n] = {
        type: 'noul',
        instructions: `Does \`photo\` actually show everything named in \`must[${n}]\`? Answer no if any part of it, such as the subject or place, is absent.`
      }
    })
    try {
      const result = await ask({ must: run.must.map(({ need }) => need), photo }, questions, {
        assets: {
          [photo]: {
            type: 'image',
            format: 'jpg',
            data_base64: await toJudgeImage(bytes, JUDGE_SIDE)
          }
        },
        signal: AbortSignal.any([run.stop.signal, AbortSignal.timeout(JUDGE_MS)]),
        onError: (error) => (failure ??= error)
      })
      if (!result) {
        failed++
        missed.push([item, bytes])
        return
      }
      judged++
      let score = 1
      const choice = result.answers.group
      const group = choice?.type === 'choice' ? Number(choice.choice.slice(1)) : NaN
      for (const id of Object.keys(questions)) {
        if (id === 'made') continue
        if (id[0] === 'm' && run.must[Number(id.slice(1))].skip.includes(group)) continue
        const answer = result.answers[id]
        if (answer?.type === 'choice') {
          if (answer.choice === 'none') return drop(id)
          score *= answer.probabilities[answer.choice] ?? answer.confidence
        } else if (answer?.type === 'noul') {
          // 判断它更像「不是」就不要，不另设及格线
          if (answer.noul < 0.5) return drop(id)
          score *= answer.noul
        } else return
      }
      verdicts.set(item, { group, score, ai: madeByAi(result.answers.made) })
    } catch (error) {
      failed++
      missed.push([item, bytes])
      failure ??= error
    }
  }
  await each([...photos], WORKERS, (entry) => inTurn(() => check(entry)))
  // 偶尔有几张超时，再看一次，别因为网络慢就丢了
  await each(missed.splice(0), WORKERS, (entry) => inTurn(() => check(entry)))
  if (failure !== undefined)
    logger.warn(
      `[ReferenceGather] ${judged}/${photos.size} 张完成核对：${failure instanceof Error ? failure.message : String(failure)}`
    )
  if (dropped.size)
    logger.info(
      `[ReferenceGather] 看过 ${judged} 张，合要求 ${verdicts.size} 张。没要的：${[...dropped].map(([why, n]) => `${why} ${n}`).join('；')}`
    )
  return judged ? verdicts : undefined
}

/** 小图拼成带编号的大图，让能看图的模型一次挑一批 */
async function pickFromSheets(
  run: Run,
  photos: Map<WebSearchItem, Buffer>,
  look: GatherTools['look']
): Promise<Map<WebSearchItem, Verdict> | undefined> {
  const sharp = await getSharp()
  const side = 320
  const list = [...photos]
  const sheets = Array.from({ length: Math.ceil(list.length / SHEET) }, (_, n) =>
    list.slice(n * SHEET, (n + 1) * SHEET)
  )
  const letters = run.groups.map((_, n) => String.fromCharCode(65 + n))
  const must = run.must
    .map(({ need, skip }) => {
      const free = letters.filter((_, n) => skip.includes(n))
      return free.length ? `${need}（${free.join('、')} 类不用）` : need
    })
    .join('；')
  const prompt = `这张大图里有编号的小图，是替人找来的参考。目标：${run.goal}
${must ? `必须满足：${must}\n` : ''}类别：
${run.groups.map((group, n) => `${letters[n]} ${group.name}：${group.look}`).join('\n')}

逐张看，留下画面完整、值得参考的，归到最贴切的一类。缺任何一条必须满足的、哪一类都不合适的、普通网页的截图、广告、商品图、表情包、拼图都不要。游戏截图和界面设计可以留。
只回一个 JSON 数组，最好的写在最前面，例如 [[3,"A"],[7,"B"]]。一张都不合适就回 []。`
  const verdicts = new Map<WebSearchItem, Verdict>()
  let answered = false
  await each(sheets, 3, async (entries) => {
    if (run.stop.signal.aborted) return
    // 打不开的那张去掉，别的照看
    const opened = await Promise.all(
      entries.map(async ([item, bytes]) => {
        const input = await sharp(bytes)
          .resize(side, side, { fit: 'contain', background: '#222' })
          .png()
          .toBuffer()
          .catch(() => undefined)
        return input ? [{ item, input }] : []
      })
    )
    const shown = opened.flat()
    if (!shown.length) return
    const tiles = await Promise.all(
      shown.map(async ({ input }, n) => ({
        left: (n % 4) * side,
        top: Math.floor(n / 4) * side,
        input: await sharp(input)
          .composite([
            {
              input: Buffer.from(
                `<svg width="56" height="40"><rect width="56" height="40" fill="#000"/><text x="28" y="30" font-size="28" font-family="sans-serif" font-weight="bold" fill="#fff" text-anchor="middle">${n + 1}</text></svg>`
              ),
              left: 0,
              top: 0
            }
          ])
          .toBuffer()
      }))
    )
    const sheet = await sharp({
      create: {
        width: side * 4,
        height: side * Math.ceil(shown.length / 4),
        channels: 3,
        background: '#222'
      }
    })
      .composite(tiles)
      .jpeg({ quality: 85 })
      .toBuffer()
    try {
      const answer = await look(sheet, prompt)
      if (!answer) return
      const chosen = z
        .array(z.tuple([z.coerce.number(), z.string()]))
        .parse(readJson(answer, '[', ']'))
      answered = true
      chosen.forEach(([n, letter], rank) => {
        const group = letters.indexOf(letter.trim().toUpperCase())
        const item = shown[n - 1]?.item
        if (item && group >= 0) verdicts.set(item, { group, score: 1 - rank / SHEET })
      })
    } catch (error) {
      logger.warn(`[ReferenceGather] 这一批没看成：${String(error).slice(0, 200)}`)
    }
  })
  return answered ? verdicts : undefined
}

/** 搜一次，看完这一批，按各类还缺的数量留下最好的 */
export async function gather(
  id: string,
  args: { query: GatherQuery; need: number[]; have: ReferenceCandidate[] },
  folder: string,
  use: GatherTools = tools
): Promise<{ items: Omit<ReferenceCandidate, 'id'>[]; seen: number; unchecked: boolean }> {
  const run = runs.get(id)
  if (!run || !run.groups[args.query.group]) throw new Error('收集已失效')
  const signal = run.stop.signal
  signal.throwIfAborted()
  const undo: (() => void)[] = []
  try {
    return await search(run, signal, args, folder, use, undo)
  } catch (error) {
    // 停在半路，这一批没有交出去。接着收时还能再看到它们
    for (const step of undo) step()
    throw error
  }
}
async function search(
  run: Run,
  signal: AbortSignal,
  args: { query: GatherQuery; need: number[]; have: ReferenceCandidate[] },
  folder: string,
  use: GatherTools,
  undo: (() => void)[]
): Promise<{ items: Omit<ReferenceCandidate, 'id'>[]; seen: number; unchecked: boolean }> {
  const { query, site, group } = args.query
  const found = await use.search(query, { limit: SEARCH_POOL, media: 'image', site, viewed: true })
  signal.throwIfAborted()

  for (const item of args.have) if (item.image) run.seen.add(item.image)
  const list = (found.items ?? []).filter((item) => {
    const key = item.previews?.[0]
    if (!key || run.seen.has(key)) return false
    run.seen.add(key)
    undo.push(() => run.seen.delete(key))
    try {
      item.url = publicUrl(item.url).href
      return true
    } catch {
      return false
    }
  })
  // 看的是搜索站给的小图，留下来的才去取原图
  const photos = new Map<WebSearchItem, Buffer>()
  await each(list, WORKERS, async (item) => {
    if (signal.aborted) return
    const stop = AbortSignal.any([signal, AbortSignal.timeout(PICTURE_MS)])
    const image = await use.read(item.previews!.at(-1)!, stop).catch(() => undefined)
    if (image) photos.set(item, image.bytes)
  })
  signal.throwIfAborted()
  // 取图有先后，按搜索给的顺序排回来
  const shown = new Map(
    list.flatMap((item) => (photos.has(item) ? [[item, photos.get(item)!]] : []))
  )
  let verdicts: Map<WebSearchItem, Verdict> | undefined
  if (shown.size) {
    if (await use.judgeReady()) verdicts = await judgeAll(run, shown, use.judge)
    if (!verdicts && !signal.aborted) verdicts = await pickFromSheets(run, shown, use.look)
  }
  signal.throwIfAborted()
  const unchecked = shown.size > 0 && !verdicts
  verdicts ??= new Map([...shown.keys()].map((item, n) => [item, { group, score: -n }]))

  for (const item of args.have) {
    const path = item.origin === 'web' ? item.preview : item.kind === 'image' && item.source
    if (path && !run.prints.has(path)) run.prints.set(path, await use.print(path).catch(() => 0n))
  }
  for (const item of args.have) run.pages.add(pageOf(item.source, item.image))
  const need = [...args.need]
  const spare = run.spare.splice(0)
  undo.push(() => run.spare.push(...spare))
  // 名额有限，先给不像 AI 生成的
  const ranked = [...spare, ...verdicts].sort(
    ([, a], [, b]) => Number(!!a.ai) - Number(!!b.ai) || b.score - a.score
  )
  const kept: { rank: number; item: Omit<ReferenceCandidate, 'id'> }[] = []
  const queue = [...ranked.entries()]
  await each(
    Array.from({ length: Math.min(8, queue.length) }),
    8,
    async function take(): Promise<void> {
      for (;;) {
        // 名额先占上，取不到图再让出来给后面的
        const at = queue.findIndex(
          ([, [item, verdict]]) =>
            need[verdict.group] > 0 && !run.pages.has(pageOf(item.url, item.previews?.[0]))
        )
        if (at < 0 || signal.aborted) return
        const [[rank, [item, verdict]]] = queue.splice(at, 1)
        const page = pageOf(item.url, item.previews?.[0])
        need[verdict.group]--
        run.pages.add(page)
        const stop = AbortSignal.any([signal, AbortSignal.timeout(SAVE_MS)])
        const picture = await use.save(item.previews!, folder, stop)
        const print = picture && (await use.print(picture.preview).catch(() => 0n))
        // 中间没有等待，两张一样的不会同时过
        if (
          !picture ||
          print === undefined ||
          run.prints.has(picture.preview) ||
          [...run.prints.values()].some((other) => lookalike(other, print))
        ) {
          need[verdict.group]++
          run.pages.delete(page)
          continue
        }
        run.prints.set(picture.preview, print)
        undo.push(() => {
          run.prints.delete(picture.preview)
          run.pages.delete(page)
        })
        const entry = {
          kind: 'image' as const,
          origin: 'web' as const,
          source: item.url,
          title: (item.title || new URL(item.url).hostname).slice(0, 160),
          direction: run.groups[verdict.group].name,
          ...(verdict.ai ? { suspectAi: true } : {}),
          ...picture
        }
        kept.push({ rank, item: entry })
        const best = run.best.get(verdict.group)
        if (!unchecked && (!best || best.score < verdict.score))
          run.best.set(verdict.group, { score: verdict.score, item: { ...entry, id: 'best' } })
      }
    }
  )
  signal.throwIfAborted()
  run.tried.push({ ...args.query, seen: shown.size, kept: verdicts.size })
  // 没核对过的不留，按先后收来的本来就不分好坏
  if (!unchecked)
    run.spare.push(
      ...queue
        .map(([, entry]) => entry)
        .filter(([item]) => !run.pages.has(pageOf(item.url, item.previews?.[0])))
    )
  return {
    items: kept.sort((a, b) => a.rank - b.rank).map(({ item }) => item),
    seen: shown.size,
    unchecked
  }
}

export function stopGather(id: string): void {
  runs.get(id)?.stop.abort()
}
