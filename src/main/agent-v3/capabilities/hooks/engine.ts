/**
 * Hook 引擎：找出这一刻该跑哪些 hook、并行跑、按协议解析结果、合并决定。
 *
 * 协议兼容 Claude Code hooks 的一个子集（字段名、退出码、`hookSpecificOutput`），
 * 盒子自己加的输入字段是 `run_id`、`batch_id`、`assistant_text`、`agent_id` / `agent_type`
 * 和 `failClosed`（`affected_paths` 见 `affectedPaths.ts`）。输入输出的完整写法见随包技能
 * `resources/skills/hooks/SKILL.md`。
 *
 * 这里不碰 Electron、不碰 agent：路径、信任、起进程都由宿主注入，
 * 单测可以只换 runner 把每条协议分支跑一遍。
 */

import type { HookCommand, HookConfig, HookEvent, HookOrigin } from './config'
import { personalHooksPath, projectHooksPath } from './config'
import type { HookRunner, HookRunResult } from './runner'

/** 补给 agent 的一段话最多多长。hook 打了一大段日志不该把上下文灌满 */
export const HOOK_CONTEXT_LIMIT = 10_000

/** 交给 hook 的工具结果最多多长 */
export const HOOK_RESPONSE_LIMIT = 20_000

/** 盒子的审批档位 → Claude Code 的 `permission_mode` 名，脚本可以照它的文档判断 */
export type HookPermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan'

export type HookTrust = 'trusted' | 'denied' | undefined

/** 时间线上一行要显示的事：哪个 hook 对哪个工具做了什么 */
export interface HookActivity {
  event: HookEvent
  label: string
  origin: HookOrigin
  /** `continue`：Stop hook 不让这一轮结束 */
  kind: 'allow' | 'deny' | 'ask' | 'updated' | 'context' | 'continue' | 'error'
  toolName?: string
  toolUseId?: string
  /** 给人看的一句：拦下的原因、补的话、出错的原因 */
  detail?: string
}

export interface HookEngineDeps {
  sessionId: string
  /** `<userData>`：个人配置所在目录，也是个人 hook 的工作目录 */
  userDataDir: string
  /** 当前工程根。一轮里可能切工程，所以每次现取 */
  projectRoot: () => string | undefined
  /**
   * 这个工程的 hook 信任了没有。还没表过态时由宿主决定问不问（给它看要跑的命令）；
   * 问不了就回 undefined，工程 hook 不跑
   */
  trust: (projectRoot: string, hooks: readonly HookCommand[]) => Promise<HookTrust>
  permissionMode: () => HookPermissionMode
  /** 子任务、队员才有 */
  agent?: { id: string; type: 'task' | 'teammate' }
  readConfig: (path: string, origin: HookOrigin) => Promise<HookConfig>
  run: HookRunner
  /** 每件值得显示的事报一次 */
  onActivity?: (activity: HookActivity) => void
  baseEnv?: NodeJS.ProcessEnv
}

export interface ToolHookCall {
  toolName: string
  toolInput: unknown
  toolUseId: string
  runId: string
  batchId: string
  assistantText: string
  /**
   * 这次调用会动到的磁盘文件。只在有 `PreToolUse` hook 匹配时才算，
   * 算不出来回 undefined，输入里就不带这个字段
   */
  affectedPaths?: () => Promise<string[] | undefined>
  signal?: AbortSignal
}

export interface PreToolUseOutcome {
  decision?: 'allow' | 'deny' | 'ask'
  /** 拦下、强制确认时交给 agent / 审批卡片的原因 */
  reason?: string
  /** 替换整个参数对象 */
  updatedInput?: Record<string, unknown>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function clip(text: string, max: number): { text: string; truncated: boolean } {
  return text.length > max
    ? { text: text.slice(0, max), truncated: true }
    : { text, truncated: false }
}

/** 一条 hook 跑完的结果，按协议解读成盒子用得上的几样东西 */
interface HookReading {
  hook: HookCommand
  /** hook 自己出错（崩、超时、起不来、输出不合协议） */
  error?: string
  decision?: 'allow' | 'deny' | 'ask'
  reason?: string
  updatedInput?: Record<string, unknown>
  /** 要补给 agent 的话 */
  context?: string
  /**
   * 退出码 2 或 `decision: "block"` 的原因。各事件意思不同：
   * Pre 是拦下，UserPromptSubmit 是拦下这条消息，Stop 是不让结束，Post 是交给 agent 的话
   */
  block?: string
}

/** 标准输出可以是纯文本、纯文本当补话的事件（同 Claude Code） */
const TEXT_CONTEXT_EVENTS: ReadonlySet<HookEvent> = new Set(['SessionStart', 'UserPromptSubmit'])

/** 出错时的一句说明 */
function failureOf(result: HookRunResult, hook: HookCommand): string | undefined {
  if (result.spawnError) return `起不来：${result.spawnError}`
  if (result.timedOut) return `超过 ${Math.round(hook.timeoutMs / 1000)} 秒没结束，已终止`
  if (result.aborted) return '已停止'
  if (result.exitCode !== 0 && result.exitCode !== 2) {
    const tail = result.stderr.trim().split(/\r?\n/).slice(-3).join(' ')
    return `退出码 ${result.exitCode}${tail ? `：${tail}` : ''}`
  }
  return undefined
}

/** 退出码 0 时的标准输出。空的回 undefined；不是 JSON 的回 { text } */
function parseStdout(stdout: string): { json?: Record<string, unknown>; text?: string } {
  const trimmed = stdout.trim()
  if (!trimmed) return {}
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (isRecord(parsed)) return { json: parsed }
    } catch {
      // 落到下面按纯文本处理
    }
  }
  return { text: trimmed }
}

function readResult(hook: HookCommand, event: HookEvent, result: HookRunResult): HookReading {
  const failure = failureOf(result, hook)
  if (failure) return { hook, error: failure }

  if (result.exitCode === 2) {
    return { hook, block: result.stderr.trim() || `hook ${hook.label} 拦下了这一步` }
  }

  const { json, text } = parseStdout(result.stdout)
  if (text !== undefined && TEXT_CONTEXT_EVENTS.has(event)) return { hook, context: text }
  if (text !== undefined) {
    // 工具类事件的标准输出只认 JSON。脚本往标准输出打了日志，说清楚，不静默吞掉
    return {
      hook,
      error: `标准输出不是 JSON（日志请写到标准错误）：${clip(text, 200).text}`
    }
  }
  if (!json) return { hook }

  const specific = isRecord(json.hookSpecificOutput) ? json.hookSpecificOutput : undefined
  if (specific && typeof specific.hookEventName === 'string' && specific.hookEventName !== event) {
    return {
      hook,
      error: `hookSpecificOutput.hookEventName 是 ${specific.hookEventName}，这次是 ${event}`
    }
  }

  const reading: HookReading = { hook }
  const context =
    specific && typeof specific.additionalContext === 'string'
      ? specific.additionalContext.trim()
      : ''

  if (event === 'PreToolUse' && specific) {
    const decision = specific.permissionDecision
    if (decision === 'allow' || decision === 'deny' || decision === 'ask') {
      reading.decision = decision
    } else if (decision !== undefined) {
      return {
        hook,
        error: `permissionDecision 只能是 allow / deny / ask，收到 ${String(decision)}`
      }
    }
    if (typeof specific.permissionDecisionReason === 'string') {
      reading.reason = specific.permissionDecisionReason.trim()
    }
    if (specific.updatedInput !== undefined) {
      if (!isRecord(specific.updatedInput)) {
        return { hook, error: 'updatedInput 必须是对象' }
      }
      reading.updatedInput = specific.updatedInput
    }
  }

  if (json.decision === 'block') {
    reading.block =
      typeof json.reason === 'string' && json.reason.trim()
        ? json.reason.trim()
        : `hook ${hook.label} 拦下了这一步`
  }
  if (context) reading.context = context
  return reading
}

export interface HookEngine {
  preToolUse: (call: ToolHookCall) => Promise<PreToolUseOutcome>
  postToolUse: (
    call: ToolHookCall & { responseText: string; isError: boolean }
  ) => Promise<string[]>
  /** 用户发消息、插话时。拦下就带原因；补话按 hook 分段 */
  userPromptSubmit: (input: {
    prompt: string
    signal?: AbortSignal
  }) => Promise<{ blocked?: string; contexts: HookContext[] }>
  /** 新会话第一条消息发出前 */
  sessionStart: (input: {
    project?: { path: string; engineVersion?: string }
    signal?: AbortSignal
  }) => Promise<HookContext[]>
  /** 一轮要结束时。要它接着干就回原因 */
  stop: (input: {
    stopHookActive: boolean
    lastAssistantMessage: string
    signal?: AbortSignal
  }) => Promise<{ continueReason?: string; origin?: HookOrigin }>
}

/**
 * 补话里怎么称呼这条 hook。只写「hook」时模型会当成来路不明的注入、拒绝照做
 * （真机验收时 deepseek 就这样），所以写明来源；但工程 hook 跟着仓库来、输出里可能
 * 夹着文件内容，不能说成用户本人的话。
 */
export function hookSource(origin: HookOrigin, label: string): string {
  return origin === 'personal'
    ? `用户配置的 hook ${label}`
    : `工程 hook ${label}（用户已信任这个工程的 hook）`
}

/**
 * 一条要拦下（或要续跑）的 hook。来源随 hook 记下：个人和工程可能各有一个同名脚本，
 * 事后按显示名反查会认错
 */
interface HookBlock {
  label: string
  origin: HookOrigin
  reason: string
}

/** hook 补的一段话，标明来自哪个 hook */
export interface HookContext {
  label: string
  text: string
}

/** 造一个会话（一个 agent 实例）用的 hook 引擎 */
export function createHookEngine(deps: HookEngineDeps): HookEngine {
  const warnedUntrusted = new Set<string>()
  const reportedConfigErrors = new Set<string>()

  /** 这一刻生效的全部 hook：个人的在前，工程的在后（信任了才算） */
  async function activeHooks(): Promise<Array<{ hook: HookCommand; cwd: string }>> {
    const personal = await deps.readConfig(personalHooksPath(deps.userDataDir), 'personal')
    const list = personal.hooks.map((hook) => ({ hook, cwd: deps.userDataDir }))
    reportConfigErrors(personal.errors)

    const root = deps.projectRoot()
    if (root) {
      const project = await deps.readConfig(projectHooksPath(root), 'project')
      if (project.hooks.length) {
        const trust = await deps.trust(root, project.hooks)
        if (trust === 'trusted') {
          list.push(...project.hooks.map((hook) => ({ hook, cwd: root })))
          reportConfigErrors(project.errors)
        } else if (trust === undefined && !warnedUntrusted.has(root)) {
          // 没人能问（没有界面的场景）：不跑，记一笔
          warnedUntrusted.add(root)
          console.log(`[Hooks] 工程 ${root} 带了 ${project.hooks.length} 个 hook，尚未信任，不运行`)
        }
      }
    }
    return list
  }

  function reportConfigErrors(errors: string[]): void {
    for (const error of errors) {
      if (reportedConfigErrors.has(error)) continue
      reportedConfigErrors.add(error)
      console.warn(`[Hooks] ${error}`)
    }
  }

  /** `CLAUDE_PROJECT_DIR` 一并给：照 Claude Code 文档写的脚本不用改就能跑 */
  function env(): NodeJS.ProcessEnv {
    const root = deps.projectRoot()
    return {
      ...(deps.baseEnv ?? process.env),
      GDBOX_SESSION_ID: deps.sessionId,
      ...(root ? { GDBOX_PROJECT_DIR: root, CLAUDE_PROJECT_DIR: root } : {})
    }
  }

  async function runMatching(
    event: HookEvent,
    toolName: string | undefined,
    build: Record<string, unknown> | (() => Promise<Record<string, unknown>>),
    signal?: AbortSignal
  ): Promise<HookReading[]> {
    const hooks = (await activeHooks()).filter(
      ({ hook }) =>
        hook.event === event &&
        (!hook.matcher || toolName === undefined || hook.matcher.test(toolName))
    )
    if (!hooks.length) return []
    // 有 hook 匹配才组装输入：`affected_paths` 这类字段要问插件，没人要就别问
    const payload = typeof build === 'function' ? await build() : build
    const base = {
      session_id: deps.sessionId,
      hook_event_name: event,
      permission_mode: deps.permissionMode(),
      ...(deps.agent ? { agent_id: deps.agent.id, agent_type: deps.agent.type } : {})
    }
    // 同一事件匹配到的多条并行跑（同 Claude Code）
    return Promise.all(
      hooks.map(async ({ hook, cwd }) => {
        const stdin = JSON.stringify({ ...base, cwd, ...payload })
        const result = await deps.run({
          command: hook.command,
          cwd,
          env: env(),
          stdin,
          timeoutMs: hook.timeoutMs,
          ...(signal ? { signal } : {})
        })
        return readResult(hook, event, result)
      })
    )
  }

  const report = (activity: HookActivity): void => {
    try {
      deps.onActivity?.(activity)
    } catch {
      // 显示失败不影响执行
    }
  }

  function toolPayload(call: ToolHookCall): Record<string, unknown> {
    return {
      tool_name: call.toolName,
      tool_input: call.toolInput,
      tool_use_id: call.toolUseId,
      run_id: call.runId,
      batch_id: call.batchId,
      assistant_text: call.assistantText
    }
  }

  /** 会话类事件：出错照报，补话按 hook 收集，拦下的原因收集起来 */
  function collect(
    event: HookEvent,
    readings: HookReading[]
  ): { contexts: HookContext[]; blocks: HookBlock[] } {
    const contexts: HookContext[] = []
    const blocks: HookBlock[] = []
    for (const reading of readings) {
      const { hook } = reading
      const base = { event, label: hook.label, origin: hook.origin }
      if (reading.error) {
        report({ ...base, kind: 'error', detail: reading.error })
        if (hook.failClosed) {
          blocks.push({
            label: hook.label,
            origin: hook.origin,
            reason: `hook ${hook.label} 出错：${reading.error}`
          })
        }
        continue
      }
      if (reading.block) {
        blocks.push({ label: hook.label, origin: hook.origin, reason: reading.block })
      }
      if (reading.context) {
        const context = clip(reading.context, HOOK_CONTEXT_LIMIT)
        contexts.push({ label: hook.label, text: context.text })
        report({ ...base, kind: 'context', detail: clip(context.text, 300).text })
      }
    }
    return { contexts, blocks }
  }

  return {
    /**
     * 工具执行前。决定合并：有 `deny` 就拦；否则有 `ask` 就问；否则有 `allow` 就放。
     * 不止一条改了参数算冲突，拦下。
     */
    async preToolUse(call: ToolHookCall): Promise<PreToolUseOutcome> {
      const readings = await runMatching(
        'PreToolUse',
        call.toolName,
        async () => {
          const paths = await call.affectedPaths?.().catch(() => undefined)
          return { ...toolPayload(call), ...(paths ? { affected_paths: paths } : {}) }
        },
        call.signal
      )
      if (!readings.length) return {}

      const denies: string[] = []
      const asks: string[] = []
      let allowed = false
      const updates: HookReading[] = []

      for (const reading of readings) {
        const { hook } = reading
        const base = {
          event: 'PreToolUse' as const,
          label: hook.label,
          origin: hook.origin,
          toolName: call.toolName,
          toolUseId: call.toolUseId
        }
        if (reading.error) {
          report({ ...base, kind: 'error', detail: reading.error })
          if (hook.failClosed) denies.push(`hook ${hook.label} 出错，按配置拦下：${reading.error}`)
          continue
        }
        // 退出码 2、老写法 `decision: "block"` 和 `permissionDecision: "deny"` 都是拦下
        if (reading.decision === 'deny' || reading.block !== undefined) {
          const reason = reading.reason || reading.block || `hook ${hook.label} 拦下了这一步`
          denies.push(reason)
          report({ ...base, kind: 'deny', detail: reason })
        } else if (reading.decision === 'ask') {
          asks.push(reading.reason || hook.label)
          report({ ...base, kind: 'ask', ...(reading.reason ? { detail: reading.reason } : {}) })
        } else if (reading.decision === 'allow') {
          allowed = true
          report({ ...base, kind: 'allow', ...(reading.reason ? { detail: reading.reason } : {}) })
        }
        if (reading.updatedInput) updates.push(reading)
      }

      if (updates.length > 1) {
        const names = updates.map((reading) => reading.hook.label).join('、')
        denies.push(`hook ${names} 同时改了这次调用的参数，无法决定用哪一份，已拦下。`)
      }
      if (denies.length) return { decision: 'deny', reason: denies.join('\n') }

      const updated = updates[0]
      if (updated) {
        report({
          event: 'PreToolUse',
          label: updated.hook.label,
          origin: updated.hook.origin,
          kind: 'updated',
          toolName: call.toolName,
          toolUseId: call.toolUseId,
          detail: clip(JSON.stringify(updated.updatedInput), 300).text
        })
      }
      const outcome: PreToolUseOutcome = updated?.updatedInput
        ? { updatedInput: updated.updatedInput }
        : {}
      if (asks.length) return { ...outcome, decision: 'ask', reason: asks.join('\n') }
      if (allowed) return { ...outcome, decision: 'allow' }
      return outcome
    },

    /**
     * 工具执行后。返回要接在工具结果后面交给 agent 的几段话。
     * 成功走 `PostToolUse`，失败走 `PostToolUseFailure`（同 Claude Code）。
     */
    async postToolUse(
      call: ToolHookCall & { responseText: string; isError: boolean }
    ): Promise<string[]> {
      const event: HookEvent = call.isError ? 'PostToolUseFailure' : 'PostToolUse'
      const response = clip(call.responseText, HOOK_RESPONSE_LIMIT)
      const payload = {
        ...toolPayload(call),
        ...(call.isError
          ? { error: response.text }
          : { tool_response: { text: response.text, truncated: response.truncated } })
      }
      const readings = await runMatching(event, call.toolName, payload, call.signal)
      const notes: string[] = []
      for (const reading of readings) {
        const { hook } = reading
        const base = {
          event,
          label: hook.label,
          origin: hook.origin,
          toolName: call.toolName,
          toolUseId: call.toolUseId
        }
        if (reading.error) {
          report({ ...base, kind: 'error', detail: reading.error })
          continue
        }
        // 动作已经发生，拦不回来：退出码 2 和 decision=block 的原因都只交给 agent
        const said = [reading.block, reading.context].filter(Boolean).join('\n')
        if (!said) continue
        const context = clip(said, HOOK_CONTEXT_LIMIT)
        report({ ...base, kind: 'context', detail: clip(context.text, 300).text })
        notes.push(
          `（${hookSource(hook.origin, hook.label)}：${context.text}${context.truncated ? '…（已截断）' : ''}）`
        )
      }
      return notes
    },

    async userPromptSubmit({ prompt, signal }) {
      const readings = await runMatching('UserPromptSubmit', undefined, { prompt }, signal)
      const { contexts, blocks } = collect('UserPromptSubmit', readings)
      for (const block of blocks) {
        report({
          event: 'UserPromptSubmit',
          label: block.label,
          origin: block.origin,
          kind: 'deny',
          detail: block.reason
        })
      }
      return blocks.length
        ? { blocked: blocks.map((block) => block.reason).join('\n'), contexts }
        : { contexts }
    },

    async sessionStart({ project, signal }) {
      const readings = await runMatching(
        'SessionStart',
        undefined,
        { source: 'startup', ...(project ? { project } : {}) },
        signal
      )
      // 退出码 2 在这里拦不了什么（同 Claude Code）：原因只显示给用户
      const { contexts, blocks } = collect('SessionStart', readings)
      for (const block of blocks) {
        report({
          event: 'SessionStart',
          label: block.label,
          origin: block.origin,
          kind: 'error',
          detail: block.reason
        })
      }
      return contexts
    },

    async stop({ stopHookActive, lastAssistantMessage, signal }) {
      const readings = await runMatching(
        'Stop',
        undefined,
        { stop_hook_active: stopHookActive, last_assistant_message: lastAssistantMessage },
        signal
      )
      const { blocks } = collect('Stop', readings)
      if (!blocks.length) return {}
      for (const block of blocks) {
        report({
          event: 'Stop',
          label: block.label,
          origin: block.origin,
          kind: 'continue',
          detail: block.reason
        })
      }
      return {
        continueReason: blocks.map((block) => block.reason).join('\n'),
        // 有一条来自工程，整段就按工程的说法：不能把仓库里的话混进「用户本人的」里
        origin: blocks.every((block) => block.origin === 'personal') ? 'personal' : 'project'
      }
    }
  }
}

/** 会话类事件补的话拼成一段，放进用户消息里。标明来源，模型分得清这不是用户的原话 */
export function formatHookContexts(contexts: readonly HookContext[]): string {
  return contexts
    .map((context) => `<hook_context source="${context.label}">\n${context.text}\n</hook_context>`)
    .join('\n\n')
}
