import type { ProviderStreams } from '@earendil-works/pi-ai'

/**
 * 把 Codex 请求顶层的 `instructions` 挪成 `input` 第一条 `developer` 消息。
 *
 * 从 GPT-6.2 起，OpenAI 把 `instructions` 接在 `input` 后面，落在可缓存的前缀之外：
 * 内容一字不变，每次请求也按未缓存输入计费。放进 `input` 开头就能命中缓存，
 * 用 `previous_response_id` 续传时也不用重发。官方 Codex 也是这么发的。
 * 见 https://developers.openai.com/api/docs/guides/prompt-caching
 *
 * pi-ai 1.6.0 起自己就这么发，请求体里不再有 `instructions`，这里原样放过；
 * 升到那一版之后本文件可以删掉。
 */
export function moveInstructionsIntoInput(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object') return payload
  const { instructions, input, ...rest } = payload as { instructions?: unknown; input?: unknown }
  if (typeof instructions !== 'string' || !instructions || !Array.isArray(input)) return payload
  return {
    ...rest,
    input: [
      {
        type: 'message',
        role: 'developer',
        content: [{ type: 'input_text', text: instructions }]
      },
      ...input
    ]
  }
}

/** 先挪再交给调用方的 `onPayload`：诊断和体量统计看到的就是真正发出去的那份 */
function withMovedInstructions<
  T extends
    | Parameters<ProviderStreams['stream']>[2]
    | Parameters<ProviderStreams['streamSimple']>[2]
>(options: T): T {
  return {
    ...options,
    onPayload: async (payload, model) => {
      const moved = moveInstructionsIntoInput(payload)
      return (await options?.onPayload?.(moved, model)) ?? moved
    }
  } as T
}

/** 装在 provider 上，对话、单次补全和连接测试走的是同一条路 */
export function withCacheableInstructions(streams: ProviderStreams): ProviderStreams {
  return {
    ...streams,
    stream: (model, context, options) =>
      streams.stream(model, context, withMovedInstructions(options)),
    streamSimple: (model, context, options) =>
      streams.streamSimple(model, context, withMovedInstructions(options))
  }
}
