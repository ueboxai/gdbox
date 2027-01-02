/**
 * 项目经理模式（`/pm`）的落盘、工具和闸门。
 *
 * 设计稿：UEBox docs/项目经理模式设计-2026-11-22.md。数据类型和「能不能派」的判断在
 * `shared/pmContract.ts`，界面读同一份；这里管三件事：
 *
 * - **落盘**：`<会话>.team/pm.json`。确认单每一版都留着（作废的标 superseded），
 *   阶段成果按时间排。甲方的回答（确认、选项、签收）也写在这份里 —— 它们开的是代码闸门，
 *   不能只活在对话里。
 * - **工具**：`pm_brief` 出确认单、`pm_report` 交阶段成果。两个都不阻塞：发出去就回来，
 *   甲方在界面上点了之后，那句话按普通消息送进项目经理的对话（插话或新的一轮）。
 *   第 1 版确认单没有要甲方选的事时，发出即生效，不拦甲方（2026-11-27）。
 *   不复用 `ask_user`：它一直阻塞，一次运行最多问 3 轮，而阶段成果要的是「交了接着干」。
 * - **闸门**：包一层 `team_hire` / `team_send`。确认单没确认不许招人派活；`team_send` 多一个
 *   `stage` 参数，那个阶段被待决定事项、未确认的改版或前面的签字点卡着就拒。
 *   「不碰」的路径附在每张派活单末尾。闸门做在代码里，不靠提示词劝。
 */

import { promises as fs } from 'fs'
import { join } from 'path'
import { z } from 'zod'

import {
  EMPTY_PM_CONTRACT,
  blockedBeforeStart,
  blockedStage,
  effectiveBrief,
  latestBrief,
  latestReportFor,
  pendingBrief,
  type PmBrief,
  type PmContract,
  type PmReport,
  type PmReportStatus,
  type PmResponse
} from '../../../../shared/pmContract'
import { defineTool, type UnrealAgentTool } from '../../tools/defineTool'

export const PM_TOOL_NAMES = ['pm_brief', 'pm_report', 'pm_ask'] as const

const PM_FILE = 'pm.json'

// ── 落盘 ────────────────────────────────────────────────────────────────

/** 每个团队目录一条写入链：项目经理出单和甲方在界面上点按钮可能同时发生 */
const chains = new Map<string, Promise<unknown>>()

export async function readPmContract(stateDir: string): Promise<PmContract> {
  try {
    const parsed = JSON.parse(await fs.readFile(join(stateDir, PM_FILE), 'utf8')) as PmContract
    return {
      briefs: Array.isArray(parsed.briefs) ? parsed.briefs : [],
      reports: Array.isArray(parsed.reports) ? parsed.reports : []
    }
  } catch {
    return { ...EMPTY_PM_CONTRACT, briefs: [], reports: [] }
  }
}

export function updatePmContract<T>(
  stateDir: string,
  apply: (contract: PmContract) => T
): Promise<T> {
  const run = async (): Promise<T> => {
    const contract = await readPmContract(stateDir)
    const result = apply(contract)
    await fs.mkdir(stateDir, { recursive: true })
    const file = join(stateDir, PM_FILE)
    await fs.writeFile(`${file}.tmp`, JSON.stringify(contract), 'utf8')
    await fs.rename(`${file}.tmp`, file)
    return result
  }
  const next = (chains.get(stateDir) ?? Promise.resolve()).then(run, run)
  chains.set(
    stateDir,
    next.catch(() => undefined)
  )
  return next
}

// ── 甲方的回答（界面上的按钮） ────────────────────────────────────────

export type { PmResponse }

/**
 * 记下甲方的回答。作废的版本、已经回答过的事项一律拒绝：旧卡片不能批准新方案。
 * 抛出的错误原样给界面看，所以写成用户能读懂的话。
 */
export function applyPmResponse(
  contract: PmContract,
  response: PmResponse,
  now: number = Date.now()
): void {
  if (response.kind === 'report') {
    const report = contract.reports.find((r) => r.id === response.reportId)
    if (!report) throw new Error('找不到这份阶段成果')
    if (latestReportFor(contract, report.stage) !== report) {
      throw new Error('这份阶段成果已被更新的版本取代')
    }
    if (response.response === 'signedOff' && !report.final) {
      throw new Error('只有交付可以签收')
    }
    report.status = response.response
    report.respondedAt = now
    return
  }
  const brief = contract.briefs.find((b) => b.version === response.version)
  if (!brief) throw new Error(`找不到确认单第 ${response.version} 版`)
  // 待决定事项可以挂在生效的那份上（`pm_ask`），这时新版还在等确认也得能答；
  // 确认只认最新的那份
  const answerable =
    response.kind === 'answer' && brief === effectiveBrief(contract) && brief.status === 'confirmed'
  if (brief.status === 'superseded' || (brief !== latestBrief(contract) && !answerable)) {
    throw new Error(`确认单第 ${response.version} 版已作废`)
  }
  if (response.kind === 'confirmBrief') {
    if (brief.status === 'confirmed') return
    applyClientEdits(brief, response, now)
    // 新版确认后，旧的那份确认单退役：生效的只有一份
    for (const other of contract.briefs) {
      if (other !== brief && other.status === 'confirmed') other.status = 'superseded'
    }
    brief.status = 'confirmed'
    brief.confirmedAt = now
    return
  }
  const decision = brief.decisions.find((d) => d.id === response.decisionId)
  if (!decision) throw new Error('找不到这个待决定事项')
  if (decision.answer) throw new Error('这个问题已经回答过了')
  const answer = response.answer.trim()
  if (!answer) throw new Error('回答不能为空')
  decision.answer = answer
  decision.answeredAt = now
}

/**
 * 甲方点「开工」时一起带来的：选的答案、改过的验收标准、换过的工程位置。
 * 先全部校验再写，校验不过整份不动。
 */
function applyClientEdits(
  brief: PmBrief,
  response: Extract<PmResponse, { kind: 'confirmBrief' }>,
  now: number
): void {
  const answers = Object.entries(response.answers ?? {}).map(([id, text]) => {
    const decision = brief.decisions.find((d) => d.id === id)
    if (!decision) throw new Error('找不到这个待决定事项')
    const answer = text.trim()
    if (!answer) throw new Error('回答不能为空')
    return { decision, answer }
  })
  const commitments = response.commitments?.map((line) => line.trim()).filter(Boolean)
  if (commitments && commitments.length === 0) throw new Error('验收标准至少要留一条')
  const project = response.project?.trim()
  if (project !== undefined && (!brief.newProject || !project)) {
    throw new Error('只有新建的工程能改位置')
  }
  for (const { decision, answer } of answers) {
    decision.answer = answer
    decision.answeredAt = now
  }
  if (commitments) brief.commitments = commitments
  if (project) brief.project = project
}

// ── 给项目经理和验收员看的文字 ──────────────────────────────────────────

export function renderBrief(brief: PmBrief): string {
  const list = (title: string, items: string[]): string[] =>
    items.length ? [`${title}：`, ...items.map((item) => `  - ${item}`)] : []
  return [
    `确认单第 ${brief.version} 版（${brief.status === 'confirmed' ? '已确认' : brief.status === 'pending' ? '待确认' : '已作废'}）`,
    ...(brief.title ? [brief.title] : []),
    ...(brief.project ? [`${brief.newProject ? '新建工程' : '工程'}：${brief.project}`] : []),
    ...list('验收标准', brief.commitments),
    ...list('不做', brief.outOfScope),
    ...list('不碰', brief.protectedPaths),
    '阶段：',
    ...brief.stages.map(
      (s) => `  ${s.index}. ${s.title} —— ${s.deliverable}${s.signoff ? '（签字点）' : ''}`
    ),
    ...list('我的理解', brief.assumptions ?? []),
    ...brief.decisions.map(
      (d) =>
        `待决定 ${d.id}：${d.question}（影响阶段 ${d.affectsStages.join('、') || '无'}）` +
        (d.answer ? ` → 甲方：${d.answer}` : ' → 未回答')
    ),
    ...list('相对上一版的改动', brief.changes)
  ].join('\n')
}

/** 每轮开局给项目经理看的合同现状。还没出确认单给空串 */
export function renderPmStatus(contract: PmContract): string {
  const latest = latestBrief(contract)
  if (!latest) return ''
  const effective = effectiveBrief(contract)
  const lines = [renderBrief(latest)]
  if (effective && effective !== latest) lines.push('', `正在生效的仍是：${renderBrief(effective)}`)
  for (const report of contract.reports.slice(-6)) {
    lines.push(
      `阶段 ${report.stage}${report.final ? '（交付）' : ''}成果 ${report.id}：${reportStatusText(report.status)}`
    )
  }
  return lines.join('\n')
}

function reportStatusText(status: PmReportStatus): string {
  switch (status) {
    case 'open':
      return '甲方还没回应'
    case 'seen':
      return '甲方看过了'
    case 'confirmed':
      return '甲方已确认'
    case 'signedOff':
      return '甲方已签收'
    case 'reworkRequested':
      return '甲方要求返工'
  }
}

// ── 工具 ────────────────────────────────────────────────────────────────

export interface PmToolDeps {
  stateDir: string
  now?: () => number
  /** 合同变了，宿主推给界面 */
  onChange?: () => void
  /** 交付前要先过内部验收：最近一次结论，以及之后工程有没有再改过 */
  verdict: () => Promise<{ verdict: 'pass' | 'fail' | 'blocked' | null; stale: boolean }>
}

const stageInput = z.object({
  title: z.string().min(1),
  deliverable: z.string().min(1).describe('这个阶段交出什么：能玩到什么、能检查什么'),
  signoff: z
    .boolean()
    .optional()
    .default(false)
    .describe('只在用户要求「做完先给我看」的阶段设 true。默认签字点只有开工前和交付')
})

const decisionInput = z.object({
  question: z.string().min(1),
  options: z.array(z.string().min(1)).min(2),
  recommended: z.number().int().min(0).optional().describe('推荐项在 options 里的下标'),
  affects_stages: z.array(z.number().int().min(1)).describe('这个决定影响哪几个阶段')
})

const briefInput = z.object({
  title: z
    .string()
    .min(1)
    .describe(
      '一句话说做什么，卡片标题。例：「新建 Godot 4 工程 ClickRush」「在 ShooterKit 里做竞技场射击」'
    ),
  project: z
    .string()
    .optional()
    .describe('工程的绝对路径。新建工程写打算建在哪（完整路径，含工程文件夹名）'),
  new_project: z.boolean().optional().default(false).describe('要新建工程时给 true'),
  sources: z.array(z.string()).describe('整理自哪里：用户原话、用户给的文档路径'),
  commitments: z
    .array(z.string().min(1))
    .min(1)
    .describe(
      '验收标准：每条写成当场能判定过没过的一句（「倒计时到 0：按钮不能再点，显示总分」），' +
        '用用户能看懂的话，不写工具名和内部术语。用户写清了的照抄；你替用户定的默认做法写进对应那条。验收时逐条核对'
    ),
  out_of_scope: z.array(z.string()).optional().default([]),
  protected_paths: z
    .array(z.string())
    .optional()
    .default([])
    .describe('不碰：用户说不能动的资产路径或系统'),
  stages: z
    .array(stageInput)
    .min(1)
    .describe('阶段：用户分好的照用户的；没分就按成品拆，最后一个阶段是交付'),
  decisions: z
    .array(decisionInput)
    .optional()
    .default([])
    .describe(
      '需要用户选的事：属于用户的口味、或现在定便宜以后改贵。凡是有两种做法要用户挑的都放这里，不要写成别处的问句。' +
        '小事自己定，写进验收标准。没有要选的就留空：确认单发出即生效'
    ),
  changes: z
    .array(z.string())
    .optional()
    .default([])
    .describe('改版时必填：相对上一版改了什么、要返工什么、哪条承诺受影响'),
  change_affects_stages: z
    .array(z.number().int().min(1))
    .optional()
    .default([])
    .describe('改版时必填：改动影响哪几个阶段，新版确认前这些阶段的活派不出去')
})

export function createPmBriefTool(deps: PmToolDeps): UnrealAgentTool<PmBrief> {
  const now = deps.now ?? Date.now
  return defineTool<typeof briefInput, PmBrief>({
    name: 'pm_brief',
    namespace: 'core',
    risk: 'safe',
    concurrency: 'sequential',
    description:
      '把需求确认单发给用户（甲方）。第一次调用出第 1 版；用户改需求、或你发现要改承诺时再调一次，出新版本，旧版作废。' +
      '有 decisions 时等用户在界面上选完、点开工，你会收到一条消息；没有 decisions 时发出即生效，直接开工。' +
      '确认单从用户的原文和引用的文档整理：用户写清了的照抄，不重新提议；歧义和与工程现状冲突、要用户挑的放进 decisions。' +
      '用户在界面上看得到整张单，回复里不要复述。',
    input: briefInput,
    execute: async (args) => {
      const brief = await updatePmContract(deps.stateDir, (contract) => {
        const version = (contract.briefs.at(-1)?.version ?? 0) + 1
        // 第 1 版没有要甲方选的事：甲方没有可确认的东西，拦一下只是多点一次，发出即生效。
        // 改版一律等甲方：改承诺可能是项目经理自己起的头，不能让它自己批
        const waitForClient = args.decisions.length > 0 || contract.briefs.length > 0
        const createdAt = now()
        const next: PmBrief = {
          version,
          createdAt,
          status: waitForClient ? 'pending' : 'confirmed',
          ...(waitForClient ? {} : { confirmedAt: createdAt }),
          title: args.title,
          ...(args.project ? { project: args.project } : {}),
          ...(args.new_project ? { newProject: true } : {}),
          sources: args.sources,
          commitments: args.commitments,
          outOfScope: args.out_of_scope,
          protectedPaths: args.protected_paths,
          stages: args.stages.map((s, i) => ({
            index: i + 1,
            title: s.title,
            deliverable: s.deliverable,
            signoff: s.signoff
          })),
          decisions: args.decisions.map((d, i) => ({
            id: `d${i + 1}`,
            question: d.question,
            options: d.options,
            ...(d.recommended !== undefined && d.recommended < d.options.length
              ? { recommended: d.recommended }
              : {}),
            affectsStages: d.affects_stages
          })),
          changes: version > 1 ? args.changes : [],
          changeAffectsStages: version > 1 ? args.change_affects_stages : []
        }
        // 没确认的旧版直接作废；确认过的那份继续生效，直到新版被确认
        for (const old of contract.briefs) if (old.status === 'pending') old.status = 'superseded'
        contract.briefs.push(next)
        return next
      })
      deps.onChange?.()
      if (brief.status === 'confirmed') {
        return {
          text:
            `确认单第 ${brief.version} 版已生效：没有要用户选的事，不等确认，直接开工。` +
            '回复里用一句话告诉用户工程在哪、你替他定了哪些默认做法，不要复述整张单。',
          details: brief
        }
      }
      const wait =
        brief.version === 1
          ? '用户确认前，招人和派活都会被拒。结束这一轮，等用户确认。'
          : brief.changeAffectsStages.length > 0
            ? `新版确认前，阶段 ${brief.changeAffectsStages.join('、')} 的活派不出去；其余阶段照常推进。`
            : '新版确认前，按上一版继续推进。'
      return {
        text: `确认单第 ${brief.version} 版已发给用户，界面上看得到整张单，回复里不要复述。${wait}`,
        details: brief
      }
    }
  })
}

const reportInput = z.object({
  stage: z.number().int().min(1).describe('确认单上的阶段号'),
  done: z.array(z.string().min(1)).min(1).describe('已完成'),
  how_to_check: z
    .string()
    .min(1)
    .describe('甲方怎么看：游戏写打开哪个关卡、怎么操作；文档或数据写文件在哪'),
  evidence: z
    .array(z.string())
    .min(1)
    .describe('录屏、截图或报告文件的路径。玩法给录屏和截图；统计、知识库这类给文件本身'),
  known_issues: z.array(z.string()).optional().default([]),
  decisions: z
    .array(z.string())
    .optional()
    .default([])
    .describe('本阶段你自己做的决定，只列影响试玩或之后修改的'),
  final: z
    .boolean()
    .optional()
    .default(false)
    .describe('交付：最后一个阶段、team_deliver 已通过之后才能给 true'),
  checklist: z
    .array(z.object({ item: z.string(), ok: z.boolean(), evidence: z.string() }))
    .optional()
    .default([])
    .describe('交付时必填：对照当前确认单逐条写结论和证据（取自验收员的结论）')
})

export function createPmReportTool(deps: PmToolDeps): UnrealAgentTool<PmReport> {
  const now = deps.now ?? Date.now
  return defineTool<typeof reportInput, PmReport>({
    name: 'pm_report',
    namespace: 'core',
    risk: 'safe',
    concurrency: 'sequential',
    description:
      '把一个阶段的成果交给用户（甲方）看。发出就返回，不等回答。' +
      '签字点阶段要等用户确认，后面的阶段才能派活；其余阶段交了就接着推进。' +
      '最后一份设 final=true，是交付：要先过 team_deliver，附上对照确认单的逐条结论，然后结束这一轮等用户签收。',
    input: reportInput,
    execute: async (args) => {
      const contract = await readPmContract(deps.stateDir)
      const brief = effectiveBrief(contract)
      if (!brief) throw new Error(blockedBeforeStart(contract) ?? '确认单还没确认')
      const stage = brief.stages.find((s) => s.index === args.stage)
      if (!stage) throw new Error(`确认单第 ${brief.version} 版里没有阶段 ${args.stage}`)
      if (args.final) {
        const { verdict, stale } = await deps.verdict()
        if (verdict !== 'pass' || stale) {
          throw new Error(
            stale
              ? '验收通过之后工程又改过，先重新 team_deliver，通过后再交付。'
              : '交付前要先过 team_deliver。通过后再用 final=true 交给用户。'
          )
        }
        if (args.checklist.length === 0) {
          throw new Error('交付要附上对照确认单的逐条结论（checklist）。')
        }
      }
      const report = await updatePmContract(deps.stateDir, (c) => {
        const next: PmReport = {
          id: `r${c.reports.length + 1}`,
          stage: args.stage,
          final: args.final,
          createdAt: now(),
          status: 'open',
          done: args.done,
          howToCheck: args.how_to_check,
          knownIssues: args.known_issues,
          decisions: args.decisions,
          evidence: args.evidence,
          checklist: args.checklist
        }
        c.reports.push(next)
        return next
      })
      deps.onChange?.()
      const after = args.final
        ? '已交给用户签收。结束这一轮，等用户签收或提意见。'
        : stage.signoff
          ? `阶段 ${stage.index} 是签字点：用户确认前，后面阶段的活派不出去。先做不依赖它的事，没有就结束这一轮等用户。`
          : '用户看不看都不耽误，接着推进下一阶段。'
      return {
        text: `阶段 ${stage.index} 的成果已交给用户（${report.id}）。${after}`,
        details: report
      }
    }
  })
}

const askInput = z.object({
  question: z.string().min(1).describe('要用户决定或动手的事，写清现状和为什么非他不可'),
  options: z.array(z.string().min(1)).min(2).describe('可选的做法，每项写清会发生什么'),
  recommended: z.number().int().min(0).optional().describe('推荐项在 options 里的下标'),
  affects_stages: z
    .array(z.number().int().min(1))
    .describe('卡住哪几个阶段。回答之前，这些阶段的活派不出去；全都卡住就列全部阶段')
})

/**
 * 开工之后才冒出来、只有甲方能定的事：要动「不碰」里的东西、要砍承诺、要甲方动手
 * （比如工程的引擎装不上插件，要甲方同意换引擎）。挂到生效的确认单上当一条待决定事项，
 * 和确认单里的「需要你决定」同一套：卡住受影响的阶段，交付闸看到它就放项目经理停下。
 *
 * 2026-11-22 真机：项目经理被环境卡住、只能写一段话问甲方，交付闸每轮都推它两次
 * 「还没过验收」，它就再写两段「我推不下去了」。
 */
export function createPmAskTool(deps: PmToolDeps): UnrealAgentTool<PmBrief> {
  return defineTool<typeof askInput, PmBrief>({
    name: 'pm_ask',
    namespace: 'core',
    risk: 'safe',
    concurrency: 'sequential',
    description:
      '开工后遇到只有用户（甲方）能定的事，用它问：要动「不碰」里的东西、要砍或改一条承诺、要用户自己动手或同意一件有风险的事。' +
      '发出就返回，不等回答；回答之前，affects_stages 里的阶段派不出活，其余照常推进，没有能做的就结束这一轮。' +
      '自己能定的小事不要问。改承诺本身用 pm_brief 出新版本。',
    input: askInput,
    execute: async (args) => {
      const brief = await updatePmContract(deps.stateDir, (contract) => {
        const current = effectiveBrief(contract)
        if (!current) throw new Error(blockedBeforeStart(contract) ?? '确认单还没确认')
        current.decisions.push({
          id: `d${current.decisions.length + 1}`,
          question: args.question,
          options: args.options,
          ...(args.recommended !== undefined && args.recommended < args.options.length
            ? { recommended: args.recommended }
            : {}),
          affectsStages: args.affects_stages
        })
        return current
      })
      deps.onChange?.()
      const held = args.affects_stages.length
        ? `回答之前，阶段 ${args.affects_stages.join('、')} 的活派不出去；其余阶段照常推进，没有能做的就结束这一轮。`
        : '没有卡住任何阶段，接着推进。'
      return { text: `已交给用户决定。${held}`, details: brief }
    }
  })
}

// ── 闸门：包 team_hire / team_send ──────────────────────────────────────

type ExecuteArgs = Parameters<UnrealAgentTool<never>['execute']>

/** `team_send` 多一个必填的 `stage` 参数。改的是已经转成 JSON Schema 的那份，同 `producerProjectSchema` */
function withStageParameter(parameters: unknown): unknown {
  const schema = parameters as { properties?: Record<string, unknown>; required?: unknown }
  if (!schema?.properties) return parameters
  return {
    ...schema,
    properties: {
      ...schema.properties,
      stage: {
        type: 'integer',
        minimum: 1,
        description: '这件活属于确认单上的哪个阶段。阶段被待决定事项或签字点卡着时会被拒'
      }
    },
    required: [...(Array.isArray(schema.required) ? schema.required : []), 'stage']
  }
}

/** 派活单末尾附「不碰」：队员看不到确认单 */
function withProtectedPaths(message: string, brief: PmBrief | undefined): string {
  if (!brief?.protectedPaths.length) return message
  return `${message}\n\n不碰（用户指定，不许修改、移动、删除）：\n${brief.protectedPaths.map((p) => `- ${p}`).join('\n')}`
}

/**
 * 给团队工具加项目经理模式的闸门。只改 `team_hire` 和 `team_send`，其余原样返回。
 * 被拒时抛错：模型看到的是一次失败的工具调用和原因，和别的工具报错一个样。
 */
export function gatePmTeamTools(
  tools: UnrealAgentTool<never>[],
  stateDir: string
): UnrealAgentTool<never>[] {
  return tools.map((tool) => {
    if (tool.name === 'team_hire') {
      return {
        ...tool,
        execute: (async (...args: ExecuteArgs) => {
          const why = blockedBeforeStart(await readPmContract(stateDir))
          if (why) throw new Error(why)
          return tool.execute(...args)
        }) as UnrealAgentTool<never>['execute']
      }
    }
    if (tool.name === 'team_send') {
      return {
        ...tool,
        parameters: withStageParameter(tool.parameters) as UnrealAgentTool<never>['parameters'],
        execute: (async (...args: ExecuteArgs) => {
          const params = { ...(args[1] as Record<string, unknown>) }
          const stage = Number(params.stage)
          const contract = await readPmContract(stateDir)
          const why = Number.isInteger(stage)
            ? blockedStage(contract, stage)
            : '派活要给 stage：这件活属于确认单上的哪个阶段'
          if (why) throw new Error(why)
          delete params.stage
          if (typeof params.message === 'string') {
            params.message = withProtectedPaths(params.message, effectiveBrief(contract))
          }
          const next = [...args] as ExecuteArgs
          next[1] = params as ExecuteArgs[1]
          return tool.execute(...next)
        }) as UnrealAgentTool<never>['execute']
      }
    }
    return tool
  })
}

/**
 * 交付闸要不要放项目经理收尾：在等甲方（确认单、签字点、签收）时，停下来是对的，
 * 不该被「还没过验收」推着转。
 */
export function pmWaitingOnClient(contract: PmContract): boolean {
  if (pendingBrief(contract) && !effectiveBrief(contract)) return true
  const brief = effectiveBrief(contract)
  if (!brief) return true
  if (brief.decisions.some((d) => !d.answer)) return true
  for (const stage of brief.stages) {
    const report = latestReportFor(contract, stage.index)
    if (stage.signoff && report && !report.final && report.status === 'open') return true
  }
  const final = contract.reports.findLast((r) => r.final)
  return final?.status === 'open' || final?.status === 'signedOff'
}

/** 验收员要逐条核对的承诺。没有生效的确认单给 undefined */
export function acceptanceCommitments(contract: PmContract): string[] | undefined {
  return effectiveBrief(contract)?.commitments
}
