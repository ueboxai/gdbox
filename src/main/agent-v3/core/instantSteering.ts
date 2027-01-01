import { isDeepStrictEqual } from 'node:util'
import type {
  Agent,
  AgentEvent,
  AgentToolResult,
  AgentTurnContext,
  AfterToolCallContext
} from '@earendil-works/pi-agent-core'
import type { ToolResultMessage } from '@earendil-works/pi-ai'

import { userSteerSignal } from '../host/steerQueue'
import {
  effectiveRisk,
  isNotSubmitted,
  submissionNoteOf,
  type UnrealAgentTool
} from '../tools/defineTool'
import { needsEditor } from '../tools/toolNames'
import { steerStream } from './steerStream'

// 正向清单。不能按「safe」推断可以取消：只读工具也可能占用编辑器或在等用户。
const READS = new Set([
  'read_local_file',
  'read_document',
  'find_local_files',
  'grep_local_files',
  'web_search',
  'web_read',
  'search_notes',
  'search_assets',
  'library_search',
  'search_notebook_sources',
  'read_task_video_context'
])
const MEDIA = new Set([
  'generate_task_music',
  'generate_speech',
  'generate_image',
  'generate_video',
  'generate_sound_effect',
  'generate_3d_model',
  'rig_3d_model',
  'analyze_video',
  'gen_music',
  'gen_sfx',
  'gen_sprite',
  'gen_sprite_video',
  'gen_tileset',
  'gen_voice'
])
// 这几个自己在盘上记回执：同样的请求再来一次是接着查原来的任务或直接取现成文件，不会再扣一次。
// 拦下来反而断了「中断后用相同参数再调一次」这条续查的路。
const RECEIPTED = new Set(['gen_music', 'gen_sfx', 'generate_task_music', 'generate_sound_effect'])
// 这些任务可能占用工程。允许交谈和独立查询，但直到拿到最终结果都不能再碰工程。
const PROJECT_JOBS = new Set(['publish_playtest'])
const SKIPPED = '用户已插话，这一步没有执行。请先读新消息，按最新要求重新判断，不要自动重试。'

type Result = AgentToolResult<unknown>
type ToolEnd = Extract<AgentEvent, { type: 'tool_execution_end' }>
interface Job {
  name: string
  args: unknown
  started: number
  work: Promise<Result>
  receipt?: ToolResultMessage
  ready?: Result
  hook?: AfterToolCallContext
}

function failure(error: unknown): Result {
  return {
    isError: true,
    content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
    details: {}
  }
}

/** 等首个结果，也能被新插话或停止唤醒。不把插话信号传给实际执行中的写工具。 */
async function untilInput<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return undefined
  let wake: () => void
  const input = new Promise<undefined>((resolve) => {
    wake = () => resolve(undefined)
    signal.addEventListener('abort', wake, { once: true })
  })
  try {
    return await Promise.race([work, input])
  } finally {
    signal.removeEventListener('abort', wake!)
  }
}

/**
 * 每个 Agent 独立一份。只包实际工具，所以固定清单的 call_tool 和直接调用共用保护。
 * pi 仍拥有调度、工具配对和整轮生命周期。让出前台的工具继续使用原 Promise、原停止信号。
 */
export class InstantSteering {
  private agent!: Agent
  private readonly jobs = new Map<string, Job>()
  private readonly paid: { name: string; args: unknown; input: AbortSignal }[] = []
  private completed: ToolEnd[] = []

  private get input(): AbortSignal {
    return userSteerSignal(this.agent)
  }

  wrap(tool: UnrealAgentTool<never>): UnrealAgentTool<never> {
    const execute: UnrealAgentTool['execute'] = async (id, args, signal, update) => {
      const input = this.input
      // pi 的并行批次先审批整批，再统一调用 execute。两者之间也可能收到插话。
      if (input.aborted) throw new Error(SKIPPED)
      const { name, unrealBox } = tool
      const read =
        !needsEditor(unrealBox.namespace) &&
        READS.has(name) &&
        effectiveRisk(unrealBox, args) === 'safe'
      const project = PROJECT_JOBS.has(name)
      const media = MEDIA.has(name)
      const once = media && !RECEIPTED.has(name)
      const run = (stop?: AbortSignal): Promise<Result> => tool.execute(id, args, stop, update)
      if (read) {
        const child = signal ? AbortSignal.any([signal, input]) : input
        const result = await untilInput(run(child).catch(failure), input)
        return result ?? failure('用户插话，已结束本次查询的等待。请按最新要求判断是否仍需查询。')
      }
      for (const job of this.jobs.values()) {
        if (PROJECT_JOBS.has(job.name)) {
          throw new Error(
            `${job.name} 尚未交回结果。为保护工程，当前操作没有执行。请等待后台结果。`
          )
        }
        if (job.name === name) {
          throw new Error(`${name} 已在后台执行。未重复提交，结果会自动返回，请勿重试。`)
        }
      }
      if (!media && !project) return run(signal)
      if (
        this.paid.some(
          (old) => old.input.aborted && old.name === name && isDeepStrictEqual(old.args, args)
        )
      ) {
        throw new Error(
          `${name} 相同请求已执行过，未重复提交。请查看原调用的结果，不能假设失败后可免费重试。`
        )
      }
      // 包括「刚拿到结果，模型总结时才插话」的窗口。编译等可重复操作不沿用计费限制。
      const entry = { name, args, input }
      if (once) this.paid.push(entry)
      const started = performance.now()
      // 每次调用单独一个信号：任务号按它记（见 `submissionNoteOf`），共用一轮的信号会串到别的调用上
      const own = signal ? AbortSignal.any([signal]) : new AbortController().signal
      const work = run(own).catch((error: unknown) => {
        // 只放行明确没提交的失败。结果不明的继续拦，避免重复扣费。
        if (once && isNotSubmitted(error)) this.paid.splice(this.paid.indexOf(entry), 1)
        return failure(error)
      })
      const result = await untilInput(work, input)
      if (result) return result
      // 不重新调用工具，不在插话时触发取消或生成第二个服务端任务。
      const job: Job = { name, args, started, work }
      this.jobs.set(id, job)
      void work.then((final) => {
        job.ready = final
      })
      const note = submissionNoteOf(own)
      return {
        content: [
          {
            type: 'text',
            text: `${name} 已转后台（${id}），尚未确认结果。不要重复提交或改参数重试。请先处理用户插话，结果会自动返回。`
          }
        ],
        // 任务号只留在记录里：盒子中途退出时靠它找回结果（见 `settleLostBackgroundJobs`）
        details: { backgroundToolCall: id, ...(note ? { submitted: note } : {}) }
      }
    }
    return { ...tool, execute } as UnrealAgentTool<never>
  }

  bind(agent: Agent, blocked: Set<string>): void {
    this.agent = agent
    agent.streamFunction = steerStream(agent.streamFunction, () => this.input)
    const convert = agent.convertToLlm
    agent.convertToLlm = async (messages) => {
      const llm = await convert(
        messages.filter(
          (m) => !(m.role === 'assistant' && m.rawStopReason === 'uebox_steer' && !m.content.length)
        )
      )
      if (!this.completed.length || llm.at(-1)?.role !== 'assistant') return llm
      // 有些供应商拒绝 assistant 结尾的请求。只在本次推理补运行时通知，不落盘、
      // 不冒充用户插话或重复发送媒体。实际数据仍是对应 toolResult。
      return [
        ...llm,
        {
          role: 'user',
          timestamp: Date.now(),
          content: `<runtime>Background results are now available in the original tool outputs: ${this.completed.map((e) => e.toolName).join(', ')}. Report relevant results in light of the latest user request. Do not resubmit the jobs.</runtime>`
        }
      ]
    }
    const before = agent.beforeToolCall
    agent.beforeToolCall = async (ctx, signal) => {
      const input = this.input
      if (!input.aborted) {
        const verdict = await before?.(ctx, signal ? AbortSignal.any([signal, input]) : input)
        if (!input.aborted) return verdict
      }
      blocked.add(ctx.toolCall.id)
      return { block: true, reason: SKIPPED }
    }

    // 经验、PostToolUse、结果归档只接受真结果，不能把「转后台」当成完成。
    const after = agent.afterToolCall
    agent.afterToolCall = async (ctx, signal) => {
      const job = this.jobs.get(ctx.toolCall.id)
      if (!job) return after?.(ctx, signal)
      job.hook = ctx
      return undefined
    }
    agent.finishTurn = async (turn, signal) => {
      this.completed = []
      if (!this.jobs.size) return undefined
      for (const receipt of turn.toolResults) {
        const job = this.jobs.get(receipt.toolCallId)
        if (job) job.receipt = receipt
      }
      const terminal = signal?.aborted || ['error', 'aborted'].includes(turn.message.stopReason)
      // 一轮最后一个回答之后仍留在同一轮。等待中可再次插话，排队消息仍在前端。
      if (terminal) {
        await Promise.all([...this.jobs.values()].map((job) => job.work))
      } else if (!turn.toolResults.length && !this.input.aborted) {
        const input = this.input
        await untilInput(
          Promise.race([...this.jobs.values()].map((job) => job.work)),
          signal ? AbortSignal.any([input, signal]) : input
        )
        if (signal?.aborted) await Promise.all([...this.jobs.values()].map((job) => job.work))
      }
      for (const [id, job] of this.jobs) {
        if (!job.ready || !job.receipt) continue
        let result = job.ready
        if (job.hook && after) {
          try {
            const patch = await after({ ...job.hook, result, isError: !!result.isError }, signal)
            if (patch) result = { ...result, ...patch }
          } catch (error) {
            result = failure(error)
          }
        }
        this.settle(turn, id, job, job.receipt, result)
        this.jobs.delete(id)
      }
      // 等待后台结果时点了停止，也要让 pi 收到 aborted 并发出 stopped。
      // steerStream 在入口识别已停止的信号，不会调用供应商。
      if (signal?.aborted) return { action: 'continue' }
      if (!terminal && this.completed.length) return { action: 'continue' }
      return undefined
    }

    // 每个订阅者只见到一次真实结束。进度不触发写操作台账，也不伪造一条用户消息。
    const subscribe = agent.subscribe.bind(agent)
    agent.subscribe = (listener) =>
      subscribe(async (event, signal) => {
        if (event.type === 'tool_execution_end') {
          const job = this.jobs.get(event.toolCallId)
          if (job) {
            return listener(
              {
                type: 'tool_execution_update',
                toolCallId: event.toolCallId,
                toolName: job.name,
                args: job.args,
                partialResult: { backgroundToolCall: event.toolCallId }
              },
              signal
            )
          }
        }
        if (event.type === 'turn_end') {
          for (const end of this.completed) await listener(end, signal)
          // 不让目标复核、团队收尾和 Stop hook 抢在用户新指令前面。
          if (
            event.message.role === 'assistant' &&
            event.message.stopReason === 'stop' &&
            (this.input.aborted || this.jobs.size || event.message.rawStopReason === 'uebox_steer')
          ) {
            return listener(
              { ...event, message: { ...event.message, stopReason: 'toolUse' } },
              signal
            )
          }
        }
        return listener(event, signal)
      })
  }

  private settle(
    turn: AgentTurnContext,
    id: string,
    job: Job,
    receipt: ToolResultMessage,
    result: Result
  ): void {
    const durationMs = Math.round(performance.now() - job.started)
    const isError = result.isError === true
    // pi 在上下文和 agent.state 中保存的是同一条工具回执。只在步间替换，不能在
    // 请求发到一半时改消息。保持 toolCallId 唯一，避免重复的工具结果破坏协议。
    Object.assign(receipt, {
      content: result.content,
      details: result.details,
      usage: result.usage,
      durationMs,
      isError
    })
    if (!turn.toolResults.includes(receipt)) turn.toolResults.push(receipt)
    this.completed.push({
      type: 'tool_execution_end',
      toolCallId: id,
      toolName: job.name,
      result,
      isError,
      durationMs
    })
  }
}
