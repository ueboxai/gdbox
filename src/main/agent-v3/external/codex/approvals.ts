/**
 * Codex 停下来问人的几种请求 → 盒子的审批卡片、提问卡片，再把答复翻回去。
 *
 * 命令和改文件能不能做由 Codex 自己的审批策略和沙盒判断（见 `permissionsFor`），这里只处理它
 * 决定要问的那些，档位每次现读：切到只读一律拒，切到全部放行一律批。
 * 它不问的那些（全部放行时的命令、自动编辑时的改文件）没有回头改的接口，所以中途调低档位
 * 要停掉这一轮（见 `looserThan`）。
 *
 * 「本次对话都允许」记在盒子这边（`remembered`），只回 Codex「批这一次」。交给 Codex 记的话它
 * 不再来问，之后切到只读也照做，重新打开对话都清不掉（0.171.0 实测）。
 *
 * 盒子的工具例外：Codex 只认 MCP 注解里「不可撤销」那一项，可撤销的改动在只读对话里也直接做。
 * 所以让它每次都来问（`run.ts` 的 `default_tools_approval_mode`），由盒子的审批门回答。
 */

import type { AgentQuestion } from '../../../../shared/agentQuestion'
import { DELEGATED_ANSWER, splitAnswer } from '../../../../shared/agentQuestion'
import { BOX_MCP_SERVER } from '../../capabilities/mcp/clientLinks'
import type { ApprovalRequest, ApprovalVerdict } from '../../core/approval'
import type { QuestionOutcome, QuestionRequest } from '../../host/questionChannel'

import type {
  CodexApprovalPolicy,
  CodexItem,
  CodexSandboxMode,
  CodexSandboxPolicy,
  CodexServerRequest
} from './protocol'
import { toolCallsOf, unwrapShell } from './translate'

export type CodexPermissionMode = 'read-only' | 'ask' | 'auto-edit' | 'yolo'

export interface CodexPermissions {
  approvalPolicy: CodexApprovalPolicy
  sandbox: CodexSandboxMode
  sandboxPolicy: CodexSandboxPolicy
}

/** 盒子的权限档位 → Codex 自带的审批策略和沙盒 */
export function permissionsFor(mode: CodexPermissionMode): CodexPermissions {
  switch (mode) {
    case 'yolo':
      return {
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        sandboxPolicy: { type: 'dangerFullAccess' }
      }
    case 'auto-edit':
      return {
        approvalPolicy: 'on-request',
        sandbox: 'workspace-write',
        sandboxPolicy: {
          type: 'workspaceWrite',
          writableRoots: [],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false
        }
      }
    // 只读和「每次都问」在 Codex 里是同一套设置，差别在问过来之后：只读一律拒
    default:
      return {
        approvalPolicy: 'untrusted',
        sandbox: 'read-only',
        sandboxPolicy: { type: 'readOnly', networkAccess: false }
      }
  }
}

const LOOSENESS: Record<CodexPermissionMode, number> = {
  yolo: 2,
  'auto-edit': 1,
  ask: 0,
  // 和「每次都问」是同一套设置，切过来之后 Codex 照样来问，这边拒掉就行，不用停
  'read-only': 0
}

/** 正在跑的这一轮是按 `applied` 交给 Codex 的，换成 `next` 之后它是不是放得太宽了 */
export function looserThan(applied: CodexPermissionMode, next: CodexPermissionMode): boolean {
  return LOOSENESS[applied] > LOOSENESS[next]
}

export interface CodexApprovalDeps {
  sessionId: string
  /** 每次现读：用户可能在这一轮中途换档 */
  mode: () => CodexPermissionMode
  /** 这条对话里选过「都允许」的，切到只读时由调用方清空 */
  remembered: Set<string>
  itemById: (id: string) => CodexItem | undefined
  requestApproval: (req: ApprovalRequest, signal?: AbortSignal) => Promise<ApprovalVerdict>
  requestQuestion: (req: QuestionRequest, signal?: AbortSignal) => Promise<QuestionOutcome>
  /** 盒子自己的工具能不能做，由盒子的审批门决定（档位、名单、弹卡片都在里面） */
  approveBoxTool: (
    call: { id: string; name: string; args: unknown },
    signal: AbortSignal
  ) => Promise<boolean>
  signal: AbortSignal
}

type Asked = Pick<ApprovalRequest, 'toolCallId' | 'toolName' | 'args' | 'allowAlways'> &
  Partial<Pick<ApprovalRequest, 'risk' | 'namespace'>>

/** @param same 选了「都允许」之后，哪些算同一件事。几项都记过才免问 */
async function ask(deps: CodexApprovalDeps, asked: Asked, same: unknown[]): Promise<boolean> {
  const mode = deps.mode()
  if (mode === 'read-only') return false
  if (mode === 'yolo') return true
  const keys = same.map((item) => `codex:${JSON.stringify([asked.toolName, item])}`)
  if (keys.length > 0 && keys.every((key) => deps.remembered.has(key))) return true
  const verdict = await deps.requestApproval(
    {
      sessionId: deps.sessionId,
      namespace: 'codex',
      risk: 'mutating',
      // 「以后都允许」记的是盒子自己的名单，管不到 Codex
      allowForever: false,
      ...asked
    },
    deps.signal
  )
  if (verdict === 'reject') return false
  // 等用户点的工夫里可能已经切到只读
  if (deps.mode() === 'read-only') return false
  if (verdict !== 'approve') for (const key of keys) deps.remembered.add(key)
  return true
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const withReason = (args: Record<string, unknown>, reason: unknown): Record<string, unknown> =>
  typeof reason === 'string' && reason.trim() ? { reason, ...args } : args

export async function answerCodexRequest(
  request: CodexServerRequest,
  deps: CodexApprovalDeps
): Promise<unknown> {
  const { params } = request
  switch (request.method) {
    case 'item/commandExecution/requestApproval': {
      const decisions = params.availableDecisions
      const allowed = await ask(
        deps,
        {
          toolCallId: String(params.approvalId ?? params.itemId),
          toolName: 'run_shell_command',
          risk: 'destructive',
          args: withReason(
            {
              command: unwrapShell(String(params.command ?? '')),
              ...(params.cwd ? { cwd: params.cwd } : {})
            },
            params.reason
          ),
          allowAlways: Array.isArray(decisions) ? decisions.includes('acceptForSession') : true
        },
        [[params.command, params.cwd, params.networkApprovalContext]]
      )
      return { decision: allowed ? 'accept' : 'decline' }
    }
    case 'item/fileChange/requestApproval': {
      const item = deps.itemById(String(params.itemId))
      const calls = item ? toolCallsOf(item) : []
      const allowed = await ask(
        deps,
        {
          toolCallId: String(params.itemId),
          toolName: calls.length === 1 ? calls[0].toolName : 'edit_local_file',
          args: withReason(
            calls.length === 1
              ? calls[0].args
              : {
                  path: calls.map((call) => call.args.path).join('\n'),
                  diff: calls
                    .map((call) => `${call.args.path}\n${call.args.diff ?? ''}`)
                    .join('\n\n')
                },
            params.reason
          ),
          allowAlways: true
        },
        calls.map((call) => call.args.path)
      )
      return { decision: allowed ? 'accept' : 'decline' }
    }
    case 'item/permissions/requestApproval': {
      const allowed = await ask(
        deps,
        {
          toolCallId: String(params.itemId),
          toolName: 'codex_permissions',
          risk: 'destructive',
          args: withReason({ permissions: params.permissions }, params.reason),
          allowAlways: true
        },
        [params.permissions]
      )
      return { permissions: allowed ? params.permissions : {}, scope: 'turn' }
    }
    case 'item/tool/requestUserInput':
      return answerUserInput(request, deps)
    case 'mcpServer/elicitation/request':
      return answerElicitation(request, deps)
    default:
      throw new Error(`Unsupported request: ${request.method}`)
  }
}

interface UserInputQuestion {
  id: string
  header?: string
  question?: string
  isSecret?: boolean
  options?: Array<{ label: string; description?: string }> | null
}

async function answerUserInput(
  request: CodexServerRequest,
  deps: CodexApprovalDeps
): Promise<unknown> {
  const questions = (request.params.questions as UserInputQuestion[] | undefined) ?? []
  // 密码、密钥不经过聊天卡片，它会留在对话记录里
  if (questions.length === 0 || questions.some((question) => question.isSecret)) {
    return { answers: {} }
  }
  const outcome = await deps.requestQuestion(
    {
      sessionId: deps.sessionId,
      toolCallId: String(request.params.itemId),
      questions: questions.map((question) => ({
        header: question.header ?? '',
        question: question.question ?? '',
        multiSelect: false,
        options: (question.options ?? []).map((option) => ({
          label: option.label,
          description: option.description ?? ''
        }))
      }))
    },
    deps.signal
  )
  const answers: Record<string, { answers: string[] }> = {}
  if (outcome.action === 'accept') {
    questions.forEach((question, index) => {
      const answer = outcome.answers?.[index]
      if (answer && answer !== DELEGATED_ANSWER) answers[question.id] = { answers: [answer] }
    })
  }
  return { answers }
}

interface FormField {
  type?: string
  title?: string
  description?: string
  enum?: string[]
  enumNames?: string[]
  oneOf?: Array<{ const: string; title?: string }>
  items?: { enum?: string[]; anyOf?: Array<{ const: string; title?: string }> }
}

/** 表单字段的可选值：`label` 给人看，`value` 回给对方 */
function fieldChoices(field: FormField): Array<{ value: unknown; label: string }> {
  if (field.type === 'boolean') {
    return [
      { value: true, label: 'Yes' },
      { value: false, label: 'No' }
    ]
  }
  const titled = field.oneOf ?? field.items?.anyOf
  if (titled)
    return titled.map((option) => ({ value: option.const, label: option.title ?? option.const }))
  return (field.enum ?? field.items?.enum ?? []).map((value, index) => ({
    value,
    label: field.enumNames?.[index] ?? value
  }))
}

const CANCELLED = { action: 'cancel', content: null, _meta: null }

/**
 * MCP 服务的询问。两种用途走的是同一个请求：
 * 表单是空的 = 「能不能调这个工具」，画成审批；有字段 = 真的在问用户，画成提问。
 */
async function answerElicitation(
  request: CodexServerRequest,
  deps: CodexApprovalDeps
): Promise<unknown> {
  const { params } = request
  const toolCallId = `codex-elicitation-${request.id}`
  const schema = record(params.requestedSchema)
  if (params.mode === 'url' || schema.type !== 'object') return CANCELLED

  const fields = Object.entries(record(schema.properties)) as Array<[string, FormField]>
  if (fields.length === 0) {
    const meta = record(params._meta)
    const persist = [meta.persist].flat()
    const server = String(params.serverName ?? '')
    const tool = typeof meta.tool_name === 'string' ? meta.tool_name : ''
    if (server === BOX_MCP_SERVER && tool) {
      const allowed = await deps.approveBoxTool(
        { id: toolCallId, name: tool, args: record(meta.tool_params) },
        deps.signal
      )
      return { action: allowed ? 'accept' : 'decline', content: allowed ? {} : null, _meta: null }
    }
    const allowed = await ask(
      deps,
      {
        toolCallId,
        toolName: `mcp_${server}_${tool}`,
        args: tool ? record(meta.tool_params) : { message: params.message },
        allowAlways: persist.includes('session')
      },
      // 认工具，不认参数
      tool ? [tool] : []
    )
    return { action: allowed ? 'accept' : 'decline', content: allowed ? {} : null, _meta: null }
  }

  const questions = fields.map(([name, field]): AgentQuestion => {
    const text = field.description ?? field.title ?? name
    return {
      header: (field.title ?? name).slice(0, 12),
      question: fields.length === 1 ? String(params.message ?? text) : text,
      multiSelect: field.type === 'array',
      options: fieldChoices(field).map((choice) => ({ label: choice.label, description: '' }))
    }
  })
  const outcome = await deps.requestQuestion(
    { sessionId: deps.sessionId, toolCallId, questions },
    deps.signal
  )
  if (outcome.action !== 'accept') return { ...CANCELLED, action: outcome.action }
  const content: Record<string, unknown> = {}
  fields.forEach(([name, field], index) => {
    const answer = outcome.answers?.[index]
    if (!answer || answer === DELEGATED_ANSWER) return
    const choices = fieldChoices(field)
    const valueOf = (label: string): unknown =>
      choices.find((choice) => choice.label === label)?.value ?? label
    if (field.type === 'array') {
      const labels = choices.map((choice) => choice.label)
      content[name] = splitAnswer(answer, labels).map(valueOf)
    } else if (field.type === 'number' || field.type === 'integer') content[name] = Number(answer)
    else content[name] = valueOf(answer)
  })
  return { action: 'accept', content, _meta: null }
}
