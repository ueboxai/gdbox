/**
 * `task` 子 agent 工具 —— 取代 V2 的 `route_to_specialist`。
 *
 * **关键区别：传的是 transcript 快照，不是字符串。**
 *
 * V2 的委派工具描述里写着「专家无法看到对话历史！」，Router 只能把任务压成
 * 一个自包含字符串丢过去。专家拿不到之前的工具结果、拿不到已探测出的资产路径、
 * 拿不到用户原话，于是 prompt 里堆满「禁止猜测路径」之类的补丁。委派次数越多，
 * 信息损耗累积越狠 —— 这是 V2 复杂任务做不好的头号原因。
 *
 * 这里的子 agent 直接继承父 agent 的消息数组，没有那道损耗。
 *
 * 另外 V2 有两道硬上限也一并取消：同一专家一轮只能跑一次（completedSpecialists
 * 拦截）、每个专家最多 10 步。子 agent 可以反复起、跑到任务完成为止。
 */

import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { z } from 'zod'

import type { TeamModel, TeamUsage } from '../../../../shared/agentTeam'
import type { SubtaskEvent } from '../../../../shared/agentProgress'
import type { FileChange } from '../../../../shared/fileChange'
import {
  formatInterruptedWrites,
  summarizeDoneWrites,
  WriteLedger,
  type WriteEntry
} from '../../core/writeLedger'
import { defineTool, type ToolRisk, type UnrealAgentTool } from '../defineTool'

/**
 * 把还没有结果的工具调用从继承的上下文里摘掉。
 *
 * **不摘就会凭空造出一次失败。** 父 agent 的那条 assistant 消息在工具开始执行
 * **之前**就进了 transcript（pi 边流式边 push），所以子 agent 继承到的最后一条
 * 里，正是「派出你自己」的那次 `task` 调用 —— 而它此刻当然还没有结果。
 * pi-ai 发请求前会给这种孤儿调用补一条合成结果：
 * `{ text: 'No result provided', isError: true }`（transform-messages.js:138）。
 *
 * 于是每个子 agent 睁眼看到的第一件事都是「你的调用方刚派任务失败了」。
 * 真机上它的反应完全合理也完全错误：以为要重派，去调 `task` —— 而子 agent
 * 手里没有这个工具，于是拿到第二条错误 `Tool task not found`，两条一起写进
 * 交回来的报告。用户读到的就是「三路子任务都没派出去」，而三路其实都在跑。
 * 报告里记下的失败顺序（先 No result provided、后 Tool task not found）
 * 正是这条因果链。
 *
 * 并行派出去的兄弟调用同理：它们的结果对这一路也不存在，一并摘掉。
 */
export function stripPendingToolCalls(messages: readonly AgentMessage[]): AgentMessage[] {
  const settled = new Set<string>()
  for (const message of messages) {
    const record = message as { role?: string; toolCallId?: string }
    if (record.role === 'toolResult' && typeof record.toolCallId === 'string') {
      settled.add(record.toolCallId)
    }
  }

  const kept: AgentMessage[] = []
  for (const message of messages) {
    const record = message as { role?: string; content?: unknown }
    if (record.role !== 'assistant' || !Array.isArray(record.content)) {
      kept.push(message)
      continue
    }

    const content = record.content.filter((block) => {
      const item = block as { type?: string; id?: string }
      return item.type !== 'toolCall' || (item.id ? settled.has(item.id) : false)
    })
    if (content.length === record.content.length) {
      kept.push(message)
      continue
    }
    // 整条只剩空壳就别留了：一条没有任何内容的 assistant 消息对模型是噪音
    if (content.length > 0) {
      kept.push({ ...(message as object), content } as AgentMessage)
    }
  }

  return kept
}

/** 子 agent 运行结果 */
/** 子任务里的一次写工具调用。形状对着渲染层 `summarizeChanges()` 读的那几样 */
export interface SubtaskChange {
  toolName: string
  args: unknown
  /** 按这次参数算过的风险（`effectiveRisk`），不会是 safe */
  risk: ToolRisk
  isError: boolean
  /** 写本地文件时改前改后的快照（见 `localShell.ts`） */
  fileChange?: FileChange
  /** 工具返回的 details（去掉 fileChange）。界面靠它读 `undoable`、一次动了哪几样 */
  result?: unknown
}

/** 把子 agent 的一步包成进度。`event` 给界面画那一路的运行内容，文字给进度条和语音 */
export function subtaskProgress(
  text: string,
  event?: SubtaskEvent
): { text: string; details?: never } {
  return { text, ...(event ? { details: { subtaskEvent: event } as never } : {}) }
}

/** 从 `TaskToolDeps.failedChanges` 里取走一次失败调用的改动，取一次就没了 */
export function takeFailedSubtaskChanges(
  stash: Map<string, SubtaskChange[]>,
  toolCallId: string
): SubtaskChange[] | undefined {
  const changes = stash.get(toolCallId)
  stash.delete(toolCallId)
  return changes?.length ? changes : undefined
}

export interface SubAgentResult {
  text: string
  /** 子 agent 内部跑了多少条消息，用于界面展示和成本归因 */
  messageCount: number
  /**
   * 这一路调用过的写工具及次数，例如 `{ ue_set_transform: 6, ue_save: 1 }`。
   *
   * 跟着结论一起回给父 agent：没有它，两份互相矛盾的报告谁真谁假只能靠
   * 自己把场景读一遍对账（实测里就这么白走了三轮批量查询）。
   */
  writeToolCalls?: Record<string, number>
  /**
   * 同一份记录，带上对象（按参数认出来的路径/名字）。
   *
   * 「material_apply ×8」回读不了，「material_apply ×8（BossA）」可以。
   */
  writes?: WriteEntry[]
  /**
   * 这一路里每次写工具调用的原样记录，给界面的「本轮改动」用（模型看不到）。
   *
   * 子任务的工具调用不进主对话的过程日志，没有这一份，子任务里写的文件、
   * 改的资产在主对话的改动清单里一条都没有。
   */
  changes?: SubtaskChange[]
  /** 这一路是不是以只读模式跑的 */
  readOnly?: boolean
  /**
   * 这一路实际回话的模型 id，按出现顺序。没有它，用户问「子任务用的是哪个模型」，
   * 父 agent 只能猜，真机上就猜错过
   */
  models?: string[]
  /**
   * 这一路花掉的 token。跟着结果进主会话记录：子任务的请求不写进主会话，
   * 不留这一份，事后查用量时子任务那部分是看不见的（真机上它是主对话的 1.8 倍）。
   */
  usage?: TeamUsage
}

/** 子任务用了哪个模型，写成一行给模型看的话。没记到就不写，不替它猜 */
export function formatModelLine(result: SubAgentResult): string {
  return result.models?.length ? `【本次子任务的模型】${result.models.join('、')}` : ''
}

/**
 * 把写操作计数写成一行给模型看的话。
 *
 * **必须进正文**，不能只挂在 `details` 上 —— 那里的东西模型根本看不到，
 * 等于没给。
 */
export function formatWriteAudit(result: SubAgentResult): string {
  const entries = Object.entries(result.writeToolCalls ?? {})
  if (entries.length === 0) {
    return result.readOnly
      ? '【本次子任务的写操作】无 —— 这一路以只读模式运行，写工具不在它的清单里。'
      : '【本次子任务的写操作】无，它只调用了只读工具。'
  }

  // 有台账就用台账（带对象）；老调用方只给了计数，照旧只列工具名
  const list = result.writes
    ? summarizeDoneWrites(result.writes)
    : entries
        .sort((a, b) => b[1] - a[1])
        .map(([name, count]) => `${name} ×${count}`)
        .join('、')
  return `【本次子任务的写操作】${list}。这些改动**已经发生**，需要的话自己回读确认；工作室模式里要整体退回就用 team_snapshot。`
}

export interface TaskToolDeps {
  /**
   * 起一个子 agent 并跑完。
   *
   * 由 `createAgent` 注入而不是这里直接 import —— 否则 createAgent 与 task
   * 互相 import 成环。
   */
  runSubAgent: (input: {
    prompt: string
    /** 限定可用工具的命名空间。undefined 表示继承全部 */
    namespaces?: string[]
    /** 传给子 agent 的起始消息。这就是与 V2 的本质区别 */
    /** 只读子任务：写工具不进它的工具清单 */
    readOnly?: boolean
    seedMessages: AgentMessage[]
    signal?: AbortSignal
    onProgress?: (text: string, event?: SubtaskEvent) => void
    /** 写操作台账，被停下时由 task 自己读出来交给父 agent */
    ledger?: WriteLedger
    /** 每次写工具调用的原样记录，边跑边记（见 `SubAgentResult.changes`）。被停下时由 task 交给界面 */
    changes?: SubtaskChange[]
    /** 调用方点名的模型（见 `models`）。不给就用默认的 */
    model?: TeamModel
  }) => Promise<SubAgentResult>

  /** 取当前父 agent 的 transcript。延迟到调用时取，拿到的才是最新的 */
  getParentMessages: () => AgentMessage[]

  /**
   * 正在跑的调用记下的改动，按调用 id 放着，子任务每写一样就多一条。
   *
   * 被停下、出错时 pi 只留错误文字，details 是空的；父 agent 的 `afterToolCall` 从这里取回来
   * 放进 details，不然子任务写下的文件在「本轮改动」里一条都没有。停下走的是赛跑
   * （`runAbortable`），错误比子任务收尾先到，所以开跑时就登记。每个 agent 一份：
   * 调用 id 是模型给的，不同会话可能撞号。没人来取的调用方（外部 MCP）不给
   */
  failedChanges?: Map<string, SubtaskChange[]>

  /** 生成父上下文的摘要，供 contextMode: 'summary' 使用 */
  summarize?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<string>

  /**
   * 给了才有 `model` 参数，让调用方点名子任务用哪个模型。
   *
   * 只有外部 MCP 会话给（`hostSession.ts`）：调用方自己的模型不在盒子里，子任务
   * 原本只能用盒子的默认模型。盒子助手的 task 不给 —— 它在常驻工具组里，参数说明
   * 多一份模型名单就超预算；盒子里要分模型干活走工作室的队员。
   */
  models?: {
    /** 写进 `model` 参数说明的名单，一行一个，行首是 id */
    catalog: string
    /** 按 id 找模型。找不到、此刻用不了就抛，消息写给调用方看 */
    resolve: (key: string) => Promise<TeamModel>
  }
}

const taskInput = z.object({
  prompt: z
    .string()
    .describe(
      '给子 agent 的派活单。它默认看不到当前对话，固定写五块：\n' +
        '目标：做成什么样；\n' +
        '已知事实：工程、场景、res:// 路径、节点路径、上一步交出来的接口名；\n' +
        '约束：用户的硬要求、不许动的东西；\n' +
        '验收：做到什么才算完（godot_check 无报错、godot_run 记录到什么数值、截图里看到什么）；\n' +
        '交回什么：要它收尾时交一份交接清单 —— 新建或改过的资产路径，别的步骤要用的函数名、事件名、' +
        '变量名、节点路径和分组名，实际跑过的验收和看到的结果，没做完的部分和原因。\n' +
        '**别派「先打开工程再干活」这种活。** 子 agent 的工具清单在它开工那一刻就定死了：' +
        '它就算真把工程打开了，这一轮也拿不到引擎工具，只会回一句「引擎没连上」。' +
        '要开工程就自己先开完，再把后面的活派出去。'
    ),
  namespaces: z
    .array(z.string())
    .optional()
    .describe(
      '限定子 agent 可用的工具命名空间，如 ["godot.asset"]。省略则继承全部工具。' +
        '缩小范围能让子 agent 更专注，但范围给窄了它会因为缺工具而卡住。'
    ),
  read_only: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      '把这一路限制成只读：它拿到的工具清单里**根本没有写工具**，不是靠提示词劝阻。' +
        '评审、盘点、检查、找问题这类「产出是一份报告」的子任务一律开着它 —— ' +
        '不开的话，子 agent 完全可能一边写报告一边「顺手修好」，把用户的场景改了还存了盘。'
    ),
  context_mode: z
    .enum(['inherit', 'summary', 'fresh'])
    .optional()
    .default('fresh')
    .describe(
      'fresh=只给 prompt，不带任何历史（默认）；' +
        'summary=另给一份父对话的摘要；' +
        'inherit=继承完整对话。它每一步都要带着整段对话，只在背景多到 prompt 里写不下时用'
    )
})

/** 带 `model` 参数的那份（见 `TaskToolDeps.models`）。类型按它写，没给名单时运行期用 `taskInput` */
type TaskInputWithModel = ReturnType<typeof taskInput.extend<{ model: z.ZodOptional<z.ZodString> }>>

function withModelInput(catalog: string): TaskInputWithModel {
  return taskInput.extend({
    model: z
      .string()
      .optional()
      .describe(
        '子任务用哪个模型，填下面名单里行首的 id。省略则用盒子设置里的子任务模型，没设就用默认模型。\n' +
          catalog
      )
  })
}

export function createTaskTool(deps: TaskToolDeps): UnrealAgentTool<SubAgentResult> {
  return defineTool<typeof taskInput | TaskInputWithModel, SubAgentResult>({
    name: 'task',
    namespace: 'core',
    // 子 agent 自己会受审批门约束，起一个子 agent 本身不改任何东西
    risk: 'safe',
    // 多个 task 可并发 —— 天然支持「三个子 agent 分别审查同一个场景」这类多视角用法
    concurrency: 'parallel',
    description: `把一个界定清晰的子任务交给独立的子 agent 执行。

【什么时候用】
- 多步构建里的每一步：一个能单独验收的成品（一个场景和脚本做好并通过 godot_check；一组精灵生成好并接到节点上；一批资产导入并整理好），子 agent 做到验收通过再交回。写东西的步骤一个一个派
- 子任务会产生大量中间探索（如遍历几百个资产找符合条件的），你不想让这些噪音污染当前对话
- 子任务需要长时间反复迭代（如把脚本改到 godot_check 不再报错）
- 需要多个独立视角（并发起多个 task，让它们分别审查同一份资产）

【什么时候不用】
- 单步就能做完 —— 直接调对应工具，别套一层
- 需要和用户来回确认 —— 子 agent 无法与用户交互

【产出是报告的，一律开 read_only】
评审、盘点、检查、找问题 —— 只要这一路的产出是文字而不是改动，就传 read_only: true。
开了它写工具根本不在子 agent 手上；不开的话，在 prompt 里写多少条「禁止修改」都拦不住它
「顺手修好」，而它改的是用户的工程。

子 agent 默认从零开始，**看不到当前对话**：把目标、已经查清的事实、约束和要交回的东西写进 prompt。
它返回的是最终结论，中间过程不会进入当前对话；结论末尾会附一行它实际做过的写操作。`,
    input: deps.models ? withModelInput(deps.models.catalog) : taskInput,
    execute: async (args, ctx) => {
      const { prompt, namespaces, context_mode, read_only } = args
      // 先认模型再干活：点错了名当场报回去，不要跑了半天才发现用的不是它
      const model = 'model' in args ? args.model : undefined
      const pinned = model && deps.models ? await deps.models.resolve(model) : undefined
      // 摘掉还没有结果的工具调用 —— 其中就有「派出这一路」的这次调用本身，
      // 留着它子 agent 第一眼看到的就是一条凭空的失败（见 stripPendingToolCalls）
      const parentMessages = stripPendingToolCalls(deps.getParentMessages())

      let seedMessages: AgentMessage[] = []
      if (context_mode === 'inherit') {
        seedMessages = parentMessages
      } else if (context_mode === 'summary') {
        if (deps.summarize && parentMessages.length > 0) {
          const summary = await deps.summarize(parentMessages, ctx.signal)
          seedMessages = [
            {
              role: 'user',
              content: `【当前对话的背景摘要】\n\n${summary}`,
              timestamp: 0
            } as unknown as AgentMessage
          ]
        } else {
          // 摘要不可用时退回完整上下文，而不是静默丢掉全部背景 ——
          // 后者会让子 agent 在没有前提的情况下瞎干。
          seedMessages = parentMessages
        }
      }

      // 台账握在这里而不是等结果：用户按停止时子任务没有结果可等，
      // 这份记录是父 agent 知道「该回读什么」的唯一来源
      const ledger = new WriteLedger()
      ctx.setAbortNote?.(() => formatInterruptedWrites(ledger.list(), Boolean(read_only)))

      const changes: SubtaskChange[] = []
      deps.failedChanges?.set(ctx.toolCallId, changes)
      const result = await deps.runSubAgent({
        prompt,
        ledger,
        changes,
        ...(namespaces ? { namespaces } : {}),
        ...(read_only ? { readOnly: true } : {}),
        ...(pinned ? { model: pinned } : {}),
        seedMessages,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
        // 子 agent 的进度实时冒泡到界面，用户能看到它在干什么
        onProgress: (text, event) => ctx.report(subtaskProgress(text, event))
      })
      deps.failedChanges?.delete(ctx.toolCallId)

      // 审计那一行跟着结论走。子 agent 的结论是它自己写的，可能与事实不符；
      // 这一行不是它写的，是记账记出来的
      return {
        text: [result.text, formatModelLine(result), formatWriteAudit(result)]
          .filter(Boolean)
          .join('\n\n'),
        details: result
      }
    }
  })
}
