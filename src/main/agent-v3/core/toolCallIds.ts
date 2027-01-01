/**
 * 发请求前，给历史里重复的工具调用 ID 换一个新的。
 *
 * Claude 接口遇到重复 ID 直接回 400（`tool_use ids must be unique`）。历史每次都整段重发，
 * 所以只要混进一个重复 ID，这个对话之后的每次请求都会失败。
 *
 * 只改发给模型的那份，盘上的会话不动。新 ID 只由它前面的消息决定、不带随机数：
 * 对话变长时，已经发过的前缀逐字节不变，Prompt Cache 照常命中。
 */

/** OpenAI Chat Completions 的上限 */
const MAX_CALL_ID = 40

/** Responses 的 ID 是 call_id|item_id，调用和结果只靠 call_id 配对。 */
function callIdOf(id: string): string {
  return id.split('|', 1)[0]
}

// pi 在切到 Claude 时会把标点换成下划线并截至 64 位。Responses 还会去掉末尾的下划线。
// 只用转换后的形式查重，原始 ID（含推理项 ID）尽量保留，视觉模型临时接手时也能复用。
function normalized(id: string): string {
  return id
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 64)
    .replace(/_+$/, '')
}

function renamed(stem: string, attempt: number): string {
  const suffix = `_dup${attempt}`
  return stem.slice(0, MAX_CALL_ID - suffix.length) + suffix
}

interface ToolCall {
  id: string
  name?: string
  blockIndex: number
  resultIndex?: number
}

interface MessageLike {
  role?: string
  content?: unknown
  toolCallId?: string
  toolName?: string
}

/** 每条结果只能认领一次调用。同 ID 按工具名配对，同名或旧记录没有名称时按出现顺序。 */
export function toolBatch(
  messages: readonly unknown[],
  index: number
): {
  calls: ToolCall[]
  end: number
} {
  const message = messages[index] as MessageLike
  const calls: ToolCall[] = []
  let end = index + 1
  if (message?.role !== 'assistant' || !Array.isArray(message.content)) return { calls, end }

  for (const [blockIndex, part] of message.content.entries()) {
    if (part?.type === 'toolCall' && typeof part.id === 'string' && part.id) {
      calls.push({ id: part.id, name: part.name, blockIndex })
    }
  }
  // 下一条用户消息或模型回复开始新的一批，不能跨轮借用同 ID 的回答。
  for (; end < messages.length; end++) {
    const reply = messages[end] as MessageLike
    if (reply?.role === 'system') continue
    if (reply?.role !== 'toolResult') break
    const call = calls.find(
      (item) =>
        item.id === reply.toolCallId &&
        item.resultIndex === undefined &&
        (!reply.toolName || !item.name || item.name === reply.toolName)
    )
    if (call) call.resultIndex = end
  }
  return { calls, end }
}

export function dedupeToolCallIds<T>(messages: T[]): T[] {
  const used = new Set<string>()
  const nextSuffix = new Map<string, number>()
  let result = messages
  for (const [index, message] of messages.entries()) {
    const record = message as MessageLike
    if (record?.role !== 'assistant' || !Array.isArray(record.content)) continue
    const { calls } = toolBatch(messages, index)
    let content: unknown[] | undefined
    for (const call of calls) {
      const full = normalized(call.id)
      const stem = normalized(callIdOf(call.id))
      if (!used.has(full) && !used.has(stem)) {
        used.add(full)
        used.add(stem)
        continue
      }
      // 有些供应商每一轮都从相同的编号开始。不要每次都从 2 重试。
      let attempt = nextSuffix.get(stem) ?? 2
      let id = renamed(stem, attempt)
      while (used.has(id)) id = renamed(stem, ++attempt)
      nextSuffix.set(stem, attempt + 1)
      used.add(id)

      if (result === messages) result = messages.slice()
      content ??= [...record.content]
      content[call.blockIndex] = { ...record.content[call.blockIndex], id }
      if (call.resultIndex !== undefined) {
        result[call.resultIndex] = { ...messages[call.resultIndex], toolCallId: id }
      }
    }
    if (content) result[index] = { ...record, content } as T
  }
  return result
}
