/** @vitest-environment node */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { CodexTurnHost, CodexTurnInput } from '../agent-v3/external/codex/run'
import type { SessionProjectScope } from '../agent-v3/core/sessionScope'

const mock = vi.hoisted(() => ({
  run: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  release: vi.fn(),
  notify: vi.fn(),
  mcpRunning: true,
  documents: ''
}))

vi.mock('electron', () => ({
  app: { getPath: () => mock.documents, getVersion: () => '1.0.0' },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeListener: vi.fn() }
}))
vi.mock('../agent-v3/external/codex/run', () => ({ runCodexTurn: mock.run }))
vi.mock('../agent-v3/capabilities/mcp', () => ({
  mcpServerStatus: () => ({ running: mock.mcpRunning })
}))
vi.mock('../agent-v3/capabilities/mcp/hostStore', () => ({
  readHostSettings: async () => ({ token: 'secret' }),
  hostUrl: () => 'http://127.0.0.1:1/'
}))
vi.mock('../agent-v3/capabilities/mcp/McpServerHost', () => ({
  PROJECT_HEADER: 'x-unreal-box-project'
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
  scope: Partial<SessionProjectScope> = {}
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
      () => 'ask'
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
        headers: {
          Authorization: 'Bearer secret',
          'x-unreal-box-project': encodeURIComponent(project)
        }
      }
    })
    expect(sent()).toEqual(['agent-v3:start', 'agent-v3:released'])
    expect(mock.release).toHaveBeenCalledWith('s1')
  })

  it('没归到工程的对话在 文档/Codex 里跑；盒子的 MCP 没开就不带', async () => {
    mock.mcpRunning = false
    await start().result
    expect(turn()[1].cwd).toBe(join(mock.documents, 'Codex'))
    expect(turn()[1].boxMcp).toBeUndefined()
  })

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

  it('/goal 这类盒子自己的命令按码拒绝，占位照样放掉', async () => {
    const { result } = start({ prompt: '/goal 做完它' })
    expect(await result).toMatchObject({ success: false, code: 'CODEX_COMMAND_UNSUPPORTED' })
    expect(mock.run).not.toHaveBeenCalled()
    expect(mock.release).toHaveBeenCalledWith('s1')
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
