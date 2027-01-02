import { describe, expect, it, vi } from 'vitest'

import { BOX_MCP_SERVER } from '../../capabilities/mcp/clientLinks'
import type { ApprovalRequest, ApprovalVerdict } from '../../core/approval'
import type { QuestionOutcome } from '../../host/questionChannel'

import {
  answerCodexRequest,
  permissionsFor,
  type CodexApprovalDeps,
  type CodexPermissionMode
} from './approvals'
import type { CodexItem } from './protocol'

function setup(
  options: {
    verdict?: ApprovalVerdict
    mode?: CodexPermissionMode
    item?: CodexItem
    outcome?: QuestionOutcome
    boxTool?: boolean
    remembered?: Set<string>
  } = {}
): {
  asked: ApprovalRequest[]
  requestQuestion: ReturnType<typeof vi.fn>
  approveBoxTool: ReturnType<typeof vi.fn>
  answer: (method: string, params: Record<string, unknown>) => Promise<unknown>
} {
  const asked: ApprovalRequest[] = []
  const requestQuestion = vi.fn(async () => options.outcome ?? { action: 'cancel' })
  const approveBoxTool = vi.fn(async () => options.boxTool ?? true)
  const deps = {
    sessionId: 'chat-1',
    mode: () => options.mode ?? 'ask',
    itemById: () => options.item,
    requestApproval: async (request: ApprovalRequest) => {
      asked.push(request)
      return options.verdict ?? 'approve'
    },
    requestQuestion,
    approveBoxTool,
    remembered: options.remembered ?? new Set<string>(),
    signal: new AbortController().signal
  } as unknown as CodexApprovalDeps
  return {
    asked,
    requestQuestion,
    approveBoxTool,
    answer: (method, params) => answerCodexRequest({ id: 7, method, params }, deps)
  }
}

const COMMAND = 'item/commandExecution/requestApproval'

describe('permissionsFor', () => {
  it('只读和每次询问都要 Codex 先问，全部放行不问', () => {
    expect(permissionsFor('read-only')).toEqual(permissionsFor('ask'))
    expect(permissionsFor('ask')).toMatchObject({
      approvalPolicy: 'untrusted',
      sandbox: 'read-only'
    })
    expect(permissionsFor('auto-edit').sandbox).toBe('workspace-write')
    expect(permissionsFor('yolo')).toMatchObject({
      approvalPolicy: 'never',
      sandbox: 'danger-full-access'
    })
  })
})

describe('命令审批', () => {
  const params = {
    itemId: 'exec-1',
    command: 'powershell.exe -Command "Remove-Item build -Recurse"',
    cwd: 'H:\\Game',
    reason: '清掉旧产物',
    availableDecisions: ['accept', 'acceptWithExecpolicyAmendment', 'cancel']
  }

  it('卡片拿到完整命令、目录和理由', async () => {
    const { asked, answer } = setup()
    expect(await answer(COMMAND, params)).toEqual({ decision: 'accept' })
    expect(asked[0]).toMatchObject({
      sessionId: 'chat-1',
      toolCallId: 'exec-1',
      toolName: 'run_shell_command',
      risk: 'destructive',
      args: { command: 'Remove-Item build -Recurse', cwd: 'H:\\Game', reason: '清掉旧产物' },
      // Codex 没列「本次对话都允许」，就不给这个按钮
      allowAlways: false,
      allowForever: false
    })
  })

  it('拒绝用 decline：Codex 换个办法接着做，不是整轮停掉', async () => {
    expect(await setup({ verdict: 'reject' }).answer(COMMAND, params)).toEqual({
      decision: 'decline'
    })
  })

  it('只读一律拒、全部放行一律批，都不弹卡片', async () => {
    const readOnly = setup({ mode: 'read-only' })
    expect(await readOnly.answer(COMMAND, params)).toEqual({ decision: 'decline' })
    const yolo = setup({ mode: 'yolo' })
    expect(await yolo.answer(COMMAND, params)).toEqual({ decision: 'accept' })
    expect([...readOnly.asked, ...yolo.asked]).toEqual([])
  })
})

describe('本次对话都允许', () => {
  const build = { itemId: 'exec-1', command: 'npm run build', cwd: 'H:\\Game' }

  it('只对 Codex 说批这一次，同一条命令由盒子免问，换一条照样问', async () => {
    const { asked, answer } = setup({ verdict: 'always' })
    expect(await answer(COMMAND, build)).toEqual({ decision: 'accept' })
    expect(await answer(COMMAND, { ...build, itemId: 'exec-2' })).toEqual({ decision: 'accept' })
    expect(asked).toHaveLength(1)
    await answer(COMMAND, { ...build, command: 'npm publish' })
    expect(asked).toHaveLength(2)
  })

  it('切到只读之后，批过的也拒', async () => {
    const remembered = new Set<string>()
    await setup({ verdict: 'always', remembered }).answer(COMMAND, build)
    expect(remembered.size).toBe(1)
    const readOnly = setup({ mode: 'read-only', remembered })
    expect(await readOnly.answer(COMMAND, build)).toEqual({ decision: 'decline' })
  })

  it('权限申请也只给这一轮', async () => {
    const permissions = { network: { enabled: true } }
    expect(
      await setup({ verdict: 'always' }).answer('item/permissions/requestApproval', {
        itemId: 'p1',
        permissions
      })
    ).toEqual({ permissions, scope: 'turn' })
  })
})

it('改文件的审批带上文件路径和改动', async () => {
  const { asked, answer } = setup({
    item: {
      type: 'fileChange',
      id: 'f1',
      changes: [{ path: 'note.txt', kind: { type: 'add' }, diff: 'x\n' }]
    }
  })
  expect(await answer('item/fileChange/requestApproval', { itemId: 'f1' })).toEqual({
    decision: 'accept'
  })
  expect(asked[0]).toMatchObject({
    toolName: 'write_local_file',
    args: { path: 'note.txt', diff: 'x\n' }
  })
})

it('不认识的请求报错，不能默默当成同意', async () => {
  await expect(setup().answer('item/future/requestApproval', {})).rejects.toThrow('Unsupported')
})

describe('提问', () => {
  const questions = [
    { id: 'q1', header: '颜色', question: '用哪个颜色？', options: [{ label: '蓝' }] }
  ]

  it('答案按问题 id 回', async () => {
    const { answer } = setup({ outcome: { action: 'accept', answers: ['蓝'] } as QuestionOutcome })
    expect(await answer('item/tool/requestUserInput', { itemId: 'i', questions })).toEqual({
      answers: { q1: { answers: ['蓝'] } }
    })
  })

  it('要密码、密钥的不弹卡片', async () => {
    const { requestQuestion, answer } = setup()
    const secret = [{ ...questions[0], isSecret: true }]
    expect(await answer('item/tool/requestUserInput', { questions: secret })).toEqual({
      answers: {}
    })
    expect(requestQuestion).not.toHaveBeenCalled()
  })
})

describe('MCP 服务的询问', () => {
  const METHOD = 'mcpServer/elicitation/request'
  const approval = {
    serverName: BOX_MCP_SERVER,
    mode: 'form',
    message: 'Allow?',
    requestedSchema: { type: 'object', properties: {} },
    _meta: { tool_name: 'editor_save_all', tool_params: { all: true }, persist: ['session'] }
  }

  it('空表单是工具审批', async () => {
    const { asked, answer } = setup({ verdict: 'always' as ApprovalVerdict })
    expect(await answer(METHOD, { ...approval, serverName: 'other' })).toEqual({
      action: 'accept',
      content: {},
      _meta: null
    })
    expect(asked[0]).toMatchObject({
      toolName: 'mcp_other_editor_save_all',
      args: { all: true },
      allowAlways: true
    })
  })

  it('拒绝回 decline', async () => {
    const { answer } = setup({ verdict: 'reject' })
    expect(await answer(METHOD, { ...approval, serverName: 'other' })).toMatchObject({
      action: 'decline'
    })
  })

  it('盒子自己的工具听盒子审批门的', async () => {
    const allowed = setup({ boxTool: true })
    expect(await allowed.answer(METHOD, approval)).toEqual({
      action: 'accept',
      content: {},
      _meta: null
    })
    expect(allowed.approveBoxTool).toHaveBeenCalledWith(
      { id: 'codex-elicitation-7', name: 'editor_save_all', args: { all: true } },
      expect.any(AbortSignal)
    )
    expect(allowed.asked).toEqual([])
    expect(await setup({ boxTool: false }).answer(METHOD, approval)).toMatchObject({
      action: 'decline'
    })
  })

  it('有字段的表单当提问，按字段类型回值', async () => {
    const { answer } = setup({
      outcome: { action: 'accept', answers: ['Yes', '3'] } as QuestionOutcome
    })
    const requestedSchema = {
      type: 'object',
      properties: { overwrite: { type: 'boolean' }, count: { type: 'integer' } }
    }
    expect(await answer(METHOD, { ...approval, requestedSchema })).toMatchObject({
      action: 'accept',
      content: { overwrite: true, count: 3 }
    })
  })

  it('多选题把卡片拼起来的几项拆回去，选项名里带顿号、逗号也认得', async () => {
    const { answer } = setup({
      outcome: {
        action: 'accept',
        answers: ['石头、木头, 旧、铁', 'A, B', '草、自己写的、一句']
      } as QuestionOutcome
    })
    const items = {
      anyOf: [
        { const: 'stone', title: '石头' },
        { const: 'wood', title: '木头, 旧' },
        { const: 'iron', title: '铁' }
      ]
    }
    const requestedSchema = {
      type: 'object',
      properties: {
        materials: { type: 'array', items },
        letters: { type: 'array', items: { enum: ['A', 'B'] } },
        plants: { type: 'array', items: { enum: ['草', '花'] } }
      }
    }
    expect(await answer(METHOD, { ...approval, requestedSchema })).toMatchObject({
      content: {
        materials: ['stone', 'wood', 'iron'],
        letters: ['A', 'B'],
        plants: ['草', '自己写的、一句']
      }
    })
  })

  it('要打开网址的直接取消', async () => {
    const { asked, answer } = setup()
    expect(await answer(METHOD, { ...approval, mode: 'url' })).toMatchObject({ action: 'cancel' })
    expect(asked).toEqual([])
  })
})
