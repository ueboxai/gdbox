/**
 * 发送前核一遍：这一条用户消息，当前模型一次装不装得下。
 *
 * ## 为什么要在本地拦
 *
 * 装不下的消息发出去只有一个结局：厂商拒绝（有的网关连原因都不给，界面只看到
 * 「stream ended without a stop reason」）。更糟的是消息在那之前已经落进 transcript，
 * pi 每轮重发整条历史，「继续尝试」只是再失败一次 —— 这条对话从此报废。
 * 压缩也救不了：最新这条用户消息是必须原样保留的那一段。
 *
 * 所以在它进内核之前拦：不落盘、不发请求，把话原样留在用户手里。
 * Claude Code（Prompt is too long）和 claude.ai（超出长度上限）都是本地拒绝。
 *
 * ## 这一道和附件那一道的分工
 *
 * 文档附件在解析时就按固定上限改成只给路径（`services/attachmentSpill.ts`），正常
 * 用不到这里。这里兜的是剩下的来源：直接粘进输入框的长文本、小窗口模型上的多份文档、
 * 以后新增的任何一条往用户消息里拼内容的路。
 *
 * ## 上限怎么算
 *
 * 窗口里要同时放下系统提示词、工具定义、这条消息和模型的回话。复用现成的两个数：
 * `inputTokenBudget` 扣一成窗口给提示词与分词误差，回话按 `MIN_OUTPUT_TOKENS` 留
 * （低于它思考模型想到一半就被截断，见 `contextOverflow.ts`）。历史对话不算在内 ——
 * 那部分压缩腾得出来。
 */

import {
  DEFAULT_CONTEXT_WINDOW,
  estimateTokens,
  inputTokenBudget
} from '../../../shared/tokenBudget'
import { MIN_OUTPUT_TOKENS } from './contextOverflow'

interface ModelWindow {
  contextWindow?: number
  maxTokens?: number
}

/** 当前模型一条用户消息最多多少 token */
export function promptTokenLimit(model: ModelWindow): number {
  const contextWindow = model.contextWindow && model.contextWindow > 0 ? model.contextWindow : 0
  return inputTokenBudget(
    {
      contextWindow: contextWindow || DEFAULT_CONTEXT_WINDOW,
      maxOutputTokens: model.maxTokens && model.maxTokens > 0 ? model.maxTokens : MIN_OUTPUT_TOKENS
    },
    MIN_OUTPUT_TOKENS
  )
}

export interface OversizedPrompt {
  /** 这条消息估出来的 token 数 */
  tokens: number
  /** 当前模型一条消息的上限 */
  limit: number
}

/**
 * 这条消息超了就返回两个数，没超返回 undefined。
 *
 * 估算一律往多了估（`estimateTokens`），贴着上限的消息可能被多拦 —— 那种消息就算
 * 发得出去，窗口里也没剩下干活的地方。
 */
export function oversizedPrompt(text: string, model: ModelWindow): OversizedPrompt | undefined {
  const limit = promptTokenLimit(model)
  // 一个字符最多算一个 token：字符数没过线就不用逐字估，绝大多数消息在这里就走了
  if (!text || text.length <= limit) return undefined
  const tokens = estimateTokens(text)
  return tokens > limit ? { tokens, limit } : undefined
}

/** 写进日志和调试台的那句。界面文案按 `PROMPT_TOO_LARGE` 这个码查语言包 */
export function describeOversizedPrompt(info: OversizedPrompt): string {
  return `这条消息约 ${info.tokens} token，超过当前模型一条消息的上限 ${info.limit} token，没有发送。`
}
