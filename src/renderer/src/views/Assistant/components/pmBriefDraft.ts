/**
 * 项目经理模式：甲方在点「开工」之前对确认单做的改动 —— 选的答案、改过的验收标准、换过的工程位置。
 *
 * 输入框上方的卡片和右侧面板里的确认单是两个组件，改的是同一份草稿，所以放在模块级。
 * 按「会话 + 版本」分开：新版本到了，旧版本的草稿自然作废。点「开工」时一次交给主进程
 * （`confirmBrief` 带上 answers / commitments / project），不逐条写盘。
 */

import { reactive, ref } from 'vue'

import type { PmBrief, PmDecision } from '@core/shared/pmContract'

export interface PmBriefDraft {
  /** 决定 id → 选的选项。没选过的按推荐项算 */
  answers: Record<string, string>
  /** 决定 id → 自己写的回答。写了字就盖过选项 */
  custom: Record<string, string>
  /** 改过才有：整份验收标准 */
  commitments?: string[]
  /** 换过才有：新的工程路径 */
  project?: string
}

const drafts = reactive(new Map<string, PmBriefDraft>())
const EMPTY: Readonly<PmBriefDraft> = Object.freeze({
  answers: Object.freeze({}),
  custom: Object.freeze({})
})

const keyOf = (sessionId: string, brief: PmBrief): string => `${sessionId}:${brief.version}`

/** 读：没改过给一份空的，不往表里写（渲染里调用，不能顺手改响应式数据） */
export function readPmBriefDraft(sessionId: string, brief: PmBrief): Readonly<PmBriefDraft> {
  return drafts.get(keyOf(sessionId, brief)) ?? EMPTY
}

/** 写：拿到可以改的那份，没有就建 */
export function editPmBriefDraft(sessionId: string, brief: PmBrief): PmBriefDraft {
  const key = keyOf(sessionId, brief)
  if (!drafts.has(key)) drafts.set(key, { answers: {}, custom: {} })
  return drafts.get(key)!
}

export function clearPmBriefDraft(sessionId: string, brief: PmBrief): void {
  drafts.delete(keyOf(sessionId, brief))
}

/** 这个决定此刻的回答：自己写的，其次选过的，再次推荐项，都没有就是没选 */
export function pickedOption(draft: PmBriefDraft, decision: PmDecision): string | undefined {
  if (decision.answer) return decision.answer
  return (
    (draft.custom[decision.id]?.trim() || undefined) ??
    draft.answers[decision.id] ??
    (decision.recommended !== undefined ? decision.options[decision.recommended] : undefined)
  )
}

/**
 * 卡片上点了「验收标准 N 条」：右侧面板打开后滚到确认单。
 * 面板之前可能被往下滚过，光打开页签不一定看得到它
 */
export const pmBriefFocus = ref(0)

/** 当前生效的验收标准：改过的用改过的 */
export function draftCommitments(draft: PmBriefDraft, brief: PmBrief): string[] {
  return draft.commitments ?? brief.commitments
}

/** 改了几处：删掉的 + 新加或改写的。顺序变了不算 */
export function commitmentEdits(draft: PmBriefDraft, brief: PmBrief): number {
  if (!draft.commitments) return 0
  const before = new Set(brief.commitments)
  const after = new Set(draft.commitments.map((line) => line.trim()).filter(Boolean))
  let edits = 0
  for (const line of before) if (!after.has(line)) edits++
  for (const line of after) if (!before.has(line)) edits++
  return edits
}

/** 每个决定都有了选项，才能开工 */
export function allDecided(draft: PmBriefDraft, brief: PmBrief): boolean {
  return brief.decisions.every((d) => pickedOption(draft, d) !== undefined)
}

/** 卡片标题。旧数据没有 title，退回「需求确认单」 */
export function briefTitle(brief: PmBrief): string | undefined {
  return brief.title?.trim() || undefined
}

/** 路径换个父目录，保留工程文件夹名 */
export function moveProjectPath(current: string, parent: string): string {
  const name = current.split(/[\\/]/).filter(Boolean).pop() ?? ''
  const sep = parent.includes('\\') ? '\\' : '/'
  const base = parent.replace(/[\\/]+$/, '')
  return name ? `${base}${sep}${name}` : base
}
