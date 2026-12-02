/** 全局搜索对话：主进程扫对话正文，渲染层拿去拼标题、跳到那条消息 */

export interface ChatSearchHit {
  messageId: string
  role: 'user' | 'assistant'
  /** 命中处前后的一小段原文，空白已压成单个空格 */
  snippet: string
  /** 命中词在 snippet 里的位置 */
  matchStart: number
  matchLength: number
}

export interface ChatSearchSessionResult {
  sid: string
  /** 这个对话里一共命中几条消息 */
  hitCount: number
  /** 只带最前面几条，够用户认出是哪次对话 */
  hits: ChatSearchHit[]
}
