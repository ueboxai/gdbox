/**
 * 项目经理模式（`/pm`）输入框上方那块「待你确认」要画哪些卡片。
 *
 * 只画等甲方回应的东西：待确认的确认单、没回答的决定、没回应的阶段成果、没签收的交付。
 * 回应过的收起来，不占地方 —— 它们在对话里有记录。卡片常驻在输入框上方而不是插在对话里，
 * 是为了不被长对话冲走（设计稿 §2.5）。
 *
 * 设计稿：UEBox docs/项目经理模式设计-2026-11-22.md。
 */

import {
  effectiveBrief,
  latestReportFor,
  pendingBrief,
  type PmBrief,
  type PmContract,
  type PmDecision,
  type PmReport,
  type PmResponse,
  type PmStage
} from '@core/shared/pmContract'

export type PmDeskCard =
  | { kind: 'brief'; key: string; brief: PmBrief }
  | { kind: 'decision'; key: string; brief: PmBrief; decision: PmDecision }
  | { kind: 'report'; key: string; report: PmReport; stage: PmStage | undefined; signoff: boolean }
  | { kind: 'delivery'; key: string; report: PmReport; stage: PmStage | undefined }

const briefKey = (version: number): string => `brief-${version}`
const decisionKey = (version: number, id: string): string => `decision-${version}-${id}`
const reportKey = (id: string): string => `report-${id}`

/** 这个回应对应的是哪张卡片 */
export function respondedCardKey(response: PmResponse): string {
  if (response.kind === 'confirmBrief') return briefKey(response.version)
  if (response.kind === 'answer') return decisionKey(response.version, response.decisionId)
  return reportKey(response.reportId)
}

export function pmDeskCards(contract: PmContract): PmDeskCard[] {
  const cards: PmDeskCard[] = []
  const pending = pendingBrief(contract)
  if (pending) cards.push({ kind: 'brief', key: briefKey(pending.version), brief: pending })

  const brief = effectiveBrief(contract)
  // 待确认的新版里自带「需要你决定」，确认单卡片里一起答；这里只列生效那份里没答的
  if (brief) {
    for (const decision of brief.decisions) {
      if (decision.answer) continue
      cards.push({
        kind: 'decision',
        key: decisionKey(brief.version, decision.id),
        brief,
        decision
      })
    }
  }

  const stageOf = (index: number): PmStage | undefined =>
    (brief ?? pending)?.stages.find((s) => s.index === index)
  const stages = new Set(contract.reports.map((r) => r.stage))
  for (const index of [...stages].sort((a, b) => a - b)) {
    const report = latestReportFor(contract, index)
    if (!report || report.status !== 'open') continue
    const stage = stageOf(index)
    cards.push(
      report.final
        ? { kind: 'delivery', key: reportKey(report.id), report, stage }
        : {
            kind: 'report',
            key: reportKey(report.id),
            report,
            stage,
            signoff: stage?.signoff ?? false
          }
    )
  }
  return cards
}

/** 卡片上的选项：推荐项排第一 */
export function orderedOptions(
  decision: PmDecision
): Array<{ text: string; recommended: boolean }> {
  const options = decision.options.map((text, index) => ({
    text,
    recommended: index === decision.recommended
  }))
  return [...options.filter((o) => o.recommended), ...options.filter((o) => !o.recommended)]
}
