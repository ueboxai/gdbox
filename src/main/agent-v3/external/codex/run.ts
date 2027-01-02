/**
 * 用 Codex 跑一轮对话：打开（或续上）那条 Codex 对话，把这句话发过去，直到它说完。
 *
 * 占位、释放、权限档位都由 `ipc/agentV3.ts` 管，和盒子助手的一轮共用；这里只管 Codex 这一段。
 */

import { randomUUID } from 'node:crypto'
import { mt } from '../../../i18n'

import type { CodexHarnessModel } from '../../../../shared/codexHarness'
import { isCodexMode, STANDARD_EFFORTS } from '../../../../shared/thinkingLevels'
import {
  BOX_MCP_SERVER,
  CLIENT_LINK_HEADER,
  closeClientLink,
  openClientLink,
  updateClientLink,
  type ClientLinkState
} from '../../capabilities/mcp/clientLinks'
import type { AgentV3Event } from '../../host/eventBridge'
import { runAbortable } from '../../tools/abortable'

import {
  answerCodexRequest,
  permissionsFor,
  type CodexApprovalDeps,
  type CodexPermissionMode
} from './approvals'
import type { CodexExitedError, CodexStartObserver } from './client'
import {
  isActiveWriterError,
  isMissingThreadError,
  type CodexTurn,
  type CodexUserInput
} from './protocol'
import type { CodexService, CodexThreadHandler, LoadedCodexThread } from './service'
import { CodexTranslator } from './translate'

/** 停止之后等 Codex 收尾的上限。到点仍未确认中断时保留占位，界面提示用户。 */
const INTERRUPT_GRACE_MS = 5000

/** Codex 等盒子工具的上限，默认只有 5 分钟。出安装包、渲染、子任务都会超过，超时后它会重做一遍 */
const BOX_TOOL_TIMEOUT_SEC = 4 * 60 * 60

/** 跑一轮要用到的那部分 `CodexService`，测试里换成假的 */
export interface CodexSessionPort {
  request: <T>(method: string, params: unknown, observer?: CodexStartObserver) => Promise<T>
  attach: (threadId: string, handler: CodexThreadHandler) => () => void
  /** 没打开过返回 undefined */
  loadedThread: (threadId: string) => LoadedCodexThread | undefined
  markLoaded: (threadId: string, thread: LoadedCodexThread) => void
  listModels: () => Promise<CodexHarnessModel[]>
  /** 提前开好的对话，拿走就归调用方。没有对得上的返回 null */
  takePrepared: (key: string) => Promise<{ threadId: string; link: string } | null>
}

/** 开一条 Codex 对话要用到的那几项。提前开着的那条能不能用，看的也是这几项对不对得上 */
export interface CodexThreadInput {
  model: string
  cwd: string
  /** 盒子自己的 MCP 服务地址。服务没开就不给 */
  boxMcp?: { url: string; headers: Record<string, string> }
}

export interface CodexTurnInput extends CodexThreadInput {
  sessionId: string
  text: string
  /** 本机图片路径 */
  images: string[]
  /** 上一轮存下的 Codex 对话 id。没有就新开 */
  threadId?: string
  /** 这条对话此刻归属的工程、准不准截编辑器。对话已经开着也要跟着变，见 `clientLinks.ts` */
  link: ClientLinkState
  mode: () => CodexPermissionMode
  /** 盒子的思考档位 */
  thinkingLevel: string
  signal: AbortSignal
}

export interface CodexTurnHost {
  emit: (event: AgentV3Event) => void
  requestApproval: CodexApprovalDeps['requestApproval']
  requestQuestion: CodexApprovalDeps['requestQuestion']
  approveBoxTool: CodexApprovalDeps['approveBoxTool']
  remembered: CodexApprovalDeps['remembered']
  /** Codex 对话 id 定下来（或者换了）就存，盒子重启后靠它续上 */
  saveThread: (threadId: string) => Promise<void>
  /** 这一轮按哪一档交给 Codex 的。交出去就改不了，中途调低要由调用方停掉这一轮 */
  onModeApplied: (mode: CodexPermissionMode) => void
  /** 可以插话了 */
  onSteerable: (steer: CodexSteer) => void
  /** 这一轮说完了，不再收插话 */
  onEnding: () => void
  /** 原来那条 Codex 对话已经被删，这一轮是从头开始的 */
  onHistoryLost: () => void
}

/** 插一句话。返回编号，Codex 读到时按它回执；这一轮不收了就返回 null */
export type CodexSteer = (message: string, text: string, images: string[]) => Promise<string | null>

export interface CodexTurnResult {
  stopped: boolean
  error?: string
  pendingStop?: { done: Promise<void>; retry: () => void }
}

export function toCodexInput(text: string, images: string[]): CodexUserInput[] {
  return [
    ...(text ? [{ type: 'text' as const, text, text_elements: [] as never[] }] : []),
    ...images.map((path) => ({ type: 'localImage' as const, path }))
  ]
}

/** 盒子的思考档位 → 这个模型认的档位。没有对应的就用离它最近的一头 */
export function effortFor(level: string, model: CodexHarnessModel | undefined): string | undefined {
  if (!model || model.efforts.length === 0) return undefined
  if (model.efforts.includes(level)) return level
  const ordinary = STANDARD_EFFORTS.filter((effort) => model.efforts.includes(effort))
  if (level === 'off' || level === 'minimal') return ordinary[0]
  // 换模型时只回落到普通档位，不能替用户打开自动分工或持续模式。
  if (level === 'max' || level === 'xhigh' || isCodexMode(level)) return ordinary.at(-1)
  return isCodexMode(model.defaultEffort) ? ordinary[0] : model.defaultEffort
}

function threadSettings(
  { model, cwd, boxMcp }: CodexThreadInput,
  mode: CodexPermissionMode,
  link: string
): Record<string, unknown> {
  const { approvalPolicy, sandbox } = permissionsFor(mode)
  return {
    model,
    cwd,
    approvalPolicy,
    sandbox,
    ...(boxMcp
      ? {
          config: {
            mcp_servers: {
              [BOX_MCP_SERVER]: {
                url: boxMcp.url,
                http_headers: { ...boxMcp.headers, [CLIENT_LINK_HEADER]: link },
                // 每次都来问，由盒子的审批门决定（见 `approvals.ts`）。`writes` 更省，但老版 Codex 不认识
                default_tools_approval_mode: 'prompt',
                tool_timeout_sec: BOX_TOOL_TIMEOUT_SEC
              }
            }
          }
        }
      : {})
  }
}

export function boxMcpKey({ boxMcp }: Pick<CodexThreadInput, 'boxMcp'>): string {
  return JSON.stringify(boxMcp ?? null)
}

/** 模型和权限每一轮都会重新带上，只有这两项开了就改不了 */
function preparedKey(input: CodexThreadInput): string {
  return JSON.stringify([input.cwd, boxMcpKey(input)])
}

/**
 * 用户还在打字时先把对话开着。
 *
 * Codex 每开一条都要扫一遍技能、把用户给它配的 MCP 全起起来，第一句话要等这些都好了才动
 * （真机量过：一个「你好」等了 12 秒，其中 7 秒是这个）。没说过话的对话不落盘，用不上也不留痕迹。
 */
export async function prepareCodexThread(
  service: Pick<CodexService, 'prepare'>,
  input: CodexThreadInput
): Promise<void> {
  const link = openClientLink()
  await service.prepare(preparedKey(input), link, threadSettings(input, 'ask', link))
}

async function openThread(
  port: CodexSessionPort,
  input: CodexTurnInput,
  host: Pick<CodexTurnHost, 'saveThread' | 'onHistoryLost'>
): Promise<string> {
  const boxMcp = boxMcpKey(input)
  const loaded = input.threadId ? port.loadedThread(input.threadId) : undefined
  if (input.threadId && loaded) {
    if (loaded.boxMcp === boxMcp) {
      updateClientLink(loaded.link, input.link)
      return input.threadId
    }
    // 重置了令牌、换了端口、服务刚打开：MCP 配置只在打开对话时读。先放手，Codex 才会按新配置重新打开
    await port
      .request('thread/unsubscribe', { threadId: input.threadId })
      .catch((error: unknown) => console.warn('[Codex] 重新打开对话前没能放手:', error))
    input.signal.throwIfAborted()
  }

  const ownLink = openClientLink()
  let retained = false
  try {
    const settings = threadSettings(input, input.mode(), ownLink)
    const opened = async (threadId: string, link = ownLink): Promise<string> => {
      if (input.signal.aborted) {
        closeClientLink(link)
        input.signal.throwIfAborted()
      }
      updateClientLink(link, input.link)
      port.markLoaded(threadId, { link, boxMcp })
      retained = link === ownLink
      if (threadId !== input.threadId) await host.saveThread(threadId)
      return threadId
    }

    if (input.threadId) {
      const existing = { ...settings, threadId: input.threadId, excludeTurns: true }
      try {
        await port.request('thread/resume', existing)
        return await opened(input.threadId)
      } catch (error) {
        input.signal.throwIfAborted()
        if (isActiveWriterError(error)) {
          // 正被 Codex 桌面版打开着，只有它能往那条里写。复制一条出来接着聊，之前的内容都带着
          const { thread } = await port.request<{ thread: { id: string } }>('thread/fork', existing)
          return opened(thread.id)
        }
        if (!isMissingThreadError(error)) throw error
        host.onHistoryLost()
      }
    }

    const prepared = await port.takePrepared(preparedKey(input))
    if (prepared) return opened(prepared.threadId, prepared.link)
    input.signal.throwIfAborted()
    const { thread } = await port.request<{ thread: { id: string } }>('thread/start', settings)
    return opened(thread.id)
  } finally {
    if (!retained) closeClientLink(ownLink)
  }
}

export async function runCodexTurn(
  port: CodexSessionPort,
  input: CodexTurnInput,
  host: CodexTurnHost
): Promise<CodexTurnResult> {
  const { signal, sessionId } = input
  const models = await runAbortable('Codex', signal, () => port.listModels())
  const model = models.find((item) => item.id === input.model)
  const threadId = await runAbortable('Codex', signal, () => openThread(port, input, host))
  signal.throwIfAborted()

  const translator = new CodexTranslator(sessionId)
  /** 插话编号 → 用户原话。Codex 回执里是拼了附件说明的全文，界面要按原话对上 */
  const steers = new Map<string, string>()
  let turnId: string | undefined
  let settled = false
  let settle: (result: CodexTurnResult) => void = () => undefined
  const ended = new Promise<CodexTurnResult>((resolve) => {
    settle = (result) => {
      if (settled) return
      settled = true
      resolve(result)
    }
  })
  const emitAll = (events: AgentV3Event[]): void => {
    for (const event of events) {
      if (event.channel === 'agent-v3:user-message') {
        const said = steers.get(event.payload.steerId ?? '')
        if (said !== undefined) event.payload.text = said
      }
      host.emit(event)
    }
  }

  const approvals: CodexApprovalDeps = {
    sessionId,
    mode: input.mode,
    itemById: (id) => translator.itemById(id),
    requestApproval: host.requestApproval,
    requestQuestion: host.requestQuestion,
    approveBoxTool: host.approveBoxTool,
    remembered: host.remembered,
    signal
  }

  let graceTimer: ReturnType<typeof setTimeout> | undefined
  // 通知和审批都可能先于启动回执到达。审批等到归属确定再交给用户。
  const ready = Promise.withResolvers<void>()
  const early: Parameters<CodexThreadHandler['onNotification']>[0][] = []
  const started = new Set<string>()
  const observed = new Set<string>()
  let ambiguousStart = false
  let completed: string | undefined
  let completionTimer: ReturnType<typeof setTimeout> | undefined
  const interrupted = new Map<string, Promise<void>>()
  // 只跟踪已经明确发出的中断。RPC 成功、收到终态、原进程退出都能结束等待。
  const outstanding = new Set<string>()
  const drained = Promise.withResolvers<void>()
  let waitingForStop = false
  // 没拿到编号时还没有中断可发。空的 outstanding 不能证明任务已经停了。
  let launchUnresolved = true
  const checkDrained = (): void => {
    if (waitingForStop && !launchUnresolved && !outstanding.size) drained.resolve()
  }
  const confirmStop = (id: string): void => {
    outstanding.delete(id)
    checkDrained()
  }
  const interruptTurn = (id: string): void => {
    if (interrupted.has(id)) return
    outstanding.add(id)
    const request = port.request('turn/interrupt', { threadId, turnId: id }).then(
      () => confirmStop(id),
      (error: unknown) => console.warn('[Codex] 中断任务失败', error)
    )
    interrupted.set(id, request)
  }
  const sendInterrupt = (): void => {
    if (turnId) interruptTurn(turnId)
    else for (const id of started) interruptTurn(id)
  }
  const lateStart = (turn?: CodexTurn): void => {
    launchUnresolved = false
    if (turn?.id) {
      turnId = turn.id
      if (!turn.status || turn.status === 'inProgress') interruptTurn(turn.id)
      else confirmStop(turn.id)
    }
    checkDrained()
  }

  const onNotification: CodexThreadHandler['onNotification'] = (message) => {
    const turn = message.params.turn as CodexTurn | undefined
    const from = turn?.id ?? (message.params.turnId as string | undefined)
    if (from && message.method === 'turn/completed') confirmStop(from)
    if (waitingForStop && !turnId && from && !message.retiredTurn && !message.ambiguousStart) {
      if (message.method === 'turn/started') lateStart(turn)
      else if (message.method.startsWith('item/')) observed.add(from)
      else if (message.method === 'turn/completed' && observed.has(from) && observed.size === 1)
        lateStart(turn)
    }
    if (settled) return
    if (!turnId) {
      if (!from || (message.retiredTurn && !started.has(from))) return
      if (message.ambiguousStart) ambiguousStart = true
      if (
        signal.aborted &&
        message.method === 'turn/completed' &&
        observed.has(from) &&
        observed.size === 1 &&
        !ambiguousStart
      ) {
        launchUnresolved = false
      }
      if (message.method !== 'thread/tokenUsage/updated') observed.add(from)
      if (message.method === 'turn/started') {
        started.add(from)
        if (!message.ambiguousStart) launchUnresolved = false
      }
      if (message.method === 'turn/completed') {
        // 只有成对出现且归属唯一的终态才能兜底。旧轮次单独补发的完成不能结束当前任务。
        if (started.delete(from) && (turn?.status === 'completed' || turn?.status === 'failed')) {
          completed = from
          clearTimeout(completionTimer)
          completionTimer = setTimeout(recoverCompletion, 1000)
        }
      }
      if (signal.aborted) sendInterrupt()
      early.push(message)
      return
    }
    // 续上旧对话时 Codex 会补发上一轮的用量，那不是这一轮的
    if (from !== turnId) {
      // 重试的回执已确认为另一轮，前一次超时的任务才启动。
      if (from && message.ambiguousStart && message.method === 'turn/started') interruptTurn(from)
      return
    }
    if (message.method === 'turn/completed') host.onEnding()
    emitAll(translator.translate(message))
    if (message.method === 'turn/completed') {
      settle({
        stopped: turn?.status === 'interrupted',
        ...(turn?.status === 'failed' ? { error: turn.error?.message ?? 'Codex turn failed' } : {})
      })
    }
  }

  function confirm(id: string): void {
    launchUnresolved = false
    turnId = id
    clearTimeout(completionTimer)
    if (ambiguousStart) {
      for (const other of started) if (other !== id) interruptTurn(other)
    }
    for (const message of early) onNotification(message)
    early.length = 0
    ready.resolve()
  }

  function recoverCompletion(): void {
    if (
      !turnId &&
      !settled &&
      !signal.aborted &&
      !ambiguousStart &&
      completed &&
      observed.size === 1
    )
      confirm(completed)
  }

  const detach = port.attach(threadId, {
    onNotification,
    onRequest: async (message) => {
      const { turnId: from, threadId: source } = message.params
      if (source === threadId && from && !turnId && !signal.aborted && !settled) {
        observed.add(String(from))
        await ready.promise
      }
      if (signal.aborted || settled || (source === threadId && from && from !== turnId))
        throw new Error('Inactive Codex turn')
      return answerCodexRequest(message, approvals)
    },
    onExit: (error: CodexExitedError) => {
      drained.resolve()
      if (settled) return
      host.onEnding()
      emitAll([
        ...translator.settleOpenTools(),
        signal.aborted
          ? { channel: 'agent-v3:stopped', payload: { sessionId } }
          : {
              channel: 'agent-v3:error',
              payload: { sessionId, message: error.message, detail: error.message }
            }
      ])
      settle({ stopped: signal.aborted, ...(signal.aborted ? {} : { error: error.message }) })
    }
  })

  function reportUnconfirmedStop(): void {
    waitingForStop = true
    const error = mt('codex.stopUnconfirmed')
    host.onEnding()
    emitAll([
      ...translator.settleOpenTools(),
      {
        channel: 'agent-v3:error',
        payload: { sessionId, message: error, detail: error, code: 'CODEX_STOP_UNCONFIRMED' }
      }
    ])
    const retry = (): void => {
      for (const id of outstanding) {
        interrupted.delete(id)
        interruptTurn(id)
      }
    }
    settle({ stopped: false, error, pendingStop: { done: drained.promise, retry } })
  }

  const interrupt = (): void => {
    if (settled || graceTimer) return
    ready.resolve()
    sendInterrupt()
    graceTimer = setTimeout(() => {
      if (settled) return
      if (launchUnresolved || outstanding.size) return reportUnconfirmedStop()
      emitAll([
        ...translator.settleOpenTools(),
        { channel: 'agent-v3:stopped', payload: { sessionId } }
      ])
      settle({ stopped: true })
    }, INTERRUPT_GRACE_MS)
  }
  signal.addEventListener('abort', interrupt)

  try {
    const mode = input.mode()
    const permissions = permissionsFor(mode)
    host.onModeApplied(mode)
    const effort = effortFor(input.thinkingLevel, model)
    const starting = port
      .request<{ turn: CodexTurn }>(
        'turn/start',
        {
          threadId,
          input: toCodexInput(input.text, input.images),
          cwd: input.cwd,
          model: input.model,
          approvalPolicy: permissions.approvalPolicy,
          sandboxPolicy: permissions.sandboxPolicy,
          summary: 'auto',
          ...(effort ? { effort } : {})
        },
        { onLateStart: lateStart, done: drained.promise }
      )
      .then(({ turn }) => {
        // 如果已经靠终态收尾，迟到的回执不能重复回放或启动插话。
        if (settled) {
          if (turnId !== turn.id) lateStart(turn)
          return
        }
        confirm(turn.id)
        if (signal.aborted) sendInterrupt()
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error && error.name === 'TimeoutError')) {
          launchUnresolved = false
          checkDrained()
        }
        throw error
      })
    try {
      await Promise.race([starting, ended])
    } catch (error) {
      recoverCompletion()
      if (settled || signal.aborted) return await ended
      // 回执超时不代表任务没启动。不要让已启动的任务在失去监听后继续执行。
      sendInterrupt()
      if (launchUnresolved) {
        reportUnconfirmedStop()
        return await ended
      }
      if (outstanding.size) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            Promise.all(interrupted.values()),
            ended,
            new Promise<void>((resolve) => (timer = setTimeout(resolve, INTERRUPT_GRACE_MS)))
          ])
        } finally {
          clearTimeout(timer)
        }
        if (!settled && outstanding.size) reportUnconfirmedStop()
        if (settled) return await ended
      }
      throw error
    }
    if (settled || signal.aborted) return await ended

    host.onSteerable(async (message, text, images) => {
      if (settled || signal.aborted) return null
      const steerId = randomUUID()
      steers.set(steerId, message)
      try {
        await port.request('turn/steer', {
          threadId,
          expectedTurnId: turnId,
          clientUserMessageId: steerId,
          input: toCodexInput(text, images)
        })
        return steerId
      } catch (error) {
        // 刚好收尾，或者 Codex 正在压缩上下文。话交还给调用方，留到下一轮发
        console.warn(`[Codex] 会话 ${sessionId} 插话没送进去:`, error)
        steers.delete(steerId)
        return null
      }
    })
    return await ended
  } finally {
    ready.resolve()
    clearTimeout(completionTimer)
    clearTimeout(graceTimer)
    signal.removeEventListener('abort', interrupt)
    // 停止未确认时只等原任务的终态，不再转发内容、审批，或把它们交给新的任务。
    if (waitingForStop) void drained.promise.then(detach)
    else {
      drained.resolve()
      detach()
    }
  }
}
