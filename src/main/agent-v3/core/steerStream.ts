import type { StreamFn } from '@earendil-works/pi-agent-core'
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai'

/**
 * 抢占一次推理，保留 pi 当前循环和整轮的停止信号。只给这次模型请求传子信号。
 * 部分供应商不响应取消，所以直接关闭交给 pi 的流，并丢弃随后到达的旧事件。
 * 完成事件交给 pi 之后，是否执行工具由执行入口再次检查。
 */
export function steerStream(inner: StreamFn, nextInput: () => AbortSignal): StreamFn {
  return (model, context, options) => {
    const out = createAssistantMessageEventStream()
    const steer = nextInput()
    const stop = options?.signal
    const signal = stop ? AbortSignal.any([stop, steer]) : steer
    let closed = false
    let partial: AssistantMessage | undefined

    function close(): void {
      closed = true
      signal.removeEventListener('abort', onAbort)
    }

    function finish(error?: string): void {
      if (closed) return
      close()
      const reason = stop?.aborted ? 'aborted' : steer.aborted ? 'stop' : 'error'
      // 缺失签名的思考和不完整的工具参数均不可重放。正文已展示的部分仍留在时间线上。
      const message: AssistantMessage = {
        role: 'assistant',
        api: model.api,
        model: model.id,
        provider: model.provider,
        content: (partial?.content ?? [])
          .filter((part) => part.type === 'text')
          .map((part) => ({ type: 'text' as const, text: part.text })),
        timestamp: partial?.timestamp ?? Date.now(),
        usage: partial?.usage ?? {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
        },
        stopReason: reason
      }
      if (reason === 'stop') {
        message.rawStopReason = 'uebox_steer'
        out.push({ type: 'done', reason, message })
      } else {
        message.errorMessage =
          reason === 'aborted' ? 'Operation aborted' : (error ?? 'Model stream ended unexpectedly')
        out.push({ type: 'error', reason, error: message })
      }
      out.end()
    }
    function onAbort(): void {
      finish()
    }

    if (signal.aborted) {
      finish()
      return out
    }
    signal.addEventListener('abort', onAbort, { once: true })
    void (async () => {
      const stream = await inner(model, context, { ...options, signal })
      for await (const event of stream) {
        if (closed) return
        if (event.type === 'done' || event.type === 'error') {
          close()
          out.push(event)
          out.end()
          return
        }
        partial = event.partial
        out.push(event)
      }
      finish()
    })().catch((error: unknown) => finish(error instanceof Error ? error.message : String(error)))
    return out
  }
}
