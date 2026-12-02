/**
 * `box_plan` —— 在对话里替用户连接 Box Plan、导入模型。
 *
 * 设置页能做的这几步，用户也可以直接让 agent 做（「帮我配好 Box Plan」）。
 * 走的是设置页同一套逻辑（`ai/creatorPlan/service.ts`），落盘规则不会两边不一致。
 *
 * 唯一做不到的一步是账户授权：`connect` 打开浏览器，登录和「允许」由用户自己点，
 * 工具在这里等，用户点完才往下走。
 *
 * - `status`：连没连、套餐状态。只读
 * - `connect`：设备授权。已经连着就直接回状态
 * - `import`：把套餐的模型按导入预览的默认勾选接到各角色上（用户自己配过的角色不动），
 *   不动对象存储。导入后从下一轮对话起生效
 */

import { z } from 'zod'

import type { ModelRole } from '../../../../shared/aiProvider'
import {
  planHasQuota,
  type CreatorPlanPreview,
  type CreatorPlanState
} from '../../../../shared/creatorPlan'
import { defineTool, type ToolRisk, type UnrealAgentTool } from '../defineTool'

const input = z.object({
  action: z
    .enum(['status', 'connect', 'import'])
    .describe(
      'status=查看连接和套餐状态；connect=连接 Box Plan（打开浏览器，用户登录并允许）；' +
        'import=把套餐模型接到各角色（不动用户自己配过的角色）'
    )
})

type Input = z.infer<typeof input>

export interface BoxPlanResult {
  action: Input['action']
  connected: boolean
  importedRoles?: ModelRole[]
}

/** 导入预览里默认勾上的角色：没绑过的、本来就由套餐管着的；用户手动配过的不勾 */
export function defaultImportRoles(previewData: CreatorPlanPreview): ModelRole[] {
  return previewData.changes.filter((change) => change.defaultSelected).map((change) => change.role)
}

export function describePlanState(state: CreatorPlanState): string {
  if (!state.connected) return 'Box Plan 未连接。'
  const summary = state.summary
  const parts = ['Box Plan 已连接']
  if (summary?.tierName) parts.push(`套餐 ${summary.tierName}`)
  if (summary?.status) parts.push(`状态 ${summary.status}`)
  if (summary?.currentPeriodEnd) parts.push(`本期到 ${summary.currentPeriodEnd}`)
  if (state.error) parts.push(`问题：${state.error}`)
  parts.push(
    state.managedRoles.length
      ? `由套餐接管的角色：${state.managedRoles.join('、')}`
      : '还没有角色用套餐的模型（可以 import）'
  )
  return `${parts.join('，')}。`
}

const PLAN_ERRORS: Record<string, string> = {
  unauthorized: 'Box Plan 授权已失效，先 connect',
  not_connected: 'Box Plan 还没连接，先 connect',
  network: '连不上 Box Plan 服务'
}

export function createBoxPlanTool(): UnrealAgentTool<BoxPlanResult> {
  return defineTool<typeof input, BoxPlanResult>({
    name: 'box_plan',
    namespace: 'box',
    // 最坏情况；status 只读，见 riskFor
    risk: 'mutating',
    riskFor: (args): ToolRisk => ((args as Input).action === 'status' ? 'safe' : 'mutating'),
    concurrency: 'sequential',
    description:
      '替用户连接 Box Plan（盒子的模型订阅）、把套餐模型导入到各角色。' +
      '用户说「帮我配好 Box Plan」时用，按 status → connect → import 的顺序走，已经做过的步骤跳过。' +
      'connect 会打开浏览器，登录和「允许」只能由用户自己点：调用前告诉用户。' +
      'import 不动用户自己配过的角色，从下一轮对话起生效。',
    input,
    execute: async (args, ctx) => {
      const service = await import('../../../ai/creatorPlan/service')

      if (args.action === 'status') {
        const state = await service.planStateNow()
        return {
          text: describePlanState(state),
          details: { action: 'status', connected: state.connected }
        }
      }

      if (args.action === 'connect') {
        const before = await service.planStateNow()
        if (before.connected && before.error !== 'unauthorized') {
          return {
            text: `已经连着，不用再连。${describePlanState(before)}`,
            details: { action: 'connect', connected: true }
          }
        }
        let connectedPreview: CreatorPlanPreview
        try {
          connectedPreview = await service.connectPlan({
            signal: ctx.signal,
            onPrompt: (prompt) =>
              ctx.report({
                text: `已打开浏览器：请登录 Box Plan，核对确认码 ${prompt.userCode} 后点「允许」`
              })
          })
        } catch (error) {
          const failed = service.failResult(error)
          throw new Error(
            failed.code === 'denied'
              ? '用户在浏览器里拒绝了授权'
              : failed.code === 'expired'
                ? '确认码过期了，用户没有在时限内点「允许」。可以再 connect 一次'
                : `连接失败：${failed.error}`
          )
        }
        if (!planHasQuota(connectedPreview.summary.status)) {
          // 没有订阅就没有能接的模型：直接保存连接，不然重启就没了，远程控制的外网中转也用不上
          if (!defaultImportRoles(connectedPreview).length) await service.applyPlanRoles([])
          return {
            text: '已连接 Box Plan。这个账号没有生效的订阅，没有把模型接到角色上。',
            details: { action: 'connect', connected: true }
          }
        }
        return {
          text: '已连接 Box Plan。还没有把模型接到任何角色：用 import 接上。',
          details: { action: 'connect', connected: true }
        }
      }

      // import
      const previewData = await service.previewPlan().catch((error: unknown) => {
        const failed = service.failResult(error)
        throw new Error(PLAN_ERRORS[failed.code] ?? `拉不到套餐清单：${failed.error}`)
      })
      const roles = defaultImportRoles(previewData)
      if (!roles.length && !planHasQuota(previewData.summary.status)) {
        // 刚授权还没保存的连接也落盘，不然重启就没了
        await service.applyPlanRoles([])
        return {
          text: '这个账号没有生效的订阅，没有把模型接到角色上。连接已保存。',
          details: { action: 'import', connected: true, importedRoles: [] }
        }
      }
      if (!roles.length) {
        return {
          text: '没有可以接管的角色：每个角色都是用户自己配的模型，按规则不动。需要的话让用户在设置 → 模型 → Box Plan 里手动勾选。',
          details: { action: 'import', connected: true, importedRoles: [] }
        }
      }
      const state = await service.applyPlanRoles(roles)
      const kept = previewData.changes.filter((change) => !change.defaultSelected)
      return {
        text:
          `已把 Box Plan 的模型接到 ${roles.length} 个角色：${roles.join('、')}。从下一轮对话起生效。` +
          (kept.length
            ? `\n用户自己配过的 ${kept.length} 个角色没动：${kept.map((c) => c.role).join('、')}。`
            : ''),
        details: {
          action: 'import',
          connected: state.connected,
          importedRoles: roles
        }
      }
    }
  })
}
