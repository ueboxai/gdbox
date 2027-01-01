/**
 * 审批的 IPC 往返。
 *
 * 主进程发 `agent-v3:approval-required`，渲染层弹窗，用户点完经
 * `agent-v3:approval-reply` 回传。这期间 agent 阻塞在 `beforeToolCall` 里，
 * 但**不中断** —— 用户可以同时 steer 插话改方向。
 */

import { randomUUID } from 'node:crypto'

import { ipcMain, type WebContents } from 'electron'

import type { ApprovalRequest, ApprovalVerdict } from '../core/approval'

import { describeApproval, notifyAgentRun } from './runObserver'

const REPLY_CHANNEL = 'agent-v3:approval-reply'

/**
 * 审批超时。
 *
 * 超时按**拒绝**处理，不是放行 —— 用户没在看屏幕时，默认不该让 agent
 * 自己批准一个需要人确认的操作。
 *
 * 云端工作台的 runner 会把它调长：那边的批准推到手机，等多久由服务器定，
 * 服务器判过期后 runner 再回拒绝（见 `remote/workstationRunner.ts`）。
 */
let approvalTimeoutMs = 5 * 60_000

export function setApprovalTimeoutMs(ms: number): void {
  approvalTimeoutMs = ms
}

interface ReplyPayload {
  /** 见 `ApprovalPayload.toolCallId` */
  toolCallId: string
  verdict: ApprovalVerdict
}

/** 发给渲染层的那条审批请求，原样留一份好补发 */
interface ApprovalPayload {
  sessionId: string
  /**
   * **这一次审批的编号**，不是厂商给的工具调用 id：有的厂商每轮都从同一个号开始编，
   * 两条对话会同时等在同一个号上，点一下就把两个都批了。收到的人一律原样带回来。
   * 字段名沿用旧的，已经装出去的手机端认它。
   */
  toolCallId: string
  toolName: string
  namespace: string
  risk: string
  args: unknown
  /** false 时界面不给「本对话内都允许」，见 `core/approval.ts` */
  allowAlways: boolean
  /** false 时界面不给「以后都允许」，见 `core/approval.ts` */
  allowForever: boolean
  /** 按对象审批时的对象，见 `core/approval.ts` 的 `ApprovalScope` */
  scope?: { key: string; label: string; recipient?: string }
}

/**
 * 还等着用户点的审批：审批编号 -> 请求本身。
 *
 * 存这一份是为了**刷新页面之后能补发**。agent 跑在主进程，刷新只重启了界面 ——
 * 但弹窗和它的状态是渲染层的，一起没了，而主进程这边还阻塞在 `beforeToolCall`
 * 里等回复。不补发的话它会一直等到 5 分钟超时，然后按拒绝处理：用户看到的是
 * 「刷新之后 agent 卡住不动，最后说这一步被拒绝了」，而他从头到尾没点过拒绝。
 */
const pendingApprovals = new Map<string, { senderId: number; payload: ApprovalPayload }>()

/**
 * 审批除了发起它的窗口，还要给谁看一份。
 *
 * 一条对话可以显示在独立对话窗口里，而这一轮是主窗口发起的（拖出去之前就在跑），
 * 反过来也一样。确认框只弹在发起的那个窗口，用户正看着的那个窗口里什么都没有，
 * 只能干等五分钟然后被告知「被拒绝了」。由 `chatWindowManager.ts` 装上，
 * 没装（测试、没有独立窗口）就只发给发起窗口，和原来一样。
 */
type ApprovalMirrorResolver = (sessionId: string, ownerId: number) => WebContents[]

let mirrorResolver: ApprovalMirrorResolver | null = null

export function setApprovalMirrorResolver(resolver: ApprovalMirrorResolver | null): void {
  mirrorResolver = resolver
}

function mirrorsOf(sessionId: string, ownerId: number): WebContents[] {
  if (!mirrorResolver) return []
  try {
    return mirrorResolver(sessionId, ownerId).filter(
      (target) => target.id !== ownerId && !target.isDestroyed()
    )
  } catch (error) {
    console.error('[AgentV3] 审批镜像目标解析失败，只发给发起窗口:', error)
    return []
  }
}

/**
 * 把这几条会话的待审批补发给一个**不是发起者**的窗口。
 *
 * 独立窗口刚打开时用：拖出去那一刻主窗口那边可能正弹着确认框，新窗口要看到同一个。
 */
export function resendPendingApprovalsTo(
  target: WebContents,
  sessionIds: readonly string[]
): number {
  if (target.isDestroyed() || sessionIds.length === 0) return 0
  const wanted = new Set(sessionIds)
  let sent = 0
  for (const entry of pendingApprovals.values()) {
    if (!wanted.has(entry.payload.sessionId)) continue
    target.send('agent-v3:approval-required', entry.payload)
    sent += 1
  }
  return sent
}

/**
 * 把这个窗口名下、属于这几条会话的待审批重新发一遍。
 *
 * 按 senderId 过滤：审批只对**发起它的那个窗口**有意义，别的窗口收到会弹出
 * 一个它根本没在跑的操作的确认框。返回补发了几条，调用方用来写日志。
 */
export function resendPendingApprovals(sender: WebContents, sessionIds: readonly string[]): number {
  if (sender.isDestroyed() || sessionIds.length === 0) return 0

  const wanted = new Set(sessionIds)
  let sent = 0
  for (const entry of pendingApprovals.values()) {
    if (entry.senderId !== sender.id || !wanted.has(entry.payload.sessionId)) continue
    sender.send('agent-v3:approval-required', entry.payload)
    sent += 1
  }
  return sent
}

/**
 * 构造发给 `createUnrealAgent` 的 `requestApproval`。
 *
 * 按每次现生成的审批编号匹配而不是 ipcMain.once —— `toolExecution: 'parallel'` 下
 * 可能同时有多个审批在等，once 会串线。V2 的 token 刷新握手就踩过这个坑。
 */
export function createApprovalRequester(
  sender: WebContents,
  /** `null` = 一直等到有人答。Codex 那边没有占着资产锁，人在外面用手机批也来得及 */
  timeoutMs: number | null = approvalTimeoutMs
): (req: ApprovalRequest, signal?: AbortSignal) => Promise<ApprovalVerdict> {
  return (req, signal) =>
    new Promise<ApprovalVerdict>((resolve) => {
      if (sender.isDestroyed()) {
        resolve('reject')
        return
      }

      const approvalId = randomUUID()
      let settled = false
      const finish = (verdict: ApprovalVerdict): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        ipcMain.removeListener(REPLY_CHANNEL, handler)
        signal?.removeEventListener('abort', onAbort)
        if (timeoutMs === null) sender.off('destroyed', onAbort)
        pendingApprovals.delete(approvalId)
        // 语音前台可能正把这个确认念给用户听。不说一声的话，用户在界面上点完了，
        // 语音那边还在等一个已经不存在的确认
        notifyAgentRun({
          type: 'approval-settled',
          sessionId: req.sessionId,
          toolCallId: approvalId
        })
        // 反过来也一样：用户口头批了（语音那条路直接回传），屏幕上那个确认框
        // 还开着，他再点一下等于对一个已经不存在的审批表态。告诉界面收掉它
        const outcome = { sessionId: req.sessionId, toolCallId: approvalId, verdict }
        if (!sender.isDestroyed()) sender.send('agent-v3:approval-settled', outcome)
        // 另一个窗口里那份也得收掉，否则用户在这边点完，那边还开着
        for (const mirror of mirrorsOf(req.sessionId, sender.id)) {
          mirror.send('agent-v3:approval-settled', outcome)
        }
        resolve(verdict)
      }

      const handler = (_event: Electron.IpcMainEvent, payload: ReplyPayload): void => {
        // 只处理本次调用的回复，其他并发审批的回复留给它们自己的监听器
        if (payload?.toolCallId !== approvalId) return
        finish(payload.verdict)
      }

      const onAbort = (): void => finish('reject')

      const timer =
        timeoutMs === null
          ? undefined
          : setTimeout(() => {
              console.warn(`[AgentV3] 审批超时（${timeoutMs}ms），按拒绝处理: ${req.toolName}`)
              finish('reject')
            }, timeoutMs)

      ipcMain.on(REPLY_CHANNEL, handler)
      signal?.addEventListener('abort', onAbort, { once: true })
      // 不限时的那种，窗口没了就再也没人能答，会一直挂着
      if (timeoutMs === null) sender.once('destroyed', onAbort)

      const payload: ApprovalPayload = {
        sessionId: req.sessionId,
        toolCallId: approvalId,
        toolName: req.toolName,
        namespace: req.namespace,
        risk: req.risk,
        args: req.args,
        allowAlways: req.allowAlways,
        allowForever: req.allowForever,
        ...(req.scope ? { scope: req.scope } : {})
      }
      pendingApprovals.set(approvalId, { senderId: sender.id, payload })
      sender.send('agent-v3:approval-required', payload)
      for (const mirror of mirrorsOf(req.sessionId, sender.id)) {
        mirror.send('agent-v3:approval-required', payload)
      }
      /*
       * 这条也不走 eventBridge（它是 `beforeToolCall` 里直接发的），旁路要单独喂。
       *
       * 漏掉它的后果比漏掉反问更重：反问超时按取消算，审批**超时按拒绝算**，
       * 而且要等五分钟。用户戴着耳机没看屏幕时，那五分钟里他完全不知道
       * 有个确认框在等他，最后只听说「这一步被拒绝了」。
       */
      notifyAgentRun({
        type: 'approval',
        sessionId: req.sessionId,
        toolCallId: approvalId,
        toolName: req.toolName,
        risk: req.risk,
        allowAlways: req.allowAlways,
        args: req.args,
        ...describeApproval(req.args)
      })
    })
}
