/**
 * 用 Codex 跑一轮对话：打开（或续上）那条 Codex 对话，把这句话发过去，直到它说完。
 *
 * 占位、释放、权限档位都由 `ipc/agentV3.ts` 管，和盒子助手的一轮共用；这里只管 Codex 这一段。
 */

import { randomUUID } from 'node:crypto'

import type { CodexHarnessModel } from '../../../../shared/codexHarness'
import { isCodexMode, STANDARD_EFFORTS } from '../../../../shared/thinkingLevels'
import type { AgentV3Event } from '../../host/eventBridge'

import {
  answerCodexRequest,
  permissionsFor,
  type CodexApprovalDeps,
  type CodexPermissionMode
} from './approvals'
import type { CodexExitedError } from './client'
import {
  isActiveWriterError,
  isMissingThreadError,
  type CodexTurn,
  type CodexUserInput
} from './protocol'
import type { CodexService, CodexThreadHandler } from './service'
import { BOX_MCP_SERVER, CodexTranslator } from './translate'

/** 停止之后等 Codex 收尾的上限。过了就当它停了，不让界面一直转 */
const INTERRUPT_GRACE_MS = 5000

/** 跑一轮要用到的那部分 `CodexService`，测试里换成假的 */
export interface CodexSessionPort {
  request: <T>(method: string, params: unknown) => Promise<T>
  attach: (threadId: string, handler: CodexThreadHandler) => () => void
  isLoaded: (threadId: string) => boolean
  markLoaded: (threadId: string) => void
  listModels: () => Promise<CodexHarnessModel[]>
  /** 提前开好的对话，拿走就归调用方。没有对得上的返回 null */
  takePrepared: (key: string) => Promise<string | null>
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
  mode: () => CodexPermissionMode
  /** 盒子的思考档位 */
  thinkingLevel: string
  signal: AbortSignal
}

export interface CodexTurnHost {
  emit: (event: AgentV3Event) => void
  requestApproval: CodexApprovalDeps['requestApproval']
  requestQuestion: CodexApprovalDeps['requestQuestion']
  /** Codex 对话 id 定下来（或者换了）就存，盒子重启后靠它续上 */
  saveThread: (threadId: string) => Promise<void>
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
  mode: CodexPermissionMode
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
            mcp_servers: { [BOX_MCP_SERVER]: { url: boxMcp.url, http_headers: boxMcp.headers } }
          }
        }
      : {})
  }
}

/** 模型和权限每一轮都会重新带上，只有这两项开了就改不了 */
function preparedKey({ cwd, boxMcp }: CodexThreadInput): string {
  return JSON.stringify([cwd, boxMcp ?? null])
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
  await service.prepare(preparedKey(input), threadSettings(input, 'ask'))
}

async function openThread(
  port: CodexSessionPort,
  input: CodexTurnInput,
  host: Pick<CodexTurnHost, 'saveThread' | 'onHistoryLost'>
): Promise<string> {
  const settings = threadSettings(input, input.mode())
  const opened = async (threadId: string): Promise<string> => {
    port.markLoaded(threadId)
    if (threadId !== input.threadId) await host.saveThread(threadId)
    return threadId
  }

  if (input.threadId) {
    if (port.isLoaded(input.threadId)) return input.threadId
    const existing = { ...settings, threadId: input.threadId, excludeTurns: true }
    try {
      await port.request('thread/resume', existing)
      return await opened(input.threadId)
    } catch (error) {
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
  if (prepared) return opened(prepared)
  const { thread } = await port.request<{ thread: { id: string } }>('thread/start', settings)
  return opened(thread.id)
}

export async function runCodexTurn(
  port: CodexSessionPort,
  input: CodexTurnInput,
  host: CodexTurnHost
): Promise<CodexTurnResult> {
  const { signal, sessionId } = input
  const model = (await port.listModels()).find((item) => item.id === input.model)
  signal.throwIfAborted()
  const threadId = await openThread(port, input, host)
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
    signal
  }

  const detach = port.attach(threadId, {
    onNotification: (message) => {
      if (settled) return
      const turn = message.params.turn as CodexTurn | undefined
      if (message.method === 'turn/started') turnId ??= turn?.id
      const from = turn?.id ?? (message.params.turnId as string | undefined)
      // 续上旧对话时 Codex 会补发上一轮的用量，那不是这一轮的
      if (from !== turnId) return
      if (message.method === 'turn/completed') host.onEnding()
      emitAll(translator.translate(message))
      if (message.method === 'turn/completed') {
        settle({
          stopped: turn?.status === 'interrupted',
          ...(turn?.status === 'failed'
            ? { error: turn.error?.message ?? 'Codex turn failed' }
            : {})
        })
      }
    },
    onRequest: (message) => answerCodexRequest(message, approvals),
    onExit: (error: CodexExitedError) => {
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

  let graceTimer: ReturnType<typeof setTimeout> | undefined
  const interrupt = (): void => {
    if (settled || !turnId || graceTimer) return
    void port.request('turn/interrupt', { threadId, turnId }).catch(() => undefined)
    graceTimer = setTimeout(() => {
      if (settled) return
      emitAll([
        ...translator.settleOpenTools(),
        { channel: 'agent-v3:stopped', payload: { sessionId } }
      ])
      settle({ stopped: true })
    }, INTERRUPT_GRACE_MS)
  }
  signal.addEventListener('abort', interrupt)

  try {
    const permissions = permissionsFor(input.mode())
    const effort = effortFor(input.thinkingLevel, model)
    const { turn } = await port.request<{ turn: CodexTurn }>('turn/start', {
      threadId,
      input: toCodexInput(input.text, input.images),
      cwd: input.cwd,
      model: input.model,
      approvalPolicy: permissions.approvalPolicy,
      sandboxPolicy: permissions.sandboxPolicy,
      summary: 'auto',
      ...(effort ? { effort } : {})
    })
    turnId ??= turn.id
    if (signal.aborted) interrupt()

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
    clearTimeout(graceTimer)
    signal.removeEventListener('abort', interrupt)
    detach()
  }
}
