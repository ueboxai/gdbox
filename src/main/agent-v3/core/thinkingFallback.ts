/**
 * 思考档位请求被拒时，接下来换哪几种发法试（纯函数，发请求的在 streamFn.ts）。
 *
 * 只在用户**明确选了一档思考**时才有的试：`auto` 不带思考字段，`off` 已经是最低。
 * 先原样再发一次：同一个请求第二次也被拒，才算是这一档发不出去。
 * 有的中转站背后是一池账号，偶尔一个 400 和思考无关，不先对照就会把它记成「这档被拒」，
 * 接下来一个月这个模型都不思考。确认被拒之后，按「对用户损失最小的先试」：
 *   1. 档位不变，只换 Claude 的思考请求格式（自适应 ↔ 预算）—— 通了什么都不丢
 *   2. 一档一档往下降
 *   3. 不思考
 * 哪一种通了就用哪一种，并记下来（见 ai/modelLearned.ts）。原样重发就通了的，什么都不记。
 *
 * 不读报错原文猜原因：各家措辞不一样。换着发、看哪种通，和 `ai/probe.ts` 的 probeChat 同一个办法。
 */

/** 档位从低到高。和 streamFn.ts 的 THINKING_LEVEL_LADDER 去掉 auto 之后一致 */
const ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

const rank = (level: string): number => ORDER.indexOf(level as (typeof ORDER)[number])

export interface ThinkingAttempt {
  level: string
  /** 换成另一种思考请求格式发 */
  flipFormat: boolean
  /** 原样再发一次：通了说明刚才那次被拒和思考档位无关 */
  repeat?: true
}

/** 这个档位记过被拒：改用它下面没被拒的最高一档，都被拒了就不思考 */
export function capThinkingLevel(
  requested: string,
  supported: readonly string[],
  rejected: readonly string[]
): string {
  if (!rejected.includes(requested)) return requested
  const lower = supported
    .filter(
      (level) => level !== 'off' && rank(level) < rank(requested) && !rejected.includes(level)
    )
    .sort((a, b) => rank(b) - rank(a))
  return lower[0] ?? 'off'
}

/** `level` 被拒之后依次试的发法 */
export function thinkingFallbacks(args: {
  level: string
  supported: readonly string[]
  /** 这个模型的思考有两种请求格式可换（Anthropic Messages） */
  canFlipFormat: boolean
  /** 记过被拒的档位：不用再试 */
  rejected?: readonly string[]
}): ThinkingAttempt[] {
  const { level, supported, canFlipFormat, rejected = [] } = args
  if (level === 'off' || rank(level) < 0) return []
  const attempts: ThinkingAttempt[] = [{ level, flipFormat: false, repeat: true }]
  if (canFlipFormat) attempts.push({ level, flipFormat: true })
  const lower = supported
    .filter((item) => item !== 'off' && rank(item) >= 0 && rank(item) < rank(level))
    .filter((item) => !rejected.includes(item))
    .sort((a, b) => rank(b) - rank(a))
  for (const item of lower) attempts.push({ level: item, flipFormat: false })
  attempts.push({ level: 'off', flipFormat: false })
  return attempts
}

/** 从 `from` 一路试到 `to` 才通：中间被拒的那几档（含 `from`，不含 `to`） */
export function rejectedBetween(from: string, to: string, supported: readonly string[]): string[] {
  return [from, ...supported.filter((level) => rank(level) < rank(from) && rank(level) > rank(to))]
    .filter((level, index, all) => level !== 'off' && all.indexOf(level) === index)
    .sort((a, b) => rank(b) - rank(a))
}
