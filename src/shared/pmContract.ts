/**
 * 项目经理模式（`/pm`）的「合同」：确认单的各个版本、甲方的回答、阶段成果。
 *
 * 设计稿：UEBox docs/项目经理模式设计-2026-11-22.md。主进程拿它开闸（确认前不许招人派活、
 * 待决定事项卡住受影响的阶段、签字点卡住后面的阶段），界面拿它画卡片和「待你确认」。
 * 两边读的是同一份数据，所以类型和判断都放在这里。
 *
 * 落盘在 `<会话>.team/pm.json`，读写见 `core/team/pmContract.ts`。
 */

export interface PmDecision {
  /** `d1`、`d2`……同一份确认单里唯一 */
  id: string
  question: string
  options: string[]
  /** 推荐项在 `options` 里的下标。没有推荐就不给 */
  recommended?: number
  /** 这个决定影响哪几个阶段（从 1 数）。没回答之前，这些阶段的活不许派出去 */
  affectsStages: number[]
  /** 甲方的回答（选项原文或甲方自己写的话） */
  answer?: string
  answeredAt?: number
}

export interface PmStage {
  /** 从 1 数 */
  index: number
  title: string
  /** 这个阶段交出什么：能玩到什么、能检查什么 */
  deliverable: string
  /** 签字点：做完要等甲方确认，后面的阶段才能开工 */
  signoff: boolean
}

export type PmBriefStatus = 'pending' | 'confirmed' | 'superseded'

export interface PmBrief {
  version: number
  createdAt: number
  status: PmBriefStatus
  confirmedAt?: number
  /** 卡片标题：一句话说做什么（「新建 Godot 4 工程 ClickRush」）。旧数据没有 */
  title?: string
  /** 工程的绝对路径；新建的写打算建在哪。旧数据里可能是一句描述 */
  project?: string
  /** 新建工程：甲方可以在卡片上改位置 */
  newProject?: boolean
  /** 这份确认单从哪儿整理来的：用户原话、用户给的文档路径 */
  sources: string[]
  /** 验收标准：每条都能当场判定过没过，验收员逐条核对。甲方确认时可以改 */
  commitments: string[]
  /** 不做 */
  outOfScope: string[]
  /** 不碰：受保护的资产路径或系统，随派活单发给每个队员 */
  protectedPaths: string[]
  stages: PmStage[]
  /**
   * 旧版的「我的理解」。2026-11-27 起不再出：默认做法写进对应那条验收标准，
   * 要甲方选的进 `decisions`。只为读旧的 pm.json 留着
   */
  assumptions?: string[]
  decisions: PmDecision[]
  /** 第 2 版起：相对上一版改了什么 */
  changes: string[]
  /** 第 2 版起：这次改动影响哪几个阶段。新版确认前，这些阶段的活不许派出去 */
  changeAffectsStages: number[]
}

export type PmReportStatus = 'open' | 'seen' | 'confirmed' | 'signedOff' | 'reworkRequested'

export interface PmReport {
  id: string
  stage: number
  /** 最后一份：交付，带签收 */
  final: boolean
  createdAt: number
  status: PmReportStatus
  respondedAt?: number
  /** 已完成 */
  done: string[]
  /** 怎么试玩、在哪看 */
  howToCheck: string
  knownIssues: string[]
  /** 本阶段的决定：只列影响试玩或之后修改的 */
  decisions: string[]
  /** 录屏、截图、报告文件的路径 */
  evidence: string[]
  /** 交付时对照确认单：每条承诺的结论和证据 */
  checklist: Array<{ item: string; ok: boolean; evidence: string }>
}

/** 甲方在卡片上点的按钮（`agent-v3:pm-respond`） */
export type PmResponse =
  | {
      kind: 'confirmBrief'
      version: number
      /** 卡片上选的答案，按决定的 id。和确认一起记，一次点击一次写入 */
      answers?: Record<string, string>
      /** 甲方改过的验收标准：整份替换 */
      commitments?: string[]
      /** 甲方改过的工程位置（只有新建工程能改） */
      project?: string
    }
  | { kind: 'answer'; version: number; decisionId: string; answer: string }
  | {
      kind: 'report'
      reportId: string
      response: Extract<PmReportStatus, 'seen' | 'confirmed' | 'signedOff' | 'reworkRequested'>
    }

export interface PmContract {
  briefs: PmBrief[]
  reports: PmReport[]
}

export const EMPTY_PM_CONTRACT: PmContract = { briefs: [], reports: [] }

/** 最新一版没作废的确认单 */
export function latestBrief(contract: PmContract): PmBrief | undefined {
  return contract.briefs.findLast((brief) => brief.status !== 'superseded')
}

/** 正在生效的确认单：最近一份确认过的 */
export function effectiveBrief(contract: PmContract): PmBrief | undefined {
  return contract.briefs.findLast((brief) => brief.status === 'confirmed')
}

/** 等甲方确认的新版本（第 1 版也算） */
export function pendingBrief(contract: PmContract): PmBrief | undefined {
  const latest = latestBrief(contract)
  return latest?.status === 'pending' ? latest : undefined
}

/** 某个阶段最近一份成果 */
export function latestReportFor(contract: PmContract, stage: number): PmReport | undefined {
  return contract.reports.findLast((report) => report.stage === stage)
}

/** 签字点：成果交了且甲方确认过 */
function stageSignedOff(contract: PmContract, stage: number): boolean {
  const report = latestReportFor(contract, stage)
  return report?.status === 'confirmed' || report?.status === 'signedOff'
}

/**
 * 能不能招人、派活（不论哪个阶段）。确认单从没确认过就不行。
 * 返回 null = 可以；否则是给项目经理看的原因。
 */
export function blockedBeforeStart(contract: PmContract): string | null {
  if (effectiveBrief(contract)) return null
  const pending = pendingBrief(contract)
  return pending
    ? `确认单第 ${pending.version} 版还没确认，确认前不能招人、派活。结束这一轮，等用户确认。`
    : '还没有确认单。先读用户的原文和引用的文档，用 pm_brief 出一份确认单，等用户确认后再招人、派活。'
}

/**
 * 能不能派这个阶段的活。返回 null = 可以；否则是原因（写给项目经理，也会出现在派活失败的回执里）。
 *
 * 三道：
 * - 确认单确认过；
 * - 影响这个阶段的决定都有了回答，等确认的新版本没有改到这个阶段；
 * - 前面的签字点甲方都确认过。
 */
export function blockedStage(contract: PmContract, stage: number): string | null {
  const start = blockedBeforeStart(contract)
  if (start) return start
  const brief = effectiveBrief(contract)!
  if (!brief.stages.some((s) => s.index === stage)) {
    const list = brief.stages.map((s) => `${s.index}「${s.title}」`).join('、')
    return `确认单第 ${brief.version} 版里没有阶段 ${stage}。现有阶段：${list}。`
  }
  const open = brief.decisions.filter((d) => !d.answer && d.affectsStages.includes(stage))
  if (open.length > 0) {
    return `阶段 ${stage} 依赖还没回答的决定：${open.map((d) => `「${d.question}」`).join('、')}。先派不受影响的阶段，或者结束这一轮等用户回答。`
  }
  const pending = pendingBrief(contract)
  if (pending && pending.changeAffectsStages.includes(stage)) {
    return `确认单第 ${pending.version} 版改到了阶段 ${stage}，还没确认。先派不受影响的阶段，或者结束这一轮等用户确认。`
  }
  const waiting = brief.stages.filter(
    (s) => s.signoff && s.index < stage && !stageSignedOff(contract, s.index)
  )
  if (waiting.length > 0) {
    const first = waiting[0]
    return `阶段 ${first.index}「${first.title}」是签字点，用户还没确认它的成果，阶段 ${stage} 不能开工。`
  }
  return null
}

export type PmWaitingKind = 'brief' | 'decision' | 'signoff' | 'delivery'

export interface PmWaitingItem {
  kind: PmWaitingKind
  /** 给界面「待你确认」那一行用的短标题 */
  title: string
  /** 卡住了几个阶段（决定、签字点） */
  blockedStages: number[]
}

/** 此刻在等甲方的事。界面画「待你确认」，交付闸据此放项目经理收尾 */
export function waitingOnClient(contract: PmContract): PmWaitingItem[] {
  const items: PmWaitingItem[] = []
  const pending = pendingBrief(contract)
  if (pending) {
    items.push({
      kind: 'brief',
      title: `确认单第 ${pending.version} 版`,
      blockedStages:
        pending.version === 1 ? pending.stages.map((s) => s.index) : pending.changeAffectsStages
    })
  }
  const brief = effectiveBrief(contract)
  if (brief) {
    for (const decision of brief.decisions) {
      if (decision.answer) continue
      items.push({
        kind: 'decision',
        title: decision.question,
        blockedStages: decision.affectsStages
      })
    }
    for (const stage of brief.stages) {
      const report = latestReportFor(contract, stage.index)
      if (!report || report.final) continue
      if (stage.signoff && report.status === 'open') {
        items.push({
          kind: 'signoff',
          title: `阶段 ${stage.index}「${stage.title}」`,
          blockedStages: brief.stages.filter((s) => s.index > stage.index).map((s) => s.index)
        })
      }
    }
  }
  const final = contract.reports.findLast((report) => report.final)
  if (final && final.status === 'open') {
    items.push({ kind: 'delivery', title: '交付', blockedStages: [] })
  }
  return items
}

/** 甲方签收过交付：这一单做完了 */
export function deliverySignedOff(contract: PmContract): boolean {
  return contract.reports.findLast((report) => report.final)?.status === 'signedOff'
}
