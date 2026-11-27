/**
 * 制作人等团队：后台派出去的活交回来、队员发来的话。
 *
 * 盒子里的制作人在收尾时等（交付闸 `createTeamGate` 的 `awaitTeam`）；混合团队的制作人在
 * Claude Code 里，用 `team_wait` 等（`hybridTeam.ts`）。两边看的是同一份 `TeamLive`。
 */

import type { TeamLive } from './teamLive'
import { PRODUCER, type TeamStore } from './teamStore'
import { formatMail } from './teamTools'

/** 等后台的活时，多久看一眼制作人的队列里有没有插进来的话。只看本地状态，不调模型 */
export const TEAM_NEWS_POLL_MS = 1_000

/** 「美术 (3 min), 策划 (1 min)」：谁还在干后台的活、干了多久 */
export function describePendingJobs(
  pending: ReadonlyArray<{ member: string; startedAt: number }>,
  now: number = Date.now()
): string {
  return pending
    .map((job) => `${job.member} (${Math.round((now - job.startedAt) / 60_000)} min)`)
    .join(', ')
}

/**
 * 制作人想收尾时，团队这边还有没有事：
 * 后台派出去的活还在跑，就一直等，直到有一件交回来（结论会插进制作人的下一步），
 * 或者制作人的队列里插进来别的话（用户发话、队员要它当场回、编辑器崩了的通知）；
 * 信箱里有没看的留言就补给它。
 *
 * 等的时候不叫醒制作人。以前每 10 分钟补一句「队员还在干，你再等等」，那一轮没有任何新东西，
 * 却要把制作人整个上下文重发一遍：队员卡着交不回时，一晚上就这样扣光了积分（2026-11-24 用户反馈）。
 * 队员一直交不回，这一轮就一直挂着（界面上还是在跑），用户点停止就结束。
 *
 * 等待挡在 turn_end 上，内核要等它返回才去取插进来的话，所以 `hasNews` 必须看着，
 * 否则用户这时候发的话要等到有活交回才被看到。
 */
export async function awaitTeamWork(
  team: { live?: TeamLive; store: TeamStore } | undefined,
  signal?: AbortSignal,
  hasNews: () => boolean = () => false
): Promise<{ continued?: boolean; followUp?: string } | null> {
  if (!team?.live) return null
  if (team.live.pendingJobs().length > 0) {
    while (!hasNews() && team.live.pendingJobs().length > 0) {
      if (await team.live.nextSettle(TEAM_NEWS_POLL_MS, signal)) break
    }
    return { continued: true }
  }
  const inbox = await team.store.takeInbox(PRODUCER)
  if (inbox.length > 0) {
    return {
      followUp: formatMail('[team mode · notes for you] This is not the user speaking.', inbox)
    }
  }
  return null
}
