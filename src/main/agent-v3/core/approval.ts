/**
 * 工具审批门。
 *
 * 取代 V2 的 `SensitiveToolWrapper`：那是在工具外面再包一层 `tool()`，
 * 拦截逻辑和工具定义混在一起；这里用 pi 的 `beforeToolCall` 钩子，
 * 审批策略与工具实现彻底分开。
 *
 * 审批期间 agent 阻塞但**不中断** —— 用户可以同时 `steer()` 插话改方向。
 */

import type { BeforeToolCallContext, BeforeToolCallResult } from '@earendil-works/pi-agent-core'

import { effectiveRisk, type ToolRisk, type UnrealAgentTool } from '../tools/defineTool'

/** 用户对一次审批的回应 */
export type ApprovalVerdict =
  | 'approve'
  /** 批准，并且这条内核 session 里该工具不再询问 */
  | 'always'
  /** 批准，并且以后所有对话里该工具都不再询问（存进应用设置，见 `ApprovalDeps.persistent`） */
  | 'forever'
  | 'reject'

export type ApprovalMode =
  /** 每个非只读操作都问 */
  | 'ask'
  /** 可撤销的改动自动放行，不可逆的仍然问 */
  | 'auto-edit'
  /** 全部放行。危险，只在用户明确选择后启用 */
  | 'yolo'

export interface ApprovalRequest {
  sessionId: string
  toolCallId: string
  toolName: string
  namespace: string
  risk: ToolRisk
  args: unknown
  /**
   * 界面上要不要给「本对话内都允许」这个按钮。
   *
   * 逐次审批的工具（浏览器打开网址、往网页里输入）为 false —— 它们每次的
   * 参数都不一样，而参数本身就是风险，批准一次不能代表批准下一次。
   */
  allowAlways: boolean
  /**
   * 界面上要不要给「以后都允许」。
   *
   * 比 `allowAlways` 多两个条件：宿主接了持久名单；这次调用的实际风险就是工具声明的
   * 风险。名单按工具名记、覆盖的是声明的最坏情况 —— 在一次被参数降了级的调用上
   * （不带 force 的打开关卡）点「以后都允许」，不能顺带放过以后带 force 的那次。
   */
  allowForever: boolean
  /** 按对象审批时的对象（见 `ToolMeta.approvalScope`）。界面据此改说「允许操作「X」？」 */
  scope?: ApprovalScope
}

/**
 * 按对象而不是按工具审批。
 *
 * 操作电脑的十来个工具碰的是同一个程序：用户要回答的是「让它动 Photoshop 吗」，
 * 不是「让它调 computer_click 吗」。`key` 是记名单用的（本对话内 / 以后都允许），
 * 同一个对象下的所有工具共用；`label` 给人看。
 */
export interface ApprovalScope {
  key: string
  label: string
  /** 截图和控件文字发往哪里，审批卡片照写 */
  recipient?: string
}

/**
 * 跨对话的「以后都允许」名单（存在应用设置里，用户在偏好设置里能看到、能移除）。
 *
 * 由宿主注入而不是在这里 import 设置管理器：那个模块会把 services 一路拉进来，
 * 工具注册表和测试都不该背这条依赖（见 AGENTS.md「已知陷阱」）。
 */
export interface PersistentAllowList {
  has: (toolName: string) => boolean
  add: (toolName: string) => void
}

export interface ApprovalDeps {
  sessionId: string
  /**
   * 审批档位。给函数则**每次调用现读**。
   *
   * 这一点是有代价换来的：原来这里存的是个定值，于是档位在这一轮开始时
   * 就写死了 —— 用户被确认框拦住、去把档位调松，本轮一个框都不会少弹，
   * 要等下一条消息才算数。而他恰恰是在被拦住的那一刻才去调的。
   */
  mode: ApprovalMode | (() => ApprovalMode)
  /** 实时只读约束，优先于审批档位和已经记住的授权。 */
  isReadOnly?: () => boolean
  /**
   * 这条内核 session 里已被「始终允许」的工具。
   *
   * 由宿主传入才能跨轮保留 —— 审批门随 agent 创建，而 agent 每条消息重建
   * 一次。省略时退化成只在这一个 agent 实例内有效，那样按钮上写着
   * 「本对话内都允许」，实际只管到这一轮结束。
   */
  alwaysAllowed?: Set<string>
  /**
   * 「以后都允许」的持久名单。每次调用现读，用户在设置里移除立刻算数。
   *
   * 不覆盖两种情况：逐次审批的工具（`requiresExplicitApproval`）、只读对话。
   */
  persistent?: PersistentAllowList
  /** 按 name 查工具元数据。注册表提供 */
  lookup: (toolName: string) => UnrealAgentTool<never> | undefined
  /** 向用户发起审批。实现在 host 层（IPC 往返） */
  request: (req: ApprovalRequest, signal?: AbortSignal) => Promise<ApprovalVerdict>
  /**
   * 有没有人能回答审批。子任务、无头跑没有：`request` 是个自动批准的替身。
   * hook 要求「这次必须问」时，没人能问就按拒绝处理。省略视为有人
   */
  canAsk?: boolean
}

/**
 * hook 对这次调用的审批意见（见 `capabilities/hooks`）。
 *
 * - `allow`：不弹确认，不管哪一档。只读会话照样拦 —— 只读是用户为这次对话选的模式
 * - `ask`：一定弹确认，「全部放行」档也弹，名单里记过的也弹
 */
export interface HookApprovalOpinion {
  decision: 'allow' | 'ask'
  reason?: string
}

/** 判断这次调用是否需要问用户 */
export function needsApproval(
  risk: ToolRisk,
  mode: ApprovalMode,
  requiresExplicitApproval = false,
  persistentlyAllowed = false
): boolean {
  // 用户明确选择完全访问后，浏览器交互也无需逐次审批。
  if (mode === 'yolo') return false
  // 其他档位仍逐次确认，不能用「本对话内都允许」或「以后都允许」代替。
  if (requiresExplicitApproval) return true
  // 用户点过「以后都允许」的工具，任何档位都不再问
  if (persistentlyAllowed) return false
  // 只读操作永远不问
  if (risk === 'safe') return false
  // 不可逆操作在 auto-edit 下仍然要问 —— 这正是 auto-edit 与 yolo 的区别
  if (risk === 'destructive') return true
  // 可撤销的改动：ask 问，auto-edit 放行
  return mode === 'ask'
}

/**
 * 构造 `beforeToolCall` 钩子。
 *
 * 契约：不能抛异常，但无法完成审批时必须阻止这次调用。
 * 审批链路故障不代表用户同意，模型应收到明确原因以便换路或稍后重试。
 */
export function createApprovalGate(deps: ApprovalDeps) {
  // 这条内核 session 里已被「始终允许」的工具。宿主没给就自己开一个（见 ApprovalDeps）
  const alwaysAllowed = deps.alwaysAllowed ?? new Set<string>()
  const currentMode = (): ApprovalMode =>
    typeof deps.mode === 'function' ? deps.mode() : deps.mode
  const persistentHas = (toolName: string): boolean => {
    try {
      return deps.persistent?.has(toolName) === true
    } catch {
      return false
    }
  }

  /**
   * 按对象审批：档位不是「完全访问」时，每个对象在这条对话里第一次被碰就问一次，
   * 不分读写 —— 看一眼也会把截图发出去，用户该在第一张图发出前知道发给谁。
   * 「以后都允许」连同接收方一起记：换了模型服务商，下次重新问。
   */
  async function askForScope(
    ctx: BeforeToolCallContext,
    tool: UnrealAgentTool<never>,
    scope: ApprovalScope,
    readOnlyBlock: () => BeforeToolCallResult | undefined,
    signal?: AbortSignal
  ): Promise<BeforeToolCallResult | undefined> {
    if (currentMode() === 'yolo') return undefined
    const foreverKey = scope.recipient ? `${scope.key}@${scope.recipient}` : scope.key
    if (alwaysAllowed.has(scope.key) || persistentHas(foreverKey)) return undefined

    const allowForever = deps.persistent !== undefined
    const verdict = await deps.request(
      {
        sessionId: deps.sessionId,
        toolCallId: ctx.toolCall.id,
        toolName: ctx.toolCall.name,
        namespace: tool.unrealBox.namespace,
        risk: effectiveRisk(tool.unrealBox, ctx.args),
        args: ctx.args,
        allowAlways: true,
        allowForever,
        scope
      },
      signal
    )

    const blockedAfterApproval = readOnlyBlock()
    if (blockedAfterApproval) return blockedAfterApproval
    if (signal?.aborted) return { block: true, reason: 'Tool execution was cancelled.' }

    if (verdict === 'forever' && allowForever) {
      try {
        deps.persistent?.add(foreverKey)
      } catch {
        alwaysAllowed.add(scope.key)
      }
      return undefined
    }
    if (verdict === 'always' || verdict === 'forever') {
      alwaysAllowed.add(scope.key)
      return undefined
    }
    if (verdict === 'approve') return undefined
    return {
      block: true,
      reason:
        `用户不允许操作「${scope.label}」。这一轮不要再碰这个程序。` +
        '请询问用户希望怎么做，或者换一种不需要它的方案。' +
        '如果用户之后明确再要求操作它，可以重新调用，届时会再次请他批准。'
    }
  }

  /** hook 要求必须问：跳过档位和名单，问一次只管这一次 */
  async function askBecauseHook(
    ctx: BeforeToolCallContext,
    tool: UnrealAgentTool<never> | undefined,
    risk: ToolRisk,
    opinion: HookApprovalOpinion,
    readOnlyBlock: () => BeforeToolCallResult | undefined,
    signal?: AbortSignal
  ): Promise<BeforeToolCallResult | undefined> {
    if (deps.canAsk === false) {
      return {
        block: true,
        reason:
          `hook 要求这次 ${ctx.toolCall.name} 先经用户确认，但这里没有人能确认，已拦下。` +
          (opinion.reason ? `原因：${opinion.reason}` : '')
      }
    }
    const scope = tool?.unrealBox.approvalScope
      ? await tool.unrealBox.approvalScope(ctx.args)
      : undefined
    const verdict = await deps.request(
      {
        sessionId: deps.sessionId,
        toolCallId: ctx.toolCall.id,
        toolName: ctx.toolCall.name,
        namespace: tool?.unrealBox.namespace ?? 'unknown',
        risk,
        args: ctx.args,
        allowAlways: false,
        allowForever: false,
        ...(scope ? { scope } : {})
      },
      signal
    )
    const blockedAfterApproval = readOnlyBlock()
    if (blockedAfterApproval) return blockedAfterApproval
    if (signal?.aborted) return { block: true, reason: 'Tool execution was cancelled.' }
    if (verdict !== 'reject') return undefined
    return {
      block: true,
      reason:
        `用户拒绝执行 ${ctx.toolCall.name}。这一轮不要自行重试这个操作。` +
        '请询问用户希望怎么做，或者换一种不需要该操作的方案。'
    }
  }

  return async (
    ctx: BeforeToolCallContext,
    signal?: AbortSignal,
    hook?: HookApprovalOpinion
  ): Promise<BeforeToolCallResult | undefined> => {
    try {
      const toolName = ctx.toolCall.name
      const tool = deps.lookup(toolName)
      const explicit = tool?.unrealBox.requiresExplicitApproval === true
      const declaredRisk: ToolRisk = tool?.unrealBox.risk ?? 'destructive'
      // 按这次的参数算实际风险（dry_run 之类降成 safe）。「本对话内都允许」按实际
      // 风险分开记：在预演上点的允许只对预演有效，真正的那次照样问。
      // 只降不升（见 effectiveRisk）：工具名这条记录覆盖的是声明的最坏情况
      const risk: ToolRisk = effectiveRisk(tool?.unrealBox, ctx.args)
      const allowKey = risk === declaredRisk ? toolName : `${toolName}#${risk}`
      const readOnlyBlock = (): BeforeToolCallResult | undefined =>
        deps.isReadOnly?.() && risk !== 'safe'
          ? { block: true, reason: 'This conversation is read-only. Do not perform changes.' }
          : undefined
      const blocked = readOnlyBlock()
      if (blocked) return blocked

      if (hook?.decision === 'allow') return undefined
      if (hook?.decision === 'ask') {
        return await askBecauseHook(ctx, tool, risk, hook, readOnlyBlock, signal)
      }

      const scope = tool?.unrealBox.approvalScope
        ? await tool.unrealBox.approvalScope(ctx.args)
        : undefined
      if (scope) return await askForScope(ctx, tool!, scope, readOnlyBlock, signal)

      // 先判逐次审批，再看「本对话内都允许」的名单 —— 顺序反了的话，
      // 一个曾经被记住的工具名就能永久跳过审批。
      if (!explicit && (alwaysAllowed.has(toolName) || alwaysAllowed.has(allowKey))) {
        return undefined
      }

      // 查不到元数据的工具（例如以后接进来的 MCP 工具还没登记）按最危险处理。
      // 第三方来源的工具不可信，宁可多问一次。
      // 持久名单读坏了（设置文件出错）按没在名单里算：多问一次，不能因此放行
      if (!needsApproval(risk, currentMode(), explicit, !explicit && persistentHas(toolName))) {
        return undefined
      }
      const allowForever = !explicit && risk === declaredRisk && deps.persistent !== undefined

      const verdict = await deps.request(
        {
          sessionId: deps.sessionId,
          toolCallId: ctx.toolCall.id,
          toolName,
          namespace: tool?.unrealBox.namespace ?? 'unknown',
          risk,
          args: ctx.args,
          allowAlways: !explicit,
          allowForever
        },
        signal
      )

      // 等待审批期间用户可能切到只读；旧确认框的批准不能覆盖新约束。
      const blockedAfterApproval = readOnlyBlock()
      if (blockedAfterApproval) return blockedAfterApproval
      if (signal?.aborted) return { block: true, reason: 'Tool execution was cancelled.' }

      if (verdict === 'forever' && allowForever) {
        try {
          deps.persistent?.add(toolName)
        } catch {
          // 没存进设置（写盘失败）：这一次用户已经批了，退成本对话内允许
          alwaysAllowed.add(allowKey)
        }
        return undefined
      }
      // 不给「以后都允许」的那次收到了 forever（旧界面、语音）：退成本对话内允许
      if (verdict === 'always' || verdict === 'forever') {
        // 逐次审批的工具即使收到 always 也只按这一次批准处理 ——
        // 界面已经隐藏了那个按钮，但主进程不能依赖界面来守这条规则
        if (!explicit) alwaysAllowed.add(allowKey)
        return undefined
      }
      if (verdict === 'approve') return undefined

      return {
        block: true,
        // 这段文字会作为 tool result 交给模型，所以要写成「对模型的指示」
        // 而不是「对用户的提示」—— 否则模型会原样重试。
        // 「这一轮」三个字不能省：写成永久禁令，用户之后亲口再要，模型也不敢调了。
        reason:
          `用户拒绝执行 ${toolName}。这一轮不要自行重试这个操作。` +
          '请询问用户希望怎么做，或者换一种不需要该操作的方案。' +
          '如果用户之后明确再要求做这件事，可以重新调用，届时会再次请他批准。'
      }
    } catch {
      return { block: true, reason: 'Approval unavailable; tool execution was blocked.' }
    }
  }
}
