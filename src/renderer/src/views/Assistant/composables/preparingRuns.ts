/**
 * 还在做准备（查知识库、定模型）、没交给主进程的那几轮，按内核 session 记，值是怎么停掉它。
 *
 * 模块级的：发起的可能是应用级运行器，按停止的是页面、手机或语音。
 */
export const preparingRuns = new Map<string, () => void>()

/**
 * 停掉准备中的那一轮，没有就回 false。
 *
 * 停止要先走这里，不能直接问主进程：它没见过这一轮，只会回「没什么可停的」，
 * 也不会发 `released`；等回执的工夫里准备做完，这一轮反而发出去了。
 */
export function stopPreparingRun(agentSessionId: string): boolean {
  const stop = preparingRuns.get(agentSessionId)
  stop?.()
  return !!stop
}
