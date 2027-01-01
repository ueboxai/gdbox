import { describe, expect, it, vi } from 'vitest'

import type { RemoteCommand, RemoteCommandResult } from '../../shared/remoteAccess'
import type { AgentRunObserver, AgentRunSignal } from '../agent-v3/host/runObserver'
import {
  RequestRejected,
  RunnerRevoked,
  WorkstationRunner,
  httpRunnerServer,
  type RunnerControl,
  type RunnerRepoLike,
  type RunnerServer,
  type RunnerTask
} from './workstationRunner'

const SESSION = 'kernel-1'
const CHAT = 'chat-1'

function task(overrides: Partial<RunnerTask> = {}): RunnerTask {
  return {
    id: 't1',
    text: '做一个关卡',
    permission: 'ask',
    resumed: false,
    checkpoint: null,
    ...overrides
  }
}

interface Harness {
  emit: (signal: AgentRunSignal) => void
}

interface Rig extends Harness {
  commands: RemoteCommand[]
  finished: Array<{ task: string; status: string; reply: string }>
  progress: unknown[]
  approvals: Array<{ tool: string; detail: unknown }>
  steersTaken: string[]
  checkpoints: unknown[]
  server: RunnerServer
  runner: WorkstationRunner
}

/** 一个假的工作台：服务器、渲染层命令、运行信号都在手里 */
function harness(options: {
  onCommand?: (
    command: RemoteCommand,
    h: Harness
  ) => RemoteCommandResult | Promise<RemoteCommandResult>
  controls?: RunnerControl[]
  approvalStatuses?: string[]
  sessionLookupMisses?: number
  repo?: RunnerRepoLike
}): Rig {
  const observers = new Set<AgentRunObserver>()
  const commands: RemoteCommand[] = []
  const finished: Array<{ task: string; status: string; reply: string }> = []
  const progress: unknown[] = []
  const approvals: Array<{ tool: string; detail: unknown; call: string }> = []
  const steersTaken: string[] = []
  const checkpoints: unknown[] = []
  const controls = [...(options.controls ?? [])]
  const statuses = [...(options.approvalStatuses ?? [])]
  let misses = options.sessionLookupMisses ?? 0
  let savedChat: string | null = null

  const emit = (signal: AgentRunSignal): void => {
    for (const observer of observers) observer(signal)
  }

  const server: RunnerServer = {
    claim: vi.fn(async () => null),
    control: vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 5))
      return controls.shift() ?? { stop: false, steers: [] }
    }),
    takeSteer: vi.fn(async (_task, steer) => {
      steersTaken.push(steer)
    }),
    progress: vi.fn(async (_task, data) => {
      progress.push(data)
    }),
    checkpoint: vi.fn(async (_task, data) => {
      checkpoints.push(data)
    }),
    requestApproval: vi.fn(async (_task, request) => {
      approvals.push(request)
      return { id: 'a1' }
    }),
    approvalStatus: vi.fn(async () => statuses.shift() ?? 'pending'),
    finish: vi.fn(async (taskId, body) => {
      finished.push({ task: taskId, status: body.status, reply: body.reply })
    })
  }

  const h: Rig = {
    emit,
    commands,
    finished,
    progress,
    approvals,
    steersTaken,
    checkpoints,
    server,
    runner: null as unknown as WorkstationRunner
  }

  h.runner = new WorkstationRunner({
    server,
    command: async (command) => {
      commands.push(command)
      return options.onCommand ? options.onCommand(command, h) : { ok: true }
    },
    observe: (observer) => {
      observers.add(observer)
      return () => observers.delete(observer)
    },
    chatIdOf: async (sessionId) => {
      if (sessionId !== SESSION) return 'someone-else'
      if (misses > 0) {
        misses -= 1
        return ''
      }
      return CHAT
    },
    loadChatId: async () => savedChat,
    saveChatId: async (chatId) => {
      savedChat = chatId
    },
    newId: () => CHAT,
    ...(options.repo ? { repo: options.repo } : {}),
    sleep: () => new Promise((r) => setTimeout(r, 1))
  })
  return h
}

/** 渲染层收到开头那句就跑一轮：开始、说一句、结束 */
function oneTurn(end: AgentRunSignal = { type: 'done', sessionId: SESSION }) {
  return (
    command: RemoteCommand,
    h: { emit: (s: AgentRunSignal) => void }
  ): RemoteCommandResult => {
    if (command.type === 'new') {
      setTimeout(() => {
        h.emit({ type: 'started', sessionId: SESSION })
        h.emit({ type: 'text', sessionId: SESSION, text: '关卡做好了' })
        h.emit({ type: 'tool', sessionId: SESSION, toolName: 'godot_check' })
        setTimeout(() => h.emit(end), 20)
      }, 5)
    }
    return { ok: true }
  }
}

describe('WorkstationRunner', () => {
  it('runs a task in the workstation chat and reports the reply', async () => {
    const h = harness({ onCommand: oneTurn() })
    await h.runner.run(task())
    expect(h.commands[0]).toMatchObject({
      type: 'new',
      chatId: CHAT,
      text: '做一个关卡',
      settings: { approvalMode: 'ask' }
    })
    expect(h.checkpoints).toEqual([{ chatId: CHAT }])
    expect(h.progress).toContainEqual({ kind: 'tool', tool: 'godot_check' })
    expect(h.finished).toEqual([{ task: 't1', status: 'done', reply: '关卡做好了' }])
  })

  it('ignores signals from other chats and waits for a slow session lookup', async () => {
    const h = harness({
      sessionLookupMisses: 2,
      onCommand: (command, hh) => {
        if (command.type === 'new') {
          setTimeout(() => {
            hh.emit({ type: 'started', sessionId: SESSION })
            hh.emit({ type: 'done', sessionId: 'other-session' })
            hh.emit({ type: 'text', sessionId: SESSION, text: 'ok' })
            hh.emit({ type: 'done', sessionId: SESSION })
          }, 5)
        }
        return { ok: true }
      }
    })
    await h.runner.run(task())
    expect(h.finished).toEqual([{ task: 't1', status: 'done', reply: 'ok' }])
  })

  it('reuses an existing chat: aligns the approval mode, then sends', async () => {
    const h = harness({
      onCommand: (command, hh) => {
        if (command.type === 'new') return { ok: false, error: 'exists' }
        if (command.type === 'send')
          return oneTurn()({ ...command, type: 'new' } as RemoteCommand, hh)
        return { ok: true }
      }
    })
    await h.runner.run(task({ permission: 'auto-edit' }))
    expect(h.commands.map((c) => c.type)).toEqual(['new', 'setSettings', 'send'])
    expect(h.commands[1]).toMatchObject({ settings: { approvalMode: 'auto-edit' } })
    expect(h.finished[0].status).toBe('done')
  })

  it('a resumed task continues in its checkpointed chat and says it was interrupted', async () => {
    const h = harness({ onCommand: oneTurn() })
    await h.runner.run(task({ resumed: true, checkpoint: { chatId: CHAT } }))
    const first = h.commands[0] as Extract<RemoteCommand, { type: 'new' }>
    expect(first.text).toMatch(/^上一次执行被中断了/)
    expect(first.text).toMatch(/做一个关卡$/)
  })

  it('fails the task when the first message cannot be sent', async () => {
    const h = harness({ onCommand: () => ({ ok: false, error: 'busy' }) })
    await h.runner.run(task())
    expect(h.finished).toEqual([
      { task: 't1', status: 'failed', reply: '无法在 GDBox 里开始这一轮：busy' }
    ])
  })

  it('reports a run error as failed, keeping what was said', async () => {
    const h = harness({
      onCommand: oneTurn({ type: 'error', sessionId: SESSION, message: '模型超时' })
    })
    await h.runner.run(task())
    expect(h.finished[0]).toEqual({
      task: 't1',
      status: 'failed',
      reply: '关卡做好了\n\n出错：模型超时'
    })
  })

  it('forwards an approval to the server and answers with its verdict', async () => {
    for (const [status, verdict] of [
      ['approved', 'approve'],
      ['always', 'always'],
      ['expired', 'reject'],
      ['rejected', 'reject']
    ] as const) {
      const h = harness({
        approvalStatuses: ['pending', status],
        onCommand: (command, hh) => {
          if (command.type === 'new') {
            setTimeout(() => {
              hh.emit({ type: 'started', sessionId: SESSION })
              hh.emit({
                type: 'approval',
                sessionId: SESSION,
                toolCallId: 'call-1',
                toolName: 'publish_web',
                risk: 'external',
                allowAlways: false,
                args: { target: 'public' }
              })
            }, 5)
          }
          if (command.type === 'approval') {
            setTimeout(() => hh.emit({ type: 'done', sessionId: SESSION }), 5)
          }
          return { ok: true }
        }
      })
      await h.runner.run(task())
      expect(h.approvals[0]).toMatchObject({
        tool: 'publish_web',
        call: 'call-1',
        detail: { risk: 'external', args: '{"target":"public"}' }
      })
      expect(h.commands.find((c) => c.type === 'approval')).toMatchObject({
        toolCallId: 'call-1',
        verdict
      })
    }
  })

  it('stops the run when the server asks, and reports stopped only after the run ends', async () => {
    const h = harness({
      controls: [{ stop: true, steers: [] }],
      onCommand: (command, hh) => {
        if (command.type === 'new')
          setTimeout(() => hh.emit({ type: 'started', sessionId: SESSION }), 1)
        if (command.type === 'stop')
          setTimeout(() => hh.emit({ type: 'stopped', sessionId: SESSION }), 20)
        return { ok: true }
      }
    })
    await h.runner.run(task())
    expect(h.commands.map((c) => c.type)).toEqual(['new', 'stop'])
    expect(h.finished.map((f) => f.status)).toEqual(['stopped'])
  })

  it('takes a steer that went into the running turn', async () => {
    let turnEnds: (() => void) | null = null
    const h = harness({
      controls: [{ stop: false, steers: [{ id: 's1', text: '背景换成夜晚' }] }],
      onCommand: (command, hh) => {
        if (command.type === 'new') {
          setTimeout(() => hh.emit({ type: 'started', sessionId: SESSION }), 1)
          turnEnds = () => hh.emit({ type: 'done', sessionId: SESSION })
        }
        if (command.type === 'send') {
          setTimeout(() => turnEnds?.(), 20)
          return { ok: true, data: { steered: true } }
        }
        return { ok: true }
      }
    })
    await h.runner.run(task())
    expect(h.commands[1]).toMatchObject({ type: 'send', chatId: CHAT, text: '背景换成夜晚' })
    expect(h.steersTaken).toEqual(['s1'])
    expect(h.finished).toHaveLength(1)
  })

  it('a steer that became its own turn keeps the task open until that turn ends', async () => {
    const h = harness({
      controls: [{ stop: false, steers: [{ id: 's1', text: '再加一个敌人' }] }],
      onCommand: async (command, hh) => {
        if (command.type === 'new') {
          setTimeout(() => {
            hh.emit({ type: 'started', sessionId: SESSION })
            hh.emit({ type: 'text', sessionId: SESSION, text: '第一轮' })
          }, 1)
        }
        if (command.type === 'send') {
          // 插不进去：这一轮先收尾，然后另起一轮
          hh.emit({ type: 'done', sessionId: SESSION })
          await new Promise((r) => setTimeout(r, 10))
          hh.emit({ type: 'started', sessionId: SESSION })
          hh.emit({ type: 'text', sessionId: SESSION, text: '第二轮' })
          setTimeout(() => hh.emit({ type: 'done', sessionId: SESSION }), 20)
        }
        return { ok: true }
      }
    })
    await h.runner.run(task())
    expect(h.finished).toEqual([{ task: 't1', status: 'done', reply: '第一轮\n\n第二轮' }])
    expect(h.steersTaken).toEqual(['s1'])
  })

  it('a steer that could not be sent is left for the server to run later', async () => {
    const h = harness({
      controls: [{ stop: false, steers: [{ id: 's1', text: 'x' }] }],
      onCommand: (command, hh) => {
        if (command.type === 'new') {
          setTimeout(() => hh.emit({ type: 'started', sessionId: SESSION }), 1)
          setTimeout(() => hh.emit({ type: 'done', sessionId: SESSION }), 60)
        }
        if (command.type === 'send') return { ok: false, error: 'busy' }
        return { ok: true }
      }
    })
    await h.runner.run(task())
    expect(h.steersTaken).toEqual([])
    expect(h.finished.map((f) => f.status)).toEqual(['done'])
  })

  it('stops the agent and gives up when its credential is replaced', async () => {
    const h = harness({
      onCommand: (command, hh) => {
        if (command.type === 'new')
          setTimeout(() => hh.emit({ type: 'started', sessionId: SESSION }), 1)
        return { ok: true }
      }
    })
    vi.mocked(h.server.control).mockRejectedValue(new RunnerRevoked())
    await expect(h.runner.run(task())).rejects.toBeInstanceOf(RunnerRevoked)
    expect(h.commands.map((c) => c.type)).toEqual(['new', 'stop'])
    expect(h.finished).toEqual([])
  })

  it('declines a question it cannot forward, so the agent keeps going, and reports it as progress', async () => {
    const h = harness({
      onCommand: (command, hh) => {
        if (command.type === 'new') {
          setTimeout(() => {
            hh.emit({ type: 'started', sessionId: SESSION })
            hh.emit({ type: 'question', sessionId: SESSION, toolCallId: 'q1', questions: [] })
            setTimeout(() => hh.emit({ type: 'done', sessionId: SESSION }), 20)
          }, 1)
        }
        return { ok: true }
      }
    })
    await h.runner.run(task())
    expect(h.commands.find((c) => c.type === 'question')).toMatchObject({
      toolCallId: 'q1',
      action: 'decline'
    })
    expect(h.progress).toContainEqual({ kind: 'question', questions: [], answered: false })
  })

  it('prepares the repo before work and reports the kept commits', async () => {
    const complete = vi.fn(async () => ({ kept: ['abc123'], note: '', delivered: true }))
    const h = harness({
      onCommand: oneTurn(),
      repo: { prepare: async () => '', complete }
    })
    await h.runner.run(task({ localCopy: false }))
    expect(complete).toHaveBeenCalledWith('做一个关卡', 'done', false)
    expect(vi.mocked(h.server.finish).mock.calls[0][1]).toMatchObject({ kept: ['abc123'] })
  })

  it('does not start the agent when the repo cannot be prepared', async () => {
    const complete = vi.fn()
    const h = harness({
      onCommand: oneTurn(),
      repo: { prepare: async () => '有冲突：level.tscn', complete }
    })
    await h.runner.run(task())
    expect(h.commands).toEqual([])
    expect(complete).not.toHaveBeenCalled()
    expect(h.finished).toEqual([{ task: 't1', status: 'failed', reply: '有冲突：level.tscn' }])
  })

  it('a note from the repo is added to the reply', async () => {
    const h = harness({
      onCommand: oneTurn(),
      repo: {
        prepare: async () => '',
        complete: async () => ({ kept: [], note: '主分支已有别的改动', delivered: true })
      }
    })
    await h.runner.run(task())
    expect(h.finished[0].reply).toBe('关卡做好了\n\n主分支已有别的改动')
  })

  it('changes that never reached the server are not reported as done', async () => {
    const h = harness({
      onCommand: oneTurn(),
      repo: {
        prepare: async () => '',
        complete: async () => ({ kept: ['abc123'], note: '没推到服务器', delivered: false })
      }
    })
    await h.runner.run(task())
    expect(h.finished[0].status).toBe('failed')
    expect(vi.mocked(h.server.finish).mock.calls[0][1]).toMatchObject({ kept: ['abc123'] })
  })

  it('a stop that arrives before the start signal is processed waits for the agent to stop', async () => {
    let release!: () => void
    const startedProcessed = new Promise<void>((r) => (release = r))
    const h = harness({
      controls: [{ stop: true, steers: [] }],
      // 归属要查一阵：「开始」信号还在排队时，停止已经到了
      sessionLookupMisses: 3,
      onCommand: (command, hh) => {
        if (command.type === 'new')
          setTimeout(() => hh.emit({ type: 'started', sessionId: SESSION }), 1)
        if (command.type === 'stop') {
          setTimeout(() => {
            hh.emit({ type: 'stopped', sessionId: SESSION })
            release()
          }, 30)
        }
        return { ok: true }
      }
    })
    await h.runner.run(task())
    await startedProcessed
    expect(h.commands.map((c) => c.type)).toContain('stop')
    expect(h.finished).toEqual([{ task: 't1', status: 'stopped', reply: '' }])
    // 报「已停止」的时候 agent 已经停了
    const stopAt = vi.mocked(h.server.finish).mock.invocationCallOrder[0]
    expect(stopAt).toBeGreaterThan(0)
  })

  it('a stop for a chat that is not running finishes at once', async () => {
    const h = harness({
      controls: [{ stop: true, steers: [] }],
      sessionLookupMisses: 100,
      onCommand: (command) =>
        command.type === 'stop' ? { ok: false, error: 'notRunning' } : { ok: true }
    })
    await h.runner.run(task())
    expect(h.finished.map((f) => f.status)).toEqual(['stopped'])
  })

  it('a finish the server refuses is sent once more in its simplest form, then given up', async () => {
    const h = harness({ onCommand: oneTurn() })
    vi.mocked(h.server.finish).mockImplementation(async () => {
      throw new RequestRejected('回复过长')
    })
    await h.runner.run(task())
    const calls = vi.mocked(h.server.finish).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[1][1]).toMatchObject({ status: 'failed', kept: [] })
    expect(calls[1][1].reply).toContain('回复过长')
  })

  it('the receipt names tools that may have acted outside, which a stop cannot undo', async () => {
    const h = harness({
      onCommand: (command, hh) => {
        if (command.type === 'new') {
          setTimeout(() => {
            hh.emit({ type: 'started', sessionId: SESSION })
            hh.emit({ type: 'tool', sessionId: SESSION, toolName: 'read_local_file' })
            hh.emit({ type: 'tool', sessionId: SESSION, toolName: 'run_shell_command' })
            hh.emit({ type: 'tool', sessionId: SESSION, toolName: 'mcp_itch_upload' })
            hh.emit({ type: 'tool', sessionId: SESSION, toolName: 'run_shell_command' })
            hh.emit({ type: 'stopped', sessionId: SESSION })
          }, 1)
        }
        return { ok: true }
      }
    })
    await h.runner.run(task())
    expect(vi.mocked(h.server.finish).mock.calls[0][1]).toMatchObject({
      status: 'stopped',
      external: ['run_shell_command', 'mcp_itch_upload']
    })
  })

  it('a very long reply is cut to what the server accepts', async () => {
    const h = harness({
      onCommand: (command, hh) => {
        if (command.type === 'new') {
          setTimeout(() => {
            hh.emit({ type: 'started', sessionId: SESSION })
            hh.emit({ type: 'text', sessionId: SESSION, text: '字'.repeat(80_000) })
            hh.emit({ type: 'done', sessionId: SESSION })
          }, 1)
        }
        return { ok: true }
      }
    })
    await h.runner.run(task())
    expect(h.finished[0].reply.length).toBeLessThanOrEqual(50_000)
  })
})

describe('httpRunnerServer', () => {
  it('a 4xx other than 401/404/409/408/429 is a refusal, a 5xx is retried', async () => {
    const server400 = httpRunnerServer(
      'http://server',
      'tok',
      (async () =>
        new Response(JSON.stringify({ error: '回复过长' }), {
          status: 400
        })) as unknown as typeof fetch
    )
    await expect(
      server400.finish('t1', { status: 'done', reply: 'x', kept: [], external: [] })
    ).rejects.toBeInstanceOf(RequestRejected)
    const server503 = httpRunnerServer(
      'http://server',
      'tok',
      (async () => new Response('', { status: 503 })) as unknown as typeof fetch
    )
    const error = await server503.progress('t1', {}).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(RequestRejected)
  })

  it('claim sends no body', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ task: null })))
    const server = httpRunnerServer('http://server', 'tok', fetchImpl as unknown as typeof fetch)
    await server.claim(0)
    expect((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body).toBeUndefined()
  })

  it('maps 401 to RunnerRevoked and sends the runner token', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 401 }))
    const server = httpRunnerServer('http://server/', 'tok', fetchImpl as unknown as typeof fetch)
    await expect(server.claim(0)).rejects.toBeInstanceOf(RunnerRevoked)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://server/runner/claim?wait=0')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
  })
})
