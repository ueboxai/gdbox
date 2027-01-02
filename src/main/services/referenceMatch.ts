/**
 * 搜图结果按用户的要求逐条核对，再排序。
 *
 * 图片搜索的结果很少跑题，常见的毛病是**漏条件**：搜「中式庭院 雪景 夜晚」，回来的多半是
 * 没雪的夜景或者白天的雪景。所以不问「像不像」，而是每个条件单独问一遍「图里真的有吗」，
 * 分数取各条件概率的乘积 —— 缺任何一条都会掉下去。整句一起打分试过，漏掉视角的图照样得高分。
 *
 * 只排序、不删图：没有哪个固定分数能对所有搜索词都合适，而排在后面的图本来就轮不到展示。
 * 用的是搜索站给的小图，选出来的才去下原图。没配判定模型、判不了、超时，一律保持原来的顺序。
 */
import { randomUUID } from 'node:crypto'
import { judge, judgeSeesImages, type JudgeQuestion, type JudgeResult } from '../ai/judge'
import { getSharp } from '../utils/sharpLoader'
import { logger } from './logger'
import type { WebSearchItem } from './webSearch'

/** 一次核对多少张。必应图片首屏大约就这么多 */
export const MATCH_POOL = 40
const WORKERS = 10
const DEADLINE_MS = 12_000
/** 正常一张不到两秒。个别卡住的放弃，不让所有人等到总时限 */
const ITEM_MS = 4_000
const MAX_REQUIREMENTS = 6

/** 判定接口要求每边 280～1568 像素 */
const MIN_SIDE = 280
const TARGET_SIDE = 640

/**
 * 把搜索词拆成要逐条核对的条件。
 * 中文搜索词里空格就是断句；英文的空格只是词间隔，拆开会得到「top」「down」这种没法判的词。
 */
export function splitRequirements(query: string): string[] {
  const text = query.replace(/(^|\s)-?(?:site|filetype|inurl|intitle):\S+/gi, ' ')
  const cjk = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(text)
  const parts = [
    ...new Set(
      text
        .split(cjk ? /[\s,，、;；]+/ : /[,;]+/)
        .map((part) => part.trim())
        .filter(Boolean)
    )
  ]
  if (parts.length <= MAX_REQUIREMENTS) return parts
  return [...parts.slice(0, MAX_REQUIREMENTS - 1), parts.slice(MAX_REQUIREMENTS - 1).join(' ')]
}

export async function toJudgeImage(bytes: Buffer, side = TARGET_SIDE): Promise<string> {
  const sharp = await getSharp()
  const { data, info } = await sharp(bytes, { limitInputPixels: 40_000_000 })
    .rotate()
    .flatten({ background: '#fff' })
    .resize(side, side, { fit: 'inside' })
    .toBuffer({ resolveWithObject: true })
  // 特别长或特别扁的图补边到最小尺寸，不拉伸
  const right = Math.max(0, MIN_SIDE - info.width)
  const bottom = Math.max(0, MIN_SIDE - info.height)
  const jpeg = await sharp(data)
    .extend({ right, bottom, background: '#000' })
    .jpeg({ quality: 82 })
    .toBuffer()
  return jpeg.toString('base64')
}

/**
 * 这张图是怎么来的，和别的问题放在同一次请求里问。
 *
 * 要给出别的选项让它选。只问「有没有 AI 的痕迹」，大半电影截图和实拍夜景也会被说成有。
 * 2027-01-02 用来历清楚的图试过：AI 图认出约九成；真人作品一般误标不到 1%，但虚幻里做的
 * 霓虹夜景会有一成左右。所以只标「疑似」、收集时往后排，不能据此丢图。
 */
export const MADE_BY: JudgeQuestion = {
  type: 'choice',
  instructions: 'How was `photo` most likely made?',
  criteria: {
    ai: 'Made by an AI image generator',
    camera: 'Photographed or filmed with a camera',
    game: 'A screenshot of a video game or software',
    artist: 'Painted, drawn or 3D-rendered by a human artist'
  }
}
export function madeByAi(answer: JudgeResult['answers'][string] | undefined): boolean {
  return answer?.type === 'choice' && answer.choice === 'ai'
}

/** 一张图满足全部条件的把握，0～1。判不了回 null */
async function scoreImage(
  requirements: string[],
  bytes: Buffer,
  signal: AbortSignal,
  onError: (error: unknown) => void
): Promise<{ score: number; ai: boolean } | null> {
  const photo = randomUUID()
  const conditions = Object.fromEntries(
    requirements.map((_, index): [string, JudgeQuestion] => [
      `r${index}`,
      {
        type: 'noul',
        // 「雨夜港口」这种复合词要说明缺一部分就算没有，不然没有港口的雨夜街道也会得高分
        instructions: `Does \`photo\` actually show everything named in \`requirements[${index}]\`? Answer no if any part of it, such as the subject or place, is absent.`
      }
    ])
  )
  const questions = { ...conditions, made: MADE_BY }
  const result = await judge({ requirements, photo }, questions, {
    assets: {
      [photo]: { type: 'image', format: 'jpg', data_base64: await toJudgeImage(bytes) }
    },
    signal,
    onError
  })
  if (!result) return null
  let score = 1
  for (const id of Object.keys(conditions)) {
    const answer = result.answers[id]
    if (answer?.type !== 'noul') return null
    score *= answer.noul
  }
  return { score, ai: madeByAi(result.answers.made) }
}

export const referenceMatcher = {
  ready: judgeSeesImages,

  async sort(
    query: string,
    items: WebSearchItem[],
    load: (url: string, signal: AbortSignal) => Promise<Buffer>,
    signal?: AbortSignal
  ): Promise<WebSearchItem[]> {
    const requirements = splitRequirements(query)
    if (!requirements.length || items.length < 2) return items

    const deadline = AbortSignal.timeout(DEADLINE_MS)
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline
    const scores = new Map<WebSearchItem, number>()
    let failure: unknown
    let next = 0
    async function work(): Promise<void> {
      while (next < items.length && !stop.aborted) {
        // 一张都没成过就先失败了，是配置或网络的问题，剩下的不用再试
        if (failure !== undefined && !scores.size) return
        const item = items[next++]
        // 最后一个是搜索站自己的小图，比作品站的原图快，也不会防盗链
        const link = item.previews?.at(-1)
        if (!link) continue
        const own = AbortSignal.any([stop, AbortSignal.timeout(ITEM_MS)])
        const bytes = await load(link, own).catch(() => undefined)
        if (!bytes) continue
        const verdict = await scoreImage(requirements, bytes, own, (error) => {
          failure ??= error
        }).catch(() => null)
        if (!verdict) continue
        scores.set(item, verdict.score)
        if (verdict.ai) item.suspectAi = true
      }
    }
    await Promise.all(Array.from({ length: Math.min(WORKERS, items.length) }, work))
    signal?.throwIfAborted()
    if (failure !== undefined) {
      const reason = failure instanceof Error ? failure.message : String(failure)
      logger.warn(`[ReferenceMatch] ${scores.size}/${items.length} 张完成核对：${reason}`)
    }
    // 稳定排序：没判到的排在判过的后面，彼此保持搜索站给的先后
    return [...items].sort((a, b) => (scores.get(b) ?? -1) - (scores.get(a) ?? -1))
  }
}
