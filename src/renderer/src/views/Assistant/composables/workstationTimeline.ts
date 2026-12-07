/**
 * 把工作台服务器的事件拼成对话：每个任务一条，带它的步骤、批准和结果。
 *
 * 事件是唯一数据源（打开时翻最近一页，之后实时追加），这里不存别的状态。
 * 最早那页之前的任务可能只看得到后半截，这时没有原话，`text` 为空。
 */

import type { WorkstationEvent } from '@core/shared/workstation'

export type TimelineTaskStatus = 'queued' | 'running' | 'stopping' | 'done' | 'failed' | 'stopped'

export type ApprovalStatus = 'pending' | 'approved' | 'always' | 'rejected' | 'expired' | 'stopped'

export interface TimelineApproval {
  id: string
  tool: string
  summary: string
  args: string
  allowAlways: boolean
  expires: number
  status: ApprovalStatus
}

export interface TimelineTask {
  id: string
  text: string
  /** 运行中发的插话 */
  steer: boolean
  /** 插话被哪个任务接下了：接下的插话只显示原话，结果在那个任务里 */
  mergedInto?: string
  status: TimelineTaskStatus
  steps: string[]
  approvals: TimelineApproval[]
  reply: string
  kept: string[]
  external: string[]
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []

function stepText(data: Record<string, unknown>): string {
  switch (data.kind) {
    case 'tool':
      return str(data.tool)
    case 'progress':
      return [str(data.tool), str(data.text)].filter(Boolean).join(' · ')
    case 'report':
      return str(data.message)
    case 'question':
      return 'ask_user'
    default:
      return ''
  }
}

export function buildTimeline(events: readonly WorkstationEvent[]): TimelineTask[] {
  const tasks = new Map<string, TimelineTask>()
  const task = (id: string): TimelineTask => {
    let found = tasks.get(id)
    if (!found) {
      found = {
        id,
        text: '',
        steer: false,
        status: 'running',
        steps: [],
        approvals: [],
        reply: '',
        kept: [],
        external: []
      }
      tasks.set(id, found)
    }
    return found
  }
  const approvals = new Map<string, TimelineApproval>()

  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (!event.task) continue
    const data = event.data ?? {}
    const current = task(event.task)
    switch (event.kind) {
      case 'task.queued':
        current.text = str(data.text)
        current.steer = data.steer === true
        current.status = 'queued'
        break
      case 'task.requeued':
        current.status = 'queued'
        break
      case 'task.started':
        current.status = 'running'
        break
      case 'task.stop_requested':
        current.status = 'stopping'
        break
      case 'task.progress': {
        const text = stepText(data)
        if (text) current.steps.push(text)
        break
      }
      case 'task.steered': {
        const steer = task(str(data.message))
        steer.mergedInto = current.id
        steer.status = 'done'
        break
      }
      case 'approval.requested': {
        const detail = (data.detail ?? {}) as Record<string, unknown>
        const approval: TimelineApproval = {
          id: str(data.approval),
          tool: str(data.tool),
          summary: str(data.summary),
          args: str(detail.args),
          allowAlways: data.allowAlways === true,
          expires: typeof data.expires === 'number' ? data.expires : 0,
          status: 'pending'
        }
        approvals.set(approval.id, approval)
        current.approvals.push(approval)
        break
      }
      case 'approval.decided': {
        const approval = approvals.get(str(data.approval))
        if (approval) approval.status = (str(data.status) || 'rejected') as ApprovalStatus
        break
      }
      case 'task.done':
      case 'task.failed':
      case 'task.stopped':
        current.status = event.kind.slice(5) as TimelineTaskStatus
        current.reply = str(data.reply)
        current.kept = list(data.kept)
        current.external = list(data.external)
        break
      default:
        break
    }
  }
  return [...tasks.values()]
}

/** 正在跑（或正在停）的那个任务：输入框发出的话插进它，停止按钮停它 */
export function runningTask(tasks: readonly TimelineTask[]): TimelineTask | undefined {
  return [...tasks].reverse().find((t) => t.status === 'running' || t.status === 'stopping')
}

/** 合并实时事件：按序号去重，保持有序 */
export function mergeEvents(
  current: readonly WorkstationEvent[],
  incoming: readonly WorkstationEvent[]
): WorkstationEvent[] {
  const seen = new Set(current.map((e) => e.seq))
  const added = incoming.filter((e) => !seen.has(e.seq))
  return added.length ? [...current, ...added].sort((a, b) => a.seq - b.seq) : [...current]
}
