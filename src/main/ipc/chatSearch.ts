/**
 * 在所有对话正文里找关键词。
 *
 * 正文一个对话一个文件（见 `chatSessionFiles.ts`），整份 JSON 里大头是工具进度，
 * 能搜的只有用户和助手说的话。每个文件解析一次，把文字留在内存里，按修改时间和大小
 * 判断要不要重读 —— 第一次搜要把所有文件过一遍，之后只读改过的那几个。
 */

import { promises as fs } from 'fs'
import type { ChatSearchHit, ChatSearchSessionResult } from '../../shared/chatSearch'

interface SearchableMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  lower: string
}

interface CachedFile {
  mtimeMs: number
  size: number
  messages: SearchableMessage[]
}

const HITS_PER_SESSION = 3
const MAX_SESSIONS = 50
/** 命中前最多带多少字；往前找得到句子开头就从句子开头起 */
const SNIPPET_BEFORE = 40
const SNIPPET_AFTER = 90
const SENTENCE_BREAK = /[\n。！？!?；;]/

/** 音视频引用是给 streamFn 换链接用的标记，不是谁说的话 */
const MEDIA_REF_PREFIX = '[[uebox-media '

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(
      (block): block is { type: 'text'; text: string } =>
        (block as { type?: unknown })?.type === 'text' &&
        typeof (block as { text?: unknown }).text === 'string' &&
        !(block as { text: string }).text.startsWith(MEDIA_REF_PREFIX)
    )
    .map((block) => block.text)
    .join('\n')
}

export function searchableMessagesOf(json: string): SearchableMessage[] {
  const data = JSON.parse(json) as { messages?: unknown }
  if (!Array.isArray(data.messages)) return []
  const out: SearchableMessage[] = []
  for (const raw of data.messages) {
    const m = raw as { id?: unknown; role?: unknown; content?: unknown }
    if (typeof m?.id !== 'string') continue
    if (m.role !== 'user' && m.role !== 'assistant') continue
    const text = textOf(m.content)
    if (!text.trim()) continue
    out.push({ id: m.id, role: m.role, text, lower: text.toLowerCase() })
  }
  return out
}

/** 片段里不要 Markdown 符号和换行：搜索结果是给人扫一眼的，不是原文 */
function plain(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(^|\n)\s*([-+]|\d+\.)\s+/g, '$1')
    .replace(/[*`#>|~]+/g, '')
    .replace(/\s+/g, ' ')
}

/** 片段从哪开始：往前找句子开头，找不到就从一个词的边界开始，别切在单词中间 */
function snippetStart(text: string, start: number): number {
  const from = Math.max(0, start - SNIPPET_BEFORE)
  for (let i = start - 1; i >= from; i--) {
    if (SENTENCE_BREAK.test(text[i])) return i + 1
  }
  if (from === 0) return 0
  const space = text.slice(from, start).search(/\s/)
  return space >= 0 ? from + space + 1 : from
}

export function snippetAround(text: string, start: number, length: number): ChatSearchHit {
  const from = snippetStart(text, start)
  const to = Math.min(text.length, start + length + SNIPPET_AFTER)
  const before =
    (from > 0 && !SENTENCE_BREAK.test(text[from - 1]) ? '…' : '') +
    plain(text.slice(from, start)).trimStart()
  const match = text.slice(start, start + length).replace(/\s+/g, ' ')
  const after = plain(text.slice(start + length, to)).trimEnd() + (to < text.length ? '…' : '')
  return {
    messageId: '',
    role: 'user',
    snippet: before + match + after,
    matchStart: before.length,
    matchLength: match.length
  }
}

export class ChatSearchIndex {
  private cache = new Map<string, CachedFile>()

  private async messagesOf(
    path: string,
    stat: { mtimeMs: number; size: number } | null
  ): Promise<SearchableMessage[]> {
    if (!stat) {
      this.cache.delete(path)
      return []
    }
    const cached = this.cache.get(path)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.messages
    }
    let messages: SearchableMessage[] = []
    try {
      messages = searchableMessagesOf(await fs.readFile(path, 'utf8'))
    } catch {
      // 写到一半的文件：这次当没有，下次修改时间变了会重读
    }
    this.cache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, messages })
    return messages
  }

  async search(
    files: ReadonlyArray<{ sid: string; path: string }>,
    query: string
  ): Promise<ChatSearchSessionResult[]> {
    const needle = query.trim().toLowerCase()
    if (!needle) return []
    // 先并发看一遍修改时间：几百个文件挨个 stat 比在内存里扫一遍还慢
    const stats = await Promise.all(files.map(({ path }) => fs.stat(path).catch(() => null)))
    const results: ChatSearchSessionResult[] = []
    for (const [i, { sid, path }] of files.entries()) {
      const messages = await this.messagesOf(path, stats[i])
      let hitCount = 0
      const hits: ChatSearchHit[] = []
      for (const m of messages) {
        const at = m.lower.indexOf(needle)
        if (at < 0) continue
        hitCount++
        if (hits.length < HITS_PER_SESSION) {
          hits.push({
            ...snippetAround(m.text, at, needle.length),
            messageId: m.id,
            role: m.role
          })
        }
      }
      if (hitCount > 0) results.push({ sid, hitCount, hits })
    }
    return results.sort((a, b) => b.hitCount - a.hitCount).slice(0, MAX_SESSIONS)
  }
}
