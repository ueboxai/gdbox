import { computed, type ComputedRef, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import { message } from '@renderer/utils/messageManager'
import { formatTokenCount } from './tokenUsageFormat'

type ContextUsage = { tokens: number; contextWindow: number; compactAt?: number }

export interface ContextUsageState {
  usage: ComputedRef<ContextUsage | undefined>
  percent: ComputedRef<number>
  percentLabel: ComputedRef<string>
  high: ComputedRef<boolean>
  compacting: ComputedRef<boolean>
  compact: () => Promise<void>
}

/** 到这个比例就提醒：再往后会触发自动压缩，早期结论可能被摘要掉 */
export const CONTEXT_HIGH_PERCENT = 80

/**
 * 一条对话的上下文用量，和手动压缩。
 *
 * 数由内核在每轮组装上下文时推给界面（含系统提示词、工具定义、压缩后的摘要），
 * 第一轮跑起来之前没有数据，那时 `usage` 为空、界面不显示 —— 宁可空着，
 * 也不给一个估出来会误导的数。
 *
 * 活动面板和顶栏开关共用同一条提醒线。
 */
export function useContextUsage(chatSid: Ref<string | undefined>): ContextUsageState {
  const { t } = useI18n()
  const store = useChatSessionsStore()

  const usage = computed(() => (chatSid.value ? store.getContextUsage(chatSid.value) : undefined))

  const percent = computed(() => {
    const value = usage.value
    if (!value || value.contextWindow <= 0) return 0
    return Math.min(100, Math.round((value.tokens / value.contextWindow) * 100))
  })

  /** 大窗口模型聊十几轮也才百分之几，一直显示 0% 会让人以为坏了 */
  const percentLabel = computed(() => (percent.value < 1 ? '<1%' : `${percent.value}%`))

  const high = computed(() => {
    const value = usage.value
    if (!value || value.contextWindow <= 0) return false
    // 大窗口到 80% 提醒。小窗口的压缩线可能更早，也给用户留出窗口的 5%。
    const { tokens, contextWindow, compactAt } = value
    return (
      tokens >= (contextWindow * CONTEXT_HIGH_PERCENT) / 100 ||
      (compactAt !== undefined && compactAt > 0 && compactAt - tokens <= contextWindow * 0.05)
    )
  })

  /** 记在 store 里按对话分开，切走标签页再回来还能看到「正在压」 */
  const compacting = computed(() => (chatSid.value ? store.isCompacting(chatSid.value) : false))

  /**
   * 自动压缩只在快撑满时才动手，但用户常常提前就想压：一段探索跑完了、
   * 接下来换个方向，早期那堆试错留着只是占地方还让模型分心。
   */
  async function compact(): Promise<void> {
    // 先把对话定下来：压缩期间用户可能切到别的对话，await 回来再读就会把新用量写到别人头上
    const sid = chatSid.value
    if (!sid || store.isCompacting(sid)) return
    const sessionId = store.getAgentSessionId(sid)
    if (!sessionId) {
      message.warning(t('assistantInputComposer.compactNoSession'))
      return
    }

    store.setCompacting(sid, true)
    try {
      const result = await window.api.agentV3.compact({ sessionId })
      if (!result.success) {
        if (result.reason === 'summary-failed' && result.error) {
          message.warning(t('assistantInputComposer.compactFailedWith', { error: result.error }))
          return
        }
        // 主进程只回「哪一种情况」，措辞在这里（主进程写的是实现语言，也绕过 i18n）
        const key = result.reason && result.reason !== 'error' ? result.reason : ''
        message.warning(
          key
            ? t(`assistantInputComposer.compactReason.${key}`)
            : result.error || t('assistantInputComposer.compactFailed')
        )
        return
      }
      // 压完立刻刷新到新值，否则数字纹丝不动，用户只能怀疑没生效（下一轮才会重新上报）
      if (result.tokensAfter !== undefined && result.contextWindow) {
        // 压缩线跟着窗口走，窗口没变就沿用上一次报上来的
        const compactAt = store.getContextUsage(sid)?.compactAt
        store.setContextUsage(sid, {
          tokens: result.tokensAfter,
          contextWindow: result.contextWindow,
          ...(compactAt ? { compactAt } : {})
        })
      }
      message.success(
        t('assistantInputComposer.compactDone', {
          before: formatTokenCount(result.tokensBefore ?? 0),
          after: formatTokenCount(result.tokensAfter ?? 0)
        })
      )
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error))
    } finally {
      store.setCompacting(sid, false)
    }
  }

  return { usage, percent, percentLabel, high, compacting, compact }
}
