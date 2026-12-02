import type { ChatSearchSessionResult } from '../../../../shared/chatSearch'

export interface ChatSearchSessionLike {
  id: string
  title: string
  updatedAt: number
}

export interface ChatSearchGroup {
  sid: string
  title: string
  /** 标题里命中的位置；没命中是 -1 */
  titleMatch: number
  hitCount: number
  hits: ChatSearchSessionResult['hits']
}

/**
 * 正文命中和标题命中合成一份，按最近活动排。
 * 侧边栏里已经没有的对话（删了、子任务）不出现。
 */
export function mergeChatSearch(
  query: string,
  sessions: readonly ChatSearchSessionLike[],
  bodyResults: readonly ChatSearchSessionResult[]
): ChatSearchGroup[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const bySid = new Map(bodyResults.map((r) => [r.sid, r]))
  return sessions
    .map((session) => {
      const body = bySid.get(session.id)
      const titleMatch = session.title.toLowerCase().indexOf(needle)
      return { session, body, titleMatch }
    })
    .filter(({ body, titleMatch }) => body || titleMatch >= 0)
    .sort((a, b) => b.session.updatedAt - a.session.updatedAt)
    .map(({ session, body, titleMatch }) => ({
      sid: session.id,
      title: session.title,
      titleMatch,
      hitCount: body?.hitCount ?? 0,
      hits: body?.hits ?? []
    }))
}

/** 把一段文字按命中位置切成三截，模板里中间那截加高亮 */
export function splitAtMatch(
  text: string,
  start: number,
  length: number
): [string, string, string] {
  if (start < 0 || length <= 0) return [text, '', '']
  return [text.slice(0, start), text.slice(start, start + length), text.slice(start + length)]
}
