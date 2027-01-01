/** @vitest-environment node */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CodexPermissionMode } from '../agent-v3/external/codex/approvals'
import type { CodexTurnHost, CodexTurnInput } from '../agent-v3/external/codex/run'
import type { SessionProjectScope } from '../agent-v3/core/sessionScope'
import { forgetSessionBinding, setSessionBinding } from '../agent-v3/core/sessionBinding'

const mock = vi.hoisted(() => ({
  run: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  release: vi.fn(),
  notify: vi.fn(),
  requestApproval: vi.fn(),
  mcpRunning: true,
  documents: ''
}))

vi.mock('electron', () => ({
  app: { getPath: () => mock.documents, getVersion: () => '1.0.0' },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeListener: vi.fn() }
}))
vi.mock('../agent-v3/external/codex/run', () => ({ runCodexTurn: mock.run }))
vi.mock('../agent-v3/capabilities/mcp', () => ({
  mcpServerStatus: () => ({ running: mock.mcpRunning }),
  mcpServerTool: (name: string) => ({
    name,
    unrealBox: {
      namespace: 'ue.level',
      risk:
        name === 'ue_get_actor' ? 'safe' : name === 'ue_destroy_actor' ? 'destructive' : 'mutating'
    }
  })
}))
vi.mock('../agent-v3/capabilities/mcp/hostStore', () => ({
  readHostSettings: async () => ({ token: 'secret' }),
  hostUrl: () => 'http://127.0.0.1:1/'
}))
vi.mock('../appSettingsManager', () => ({
  appSettingsManager: { getSettings: () => ({}), addAgentAlwaysAllowedTool: vi.fn() }
}))
vi.mock('../agent-v3/host/approvalChannel', () => ({
  createApprovalRequester: () => mock.requestApproval
}))
vi.mock('../agent-v3/core/promptAttachments', () => ({
  savePromptAttachments: async (images?: unknown[]) =>
    images?.length ? [{ path: 'C:/tmp/a.png' }] : [],
  formatAttachmentBlock: (items: unknown[]) => (items.length ? '<附件>' : '')
}))
vi.mock('../agent-v3/core/sessionExecutionOptions', () => ({
  loadExecutionOptions: mock.load,
  saveExecutionOptions: mock.save
}))
vi.mock('../agent-v3/host/runObserver', () => ({
  notifyAgentRun: mock.notify,
  toRunSignal: () => null
}))
vi.mock('./agentV3ProjectScope', () => ({ editorSnapshotBlock: () => '<选中的东西>' }))
vi.mock('./agentV3Runs', () => ({
  activeAgents: { release: mock.release },
  acceptsSteer: (run: { ending?: boolean }) => !run.ending
}))

import { CodexNotInstalledError, codexService } from '../agent-v3/external/codex/service'

import type { ActiveAgentRun } from './agentV3Runs'
import { codexThinkingLevels, executeCodex, steerCodex, usesCodex } from './agentV3Codex'

const MODEL = { providerId: 'codex-cli', modelId: 'gpt-x' }

function start(
  args: Record<string, unknown> = {},
  scope: Partial<SessionProjectScope> = {},
  mode: CodexPermissionMode | (() => CodexPermissionMode) = 'ask'
): { run: ActiveAgentRun; sent: () => unknown[]; result: Promise<unknown> } {
  const send = vi.fn()
  const run = { controller: new AbortController() } as unknown as ActiveAgentRun
  const event = { sender: { id: 1, isDestroyed: () => false, send } }
  return {
    run,
    sent: () => send.mock.calls.map(([channel]) => channel),
    result: executeCodex(
      event as never,
      { sessionId: 's1', prompt: '你好', sessionModel: MODEL, ...args } as never,
      scope as SessionProjectScope,
      run,
      typeof mode === 'function' ? mode : () => mode,
      new Set()
    )
  }
}

const turn = (): [unknown, CodexTurnInput, CodexTurnHost] =>
  mock.run.mock.calls[0] as unknown as [unknown, CodexTurnInput, CodexTurnHost]

beforeEach(() => {
  vi.clearAllMocks()
  mock.documents = mkdtempSync(join(tmpdir(), 'codex-chat-'))
  mock.mcpRunning = true
  mock.run.mockResolvedValue({ stopped: false })
  mock.load.mockResolvedValue(undefined)
  mock.save.mockResolvedValue(undefined)
})

afterEach(() => {
  rmSync(mock.documents, { recursive: true, force: true })
})

it('只列出所选 Codex 模型实际支持的模式', async () => {
  const list = vi.spyOn(codexService, 'listModels').mockResolvedValue([
    {
      id: 'gpt-6.3-astra',
      name: 'Astra',
      efforts: ['medium', 'max', 'ultra', 'persistent', 'unknown'],
      defaultEffort: 'medium'
    },
    { id: 'other', name: 'Other', efforts: ['high', 'ultra'], defaultEffort: 'high' }
  ])
  try {
    expect(await codexThinkingLevels('gpt-6.3-astra')).toMatchObject({
      levels: ['medium', 'max', 'ultra', 'persistent']
    })
    expect(await codexThinkingLevels('other')).toMatchObject({ levels: ['high', 'ultra'] })
  } finally {
    list.mockRestore()
  }
})

describe('usesCodex', () => {
  it('带了模型就按带的，没带看执行记录', async () => {
    expect(await usesCodex('s1', MODEL)).toBe(true)
    mock.load.mockResolvedValue({ model: MODEL })
    expect(await usesCodex('s1', { providerId: 'openai', modelId: 'x' })).toBe(false)
    expect(await usesCodex('s1')).toBe(true)
    mock.load.mockRejectedValue(new Error('坏文件'))
    expect(await usesCodex('s1')).toBe(false)
  })
})

describe('executeCodex', () => {
  it('在工程目录里跑，盒子的工具一并交过去，并指定是哪个工程', async () => {
    const project = join(mock.documents, 'project.godot')
    const { result, sent } = start({}, { sessionProject: { path: project } } as never)
    expect(await result).toEqual({ success: true, ...MODEL })
    const [, input] = turn()
    expect(input).toMatchObject({
      model: 'gpt-x',
      cwd: mock.documents,
      text: '<选中的东西>\n\n你好',
      boxMcp: {
        url: 'http://127.0.0.1:1/',
        headers: { Authorization: 'Bearer secret' }
      },
      link: { projectPath: project }
    })
    expect(sent()).toEqual(['agent-v3:start', 'agent-v3:released'])
    expect(mock.release).toHaveBeenCalledWith('s1')
  })

  it('未绑定工程也保存实际执行目录，MCP 与续跑使用同一个工程', async () => {
    const project = { projectName: 'A', projectPath: join(mock.documents, 'A.uproject') }
    await start({}, { connectedProject: { ...project, connectionId: 'a' } }).result
    expect(turn()[1].link.projectPath).toBe(project.projectPath)
    expect(mock.save.mock.calls[0][1]).toMatchObject({ project, sessionProject: undefined })
    mock.load.mockResolvedValue(mock.save.mock.calls[0][1])
    await start().result
    expect(mock.save.mock.calls[1][1].project).toBeUndefined()
  })

  it('没归到工程的对话在 文档/Codex 里跑；盒子的 MCP 没开就不带', async () => {
    mock.mcpRunning = false
    await start().result
    expect(turn()[1].cwd).toBe(join(mock.documents, 'Codex'))
    expect(turn()[1].boxMcp).toBeUndefined()
  })

  it.each([{ projectName: 'B', projectPath: 'H:/B' }, null])(
    '打开线程期间改归属或解绑，保留本轮目录和最新归属 %j',
    async (next) => {
      const project = { projectName: 'A', projectPath: join(mock.documents, 'A.uproject') }
      setSessionBinding('s1', project)
      try {
        mock.run.mockImplementationOnce(async (_port, _input, host: CodexTurnHost) => {
          setSessionBinding('s1', next)
          await host.saveThread('t2')
          return { stopped: false }
        })
        await start({}, { connectedProject: { ...project, connectionId: 'a' } }).result
        expect(mock.save.mock.calls.at(-1)?.[1]).toMatchObject({
          project,
          sessionProject: next,
          codex: { threadId: 't2' }
        })
      } finally {
        forgetSessionBinding('s1')
      }
    }
  )

  it('Codex 对话 id 存下来，下一轮带上', async () => {
    mock.run.mockImplementationOnce(async (_port, _input, host: CodexTurnHost) => {
      await host.saveThread('t1')
      return { stopped: false }
    })
    await start().result
    expect(mock.save).toHaveBeenLastCalledWith(
      's1',
      expect.objectContaining({ model: MODEL, codex: { threadId: 't1' } })
    )

    mock.load.mockResolvedValue({ model: MODEL, codex: { threadId: 't1' } })
    await start().result
    expect((mock.run.mock.calls[1] as unknown as [unknown, CodexTurnInput])[1].threadId).toBe('t1')
  })

  it('关掉编辑器截图的开关带给盒子的工具，也存下来给「继续」用', async () => {
    await start({ editorScreenshotEnabled: false }).result
    expect(turn()[1].link).toMatchObject({ editorScreenshotEnabled: false })
    expect(mock.save).toHaveBeenLastCalledWith(
      's1',
      expect.objectContaining({ editorScreenshotEnabled: false })
    )

    mock.load.mockResolvedValue({ model: MODEL, editorScreenshotEnabled: false })
    await start().result
    const [, input] = mock.run.mock.calls[1] as unknown as [unknown, CodexTurnInput]
    expect(input.link).toMatchObject({ editorScreenshotEnabled: false })
  })

  it.each([
    ['read-only', { ue_get_actor: true, ue_set_property: false, ue_destroy_actor: false }, []],
    [
      'ask',
      { ue_get_actor: true, ue_set_property: false, ue_destroy_actor: false },
      ['ue_set_property', 'ue_destroy_actor']
    ],
    [
      'auto-edit',
      { ue_get_actor: true, ue_set_property: true, ue_destroy_actor: false },
      ['ue_destroy_actor']
    ],
    ['yolo', { ue_get_actor: true, ue_set_property: true, ue_destroy_actor: true }, []]
  ] as const)('%s 档下盒子工具的审批和盒子助手一样', async (mode, expected, asked) => {
    mock.requestApproval.mockResolvedValue('reject')
    await start({}, {}, mode).result
    const [, , host] = turn()
    for (const [name, allowed] of Object.entries(expected)) {
      const call = { id: name, name, args: {} }
      expect(await host.approveBoxTool(call, new AbortController().signal)).toBe(allowed)
    }
    expect(mock.requestApproval.mock.calls.map(([request]) => request.toolName)).toEqual(asked)
  })

  it('/goal 这类盒子自己的命令按码拒绝，占位照样放掉', async () => {
    const { result } = start({ prompt: '/goal 做完它' })
    expect(await result).toMatchObject({ success: false, code: 'CODEX_COMMAND_UNSUPPORTED' })
    expect(mock.run).not.toHaveBeenCalled()
    expect(mock.release).toHaveBeenCalledWith('s1')
  })

  it('停止没有被确认时保留占位，等原任务真正结束再释放', async () => {
    const drained = Promise.withResolvers<void>()
    const pendingStop = { done: drained.promise, retry: vi.fn() }
    mock.run.mockResolvedValueOnce({ error: '未确认', stopped: false, pendingStop })
    const current = start()
    expect(await current.result).toEqual({ success: false, error: '未确认', pendingStop: true })
    expect(current.run.pendingStop).toBe(pendingStop)
    expect(mock.release).not.toHaveBeenCalled()
    expect(current.sent()).not.toContain('agent-v3:stopped')
    expect(current.sent()).not.toContain('agent-v3:released')
    drained.resolve()
    await drained.promise
    expect(mock.release).toHaveBeenCalledOnce()
    expect(current.sent()).toContain('agent-v3:released')
  })

  it.each([
    ['yolo', 'read-only', true],
    ['yolo', 'auto-edit', true],
    ['auto-edit', 'ask', true],
    ['ask', 'read-only', false],
    ['ask', 'yolo', false]
  ] as const)('一轮跑到一半从 %s 换成 %s：停下 = %s', async (from, to, stops) => {
    let mode: CodexPermissionMode = from
    mock.run.mockImplementationOnce(async (_port, input: CodexTurnInput, host: CodexTurnHost) => {
      host.onModeApplied(input.mode())
      mode = to
      current.run.permissionChanged?.()
      current.run.permissionChanged?.()
      return { stopped: input.signal.aborted }
    })
    const current = start({}, {}, () => mode)
    await current.result
    expect(current.run.controller.signal.aborted).toBe(stops)
    expect(current.sent().filter((channel) => channel === 'agent-v3:notice')).toHaveLength(
      stops ? 1 : 0
    )
  })

  it('没装 Codex 按码报错；停止不算出错', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mock.run.mockRejectedValueOnce(new CodexNotInstalledError())
    expect(await start().result).toMatchObject({ success: false, code: 'CODEX_NOT_INSTALLED' })
    error.mockRestore()

    mock.run.mockImplementationOnce(async (_port, input: CodexTurnInput) => {
      stopped.run.controller.abort()
      input.signal.throwIfAborted()
    })
    const stopped = start()
    expect(await stopped.result).toEqual({ success: true, stopped: true })
    expect(stopped.sent()).toContain('agent-v3:stopped')
  })
})

describe('steerCodex', () => {
  it('拒绝其他工程的插话，不丢弃快照后继续发送', async () => {
    const steer = vi.fn()
    const run = {
      scope: {
        targetConnectionId: 'a',
        connectedProject: { projectName: 'A', projectPath: 'C:/A' }
      }
    } as ActiveAgentRun
    const result = await steerCodex(run, steer, {
      sessionId: 's1',
      message: '移动这个物体',
      editorSnapshot: { project: { projectName: 'B', projectPath: 'C:/B' } } as never
    })
    expect(result).toMatchObject({
      success: false,
      code: 'PROJECT_MISMATCH',
      errorParams: { snapshotProject: 'B', runProject: 'A' }
    })
    expect(steer).not.toHaveBeenCalled()
  })

  it('图片存成文件带过去；正在收尾就不收', async () => {
    const steer = vi.fn(async () => 'steer-1')
    const run = {} as ActiveAgentRun
    const args = { sessionId: 's1', message: '改成蓝色', images: [{}] as never }
    expect(await steerCodex(run, steer, args)).toEqual({ success: true, steerId: 'steer-1' })
    expect(steer).toHaveBeenCalledWith('改成蓝色', '<附件>\n\n改成蓝色', ['C:/tmp/a.png'])

    run.ending = true
    expect(await steerCodex(run, steer, args)).toMatchObject({
      success: false,
      code: 'NOT_RUNNING'
    })
    expect(steer).toHaveBeenCalledOnce()
  })
})
