/**
 * 团队模式给手机看的那一份（#15）。
 *
 * 桌面任务板读的 `TeamStateView` 很全（名册、任务板、留言、派活记录、此刻谁在跑），
 * 手机屏幕小、经中转一帧最多 1MB，这里只留回答三件事要的：谁在干什么、什么交了、什么卡着。
 * 队员的状态由「此刻在跑 / 在等」和派活记录推出来，和桌面任务板同一个先后。
 * 交回的报告原文不在这里给，手机点开时按编号单独要。
 */

import { PRODUCER, type TeamStateView, type TeamVerdict } from '../../shared/agentTeam'

export type RemoteMemberStatus =
  | 'working'
  | 'waiting'
  | 'assigned'
  | 'delivered'
  | 'stopped'
  | 'idle'

export interface RemoteTeamMember {
  name: string
  /** 人设的第一行（截短） */
  role: string
  model?: string
  status: RemoteMemberStatus
  /** 最近一条动态：`调用 <工具> <目标>` 或它说的话 */
  activity?: string
  /** 手上这件活（派活那段话的第一行） */
  assignment?: string
  /** 停下的原因 */
  reason?: string
}

export interface RemoteTeamJob {
  id: string
  member: string
  title: string
  outcome?: 'done' | 'stopped'
  reason?: string
  startedAt: number
  endedAt?: number
  /** 有报告原文可看 */
  hasReport: boolean
}

export interface RemoteTeam {
  objective: string
  /** 制作人此刻：在安排 / 在等某几个队员交活 / 没在跑 */
  producer: 'working' | 'waiting' | 'idle'
  /** 制作人正在等谁交活（队员名，原样大小写） */
  awaiting: string[]
  verdict: TeamVerdict | null
  /** 验收之后工程又改过 */
  verdictStale: boolean
  deliveries: number
  ended: boolean
  members: RemoteTeamMember[]
  board: Array<{
    id: string
    title: string
    owner?: string
    status: 'todo' | 'doing' | 'done' | 'blocked'
  }>
  /** 最近的派活，新的在前 */
  jobs: RemoteTeamJob[]
}

const MAX_JOBS = 30

function firstLine(text: string | undefined, max: number): string {
  const line =
    (text ?? '')
      .split('\n')
      .find((item) => item.trim())
      ?.trim() ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** 报告有标题就用标题，没有用派活那句话 */
function jobTitle(report: string | undefined, brief: string): string {
  const heading = (report ?? '').split('\n').find((line) => /^#{1,3}\s+\S/.test(line))
  return heading ? firstLine(heading.replace(/^#+\s*/, ''), 60) : firstLine(brief, 60)
}

export function toRemoteTeam(view: TeamStateView): RemoteTeam {
  const live = view.live
  const key = (name: string): string => name.toLowerCase()
  const running = new Set(live?.running ?? [])
  const waiting = new Set(live?.waiting ?? [])
  const assignments = new Map((live?.assignments ?? []).map((item) => [key(item.member), item]))
  const recent = new Map<string, string>()
  for (const item of live?.recent ?? []) recent.set(key(item.member), item.text)

  const jobs = view.jobs ?? []
  const lastJob = new Map<string, (typeof jobs)[number]>()
  for (const job of jobs) {
    const previous = lastJob.get(key(job.member))
    if (!previous || job.startedAt >= previous.startedAt) lastJob.set(key(job.member), job)
  }

  const members: RemoteTeamMember[] = view.members.map((member) => {
    const id = key(member.name)
    const job = lastJob.get(id)
    const assignment = assignments.get(id)?.text ?? (job && !job.endedAt ? job.brief : undefined)
    let status: RemoteMemberStatus = 'idle'
    if (running.has(id)) status = 'working'
    else if (waiting.has(id)) status = 'waiting'
    else if (assignments.has(id)) status = 'assigned'
    else if (job?.outcome === 'stopped' && !job.reopenedAt) status = 'stopped'
    else if (job?.outcome === 'done') status = 'delivered'
    return {
      name: member.name,
      role: firstLine(member.persona, 60),
      ...(member.model?.modelId ? { model: member.model.modelId } : {}),
      status,
      ...(recent.get(id) && (status === 'working' || status === 'waiting')
        ? { activity: recent.get(id) }
        : {}),
      ...(assignment && status !== 'delivered' && status !== 'idle'
        ? { assignment: firstLine(assignment, 80) }
        : {}),
      ...(status === 'stopped' && job?.reason ? { reason: firstLine(job.reason, 80) } : {})
    }
  })

  const awaiting = (live?.awaited ?? []).map(
    (name) => view.members.find((member) => key(member.name) === name)?.name ?? name
  )
  const producerRunning = running.has(PRODUCER)

  return {
    objective: view.objective,
    producer: awaiting.length ? 'waiting' : producerRunning ? 'working' : 'idle',
    awaiting,
    verdict: view.verdict,
    verdictStale: view.verdictStale,
    deliveries: view.deliveries,
    ended: view.ended === true,
    members,
    board: view.board.map((task) => ({
      id: task.id,
      title: task.title,
      ...(task.owner ? { owner: task.owner } : {}),
      status: task.status
    })),
    jobs: [...jobs]
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, MAX_JOBS)
      .map((job) => ({
        id: job.id,
        member: job.member,
        title: jobTitle(job.report, job.brief),
        ...(job.outcome ? { outcome: job.outcome } : {}),
        ...(job.reason ? { reason: firstLine(job.reason, 80) } : {}),
        startedAt: job.startedAt,
        ...(job.endedAt ? { endedAt: job.endedAt } : {}),
        hasReport: Boolean(job.report?.trim())
      }))
  }
}
