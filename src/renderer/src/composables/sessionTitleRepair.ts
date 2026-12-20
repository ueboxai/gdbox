/**
 * 修掉旧版本留下的错标题。
 *
 * 0.3.2 及以前，主进程把取名请求里的系统提示又当成一条用户消息发了一遍
 * （`main/ai/messageConverter.ts`）。轻量档的小模型读到的「用户第一条消息」就是
 * 取名规则本身，于是给对话起名「对话标题生成规则」「对话标题生成规范」。
 *
 * 启动时扫一遍，标题在描述取名规则的对话按整段对话重起一次名；模型没配或调用
 * 失败时退回截断的第一个提问 —— 和新对话在模型回来前顶着的那个一样。
 * 扫完记一笔，之后不再扫。
 *
 * 认错的代价很低：一条真在聊「标题怎么起」的对话被认进来，重起名之后多半还叫
 * 原来那个名字。
 */
import { retitleSession, type ExcerptMessage } from './sessionRetitle'

export const TITLE_REPAIR_DONE_KEY = 'gdbox.sessionTitleRepair.v1'

/** 截断标题的长度，和 `chatSendPrimitives` 里新对话顶着的那个一致 */
const FALLBACK_TITLE_CHARS = 20

/**
 * 标题在说「怎么给对话起名」，而不是对话本身。
 *
 * 必须带「标题 / title」：只看「命名规范」会把 UE 用户常聊的资产命名规范也认进来。
 */
export function isRuleEchoTitle(title: string | undefined): boolean {
  const text = (title || '').trim()
  return (
    (/标题/.test(text) && /生成|命名|起名|规则|规范/.test(text)) ||
    (/\btitles?\b/i.test(text) && /\b(?:generat\w*|rules?|guidelines?|naming)\b/i.test(text))
  )
}

function firstQuestion(messages: readonly ExcerptMessage[]): string {
  for (const message of messages) {
    if (message.role !== 'user') continue
    const raw =
      typeof message.content === 'string'
        ? message.content
        : message.content
            .filter((part) => part.type === 'text' && part.text)
            .map((part) => part.text)
            .join(' ')
    const text = raw.replace(/\s+/g, ' ').trim()
    if (text) return text.slice(0, FALLBACK_TITLE_CHARS)
  }
  return ''
}

export interface TitleRepairDeps {
  sessions: () => ReadonlyArray<{
    id: string
    title: string
    model?: { providerId: string; modelId: string }
  }>
  getMessages: (chatSid: string) => readonly ExcerptMessage[]
  getTitle: (chatSid: string) => string | undefined
  applyTitle: (chatSid: string, title: string, previousTitle: string) => void
  storage?: Pick<Storage, 'getItem' | 'setItem'>
}

/** @returns 改了名的对话数 */
export async function repairRuleEchoTitles(deps: TitleRepairDeps): Promise<number> {
  const storage = deps.storage ?? localStorage
  if (storage.getItem(TITLE_REPAIR_DONE_KEY)) return 0

  const targets = deps.sessions().filter((session) => isRuleEchoTitle(session.title))
  let repaired = 0
  // 一条一条来：都是轻量档的调用，并发打出去只会撞上厂商的限流
  for (const { id, title: previousTitle, model } of targets) {
    const messages = deps.getMessages(id)
    const apply = (title: string): void => {
      deps.applyTitle(id, title, previousTitle)
      repaired += 1
    }
    const outcome = await retitleSession(id, messages, apply, () => deps.getTitle(id), { model })
    if (outcome === 'ok') continue
    // 起名期间用户自己改了名，或者这条对话正在别处起名：不动它
    if (outcome === 'skipped' || deps.getTitle(id) !== previousTitle) continue
    const fallback = firstQuestion(messages)
    if (fallback) apply(fallback)
  }

  storage.setItem(TITLE_REPAIR_DONE_KEY, String(Date.now()))
  return repaired
}
