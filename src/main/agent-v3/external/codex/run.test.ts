import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  BOX_MCP_SERVER,
  CLIENT_LINK_HEADER,
  clientLinkState,
  openClientLink
} from '../../capabilities/mcp/clientLinks'
import type { AgentV3Event } from '../../host/eventBridge'

import { CodexExitedError } from './client'
import {
  boxMcpKey,
  effortFor,
  runCodexTurn,
  type CodexSessionPort,
  type CodexSteer,
  type CodexTurnHost,
  type CodexTurnInput
} from './run'
import type { CodexThreadHandler, LoadedCodexThread } from './service'

const MODEL = {
  id: 'gpt-x',
  name: 'GPT X',
  efforts: ['low', 'medium', 'high'],
  defaultEffort: 'medium'
}

type Reply = (params: Record<string, unknown>) => unknown

interface Run {
  calls: Array<[string, Record<string, unknown>]>
  events: AgentV3Event[]
  host: CodexTurnHost
  result: ReturnType<typeof runCodexTurn>
  attached: Map<string, CodexThreadHandler>
  steer: Promise<CodexSteer>
  abort(): void
  methods(): string[]
  channels(): string[]
  notify(method: string, params?: Record<string, unknown>, threadId?: string): void
}

function setup(
  options: {
    replies?: Record<string, Reply>
    input?: Partial<CodexTurnInput>
    model?: typeof MODEL
    loaded?: Record<string, LoadedCodexThread>
    prepared?: { threadId: string; link: string }
  } = {}
): Run {
  const calls: Array<[string, Record<string, unknown>]> = []
  const takePrepared = vi.fn(async () => options.prepared ?? null)
  const loaded = new Map(Object.entries(options.loaded ?? {}))
  const attached = new Map<string, CodexThreadHandler>()
  const replies: Record<string, Reply> = {
    'thread/start': () => ({ thread: { id: 'new' } }),
    'thread/resume': () => ({}),
    'thread/fork': () => ({ thread: { id: 'copy' } }),
    'turn/start': () => ({ turn: { id: 'turn-1', status: 'inProgress' } }),
    ...options.replies
  }
  const port = {
    request: async (method: string, params: Record<string, unknown>) => {
      calls.push([method, params])
      return replies[method]?.(params)
    },
    attach: (threadId: string, handler: CodexThreadHandler) => {
      attached.set(threadId, handler)
      return () => attached.delete(threadId)
    },
    loadedThread: (id: string) => loaded.get(id),
    markLoaded: (id: string, thread: LoadedCodexThread) => loaded.set(id, thread),
    listModels: async () => [options.model ?? MODEL],
    takePrepared
  } as unknown as CodexSessionPort

  const events: AgentV3Event[] = []
  const controller = new AbortController()
  const steerable = Promise.withResolvers<CodexSteer>()
  const host = {
    emit: (event: AgentV3Event) => void events.push(event),
    requestApproval: vi.fn(),
    remembered: new Set<string>(),
    requestQuestion: vi.fn(),
    approveBoxTool: vi.fn(),
    saveThread: vi.fn(async () => undefined),
    onModeApplied: vi.fn(),
    onSteerable: vi.fn((steer: CodexSteer) => steerable.resolve(steer)),
    onEnding: vi.fn(),
    onHistoryLost: vi.fn()
  }
  const result = runCodexTurn(
    port,
    {
      sessionId: 'chat-1',
      model: MODEL.id,
      text: '你好',
      images: [],
      cwd: 'H:\\Game',
      link: { projectPath: 'H:\\Game' },
      mode: () => 'ask',
      thinkingLevel: 'auto',
      signal: controller.signal,
      ...options.input
    },
    host
  )
  return {
    calls,
    events,
    host,
    result,
    attached,
    abort: () => controller.abort(),
    steer: steerable.promise,
    methods: () => calls.map(([method]) => method),
    channels: () => events.map((event) => event.channel.replace('agent-v3:', '')),
    notify: (method: string, params: Record<string, unknown> = {}, threadId = 'new') =>
      attached.get(threadId)?.onNotification({ method, params: { threadId, ...params } })
  }
}

const completed = { turn: { id: 'turn-1', status: 'completed' } }

afterEach(() => vi.useRealTimers())

describe('runCodexTurn', () => {
  it.each(['ultra', 'persistent'])('把明确选择的 %s 交给 Codex 执行', async (effort) => {
    const model = { ...MODEL, id: 'gpt-6.3-astra', efforts: ['max', 'ultra', 'persistent'] }
    const run = setup({ model, input: { model: model.id, thinkingLevel: effort } })
    await run.steer
    run.notify('turn/completed', completed)
    await run.result
    expect(run.calls[1]).toMatchObject(['turn/start', { model: model.id, effort }])
  })

  it('新对话：开一条、存下 id、说完就结束', async () => {
    const run = setup({ input: { boxMcp: { url: 'http://127.0.0.1:1/', headers: { A: 'b' } } } })
    await run.steer
    run.notify('item/agentMessage/delta', { turnId: 'turn-1', itemId: 'm', delta: '好' })
    run.notify('turn/completed', completed)

    expect(await run.result).toEqual({ stopped: false })
    expect(run.host.saveThread).toHaveBeenCalledWith('new')
    expect(run.host.onEnding).toHaveBeenCalledOnce()
    expect(run.channels()).toEqual(['text', 'done'])
    expect(run.attached.size).toBe(0)
    expect(run.calls[0]).toMatchObject([
      'thread/start',
      {
        approvalPolicy: 'untrusted',
        config: {
          mcp_servers: {
            [BOX_MCP_SERVER]: {
              url: 'http://127.0.0.1:1/',
              http_headers: { A: 'b' },
              // 可撤销的改动 Codex 自己不问，只读对话里也直接做，所以每次都要它来问盒子
              default_tools_approval_mode: 'prompt'
            }
          }
        }
      }
    ])
    const { config } = run.calls[0][1] as {
      config: { mcp_servers: Record<string, { http_headers: Record<string, string> }> }
    }
    const link = config.mcp_servers[BOX_MCP_SERVER].http_headers[CLIENT_LINK_HEADER]
    expect(clientLinkState(link)).toEqual({ projectPath: 'H:\\Game' })
    expect(run.calls[1]).toMatchObject(['turn/start', { model: 'gpt-x', effort: 'medium' }])
  })

  it('提前开好的那条直接用，也存下 id', async () => {
    const link = openClientLink()
    const run = setup({ prepared: { threadId: 'early', link } })
    await run.steer
    run.notify('turn/completed', completed, 'early')
    await run.result
    expect(run.methods()).toEqual(['turn/start'])
    expect(run.host.saveThread).toHaveBeenCalledWith('early')
    expect(clientLinkState(link)).toEqual({ projectPath: 'H:\\Game' })
  })

  it('盒子重启后续上原来那条；还开着的直接说话', async () => {
    const resumed = setup({ input: { threadId: 'old' } })
    await resumed.steer
    resumed.notify('turn/completed', completed, 'old')
    await resumed.result
    expect(resumed.methods()).toEqual(['thread/resume', 'turn/start'])
    expect(resumed.host.saveThread).not.toHaveBeenCalled()

    // 中途换了工程、关了截图：对话已经开着，设置照样要换成这一轮的
    const link = openClientLink()
    const state = { projectPath: 'H:\\Other', editorScreenshotEnabled: false }
    const open = setup({
      input: { threadId: 'old', link: state },
      loaded: { old: { link, boxMcp: boxMcpKey({}) } }
    })
    await open.steer
    open.notify('turn/completed', completed, 'old')
    await open.result
    expect(open.methods()).toEqual(['turn/start'])
    expect(clientLinkState(link)).toEqual(state)
  })

  it('盒子 MCP 的令牌或端口变了就按新的重新打开；没变不重开', async () => {
    const stale = openClientLink()
    const before = { url: 'http://127.0.0.1:1/', headers: { Authorization: 'Bearer old' } }
    const boxMcp = { ...before, headers: { Authorization: 'Bearer new' } }
    const run = setup({
      input: { threadId: 'old', boxMcp },
      loaded: { old: { link: stale, boxMcp: boxMcpKey({ boxMcp: before }) } }
    })
    await run.steer
    run.notify('turn/completed', completed, 'old')
    await run.result
    expect(run.methods()).toEqual(['thread/unsubscribe', 'thread/resume', 'turn/start'])
    expect(run.calls[1][1]).toMatchObject({
      threadId: 'old',
      config: { mcp_servers: { [BOX_MCP_SERVER]: { http_headers: boxMcp.headers } } }
    })

    const same = setup({
      input: { threadId: 'old', boxMcp },
      loaded: { old: { link: openClientLink(), boxMcp: boxMcpKey({ boxMcp }) } }
    })
    await same.steer
    same.notify('turn/completed', completed, 'old')
    await same.result
    expect(same.methods()).toEqual(['turn/start'])
  })

  it('交给 Codex 的是哪一档就报哪一档', async () => {
    const run = setup({ input: { mode: () => 'yolo' } })
    await run.steer
    expect(run.host.onModeApplied).toHaveBeenCalledWith('yolo')
    expect(run.calls.at(-1)?.[1]).toMatchObject({ approvalPolicy: 'never' })
    run.notify('turn/completed', completed)
    await run.result
  })

  it('被 Codex 桌面版占着就复制一条接着聊，以后都用复制的', async () => {
    const run = setup({
      input: { threadId: 'old' },
      replies: {
        'thread/resume': () => {
          throw new Error('thread old already has an active writer')
        }
      }
    })
    await run.steer
    run.notify('turn/completed', completed, 'copy')
    await run.result
    expect(run.methods()).toEqual(['thread/resume', 'thread/fork', 'turn/start'])
    expect(run.host.saveThread).toHaveBeenCalledWith('copy')
    expect(run.host.onHistoryLost).not.toHaveBeenCalled()
  })

  it('原来那条被删了就新开一条并说明', async () => {
    const run = setup({
      input: { threadId: 'old' },
      replies: {
        'thread/resume': () => {
          throw new Error('no rollout found for thread id old')
        }
      }
    })
    await run.steer
    run.notify('turn/completed', completed)
    await run.result
    expect(run.host.onHistoryLost).toHaveBeenCalledOnce()
    expect(run.host.saveThread).toHaveBeenCalledWith('new')
  })

  it('续不上又说不清原因时报错，不能悄悄丢掉历史', async () => {
    const run = setup({
      input: { threadId: 'old' },
      replies: {
        'thread/resume': () => {
          throw new Error('disk is broken')
        }
      }
    })
    await expect(run.result).rejects.toThrow('disk is broken')
    expect(run.methods()).toEqual(['thread/resume'])
  })

  it('上一轮补发过来的用量不算进这一轮', async () => {
    const run = setup()
    await run.steer
    const tokenUsage = {
      last: { totalTokens: 1, inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 }
    }
    run.notify('thread/tokenUsage/updated', { turnId: 'turn-0', tokenUsage })
    expect(run.events).toEqual([])
    run.notify('turn/completed', completed)
    await run.result
  })

  it('插话的回执还原成用户原话', async () => {
    const run = setup()
    const steer = await run.steer
    const steerId = await steer('改成蓝色', '<附件>\n\n改成蓝色', [])
    expect(run.calls.at(-1)).toMatchObject([
      'turn/steer',
      { expectedTurnId: 'turn-1', clientUserMessageId: steerId }
    ])
    run.notify('item/started', {
      turnId: 'turn-1',
      item: {
        type: 'userMessage',
        id: 'u',
        clientId: steerId,
        content: [{ type: 'text', text: '<附件>\n\n改成蓝色' }]
      }
    })
    expect(run.events.at(-1)?.payload).toMatchObject({ text: '改成蓝色', steerId })
    run.notify('turn/completed', completed)
    await run.result
    expect(await steer('晚了', '晚了', [])).toBeNull()
  })

  it('插话没送进去就交还给调用方', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const run = setup({
      replies: {
        'turn/steer': () => {
          throw new Error('no active turn')
        }
      }
    })
    expect(await (await run.steer)('一句', '一句', [])).toBeNull()
    run.notify('turn/completed', completed)
    await run.result
    warn.mockRestore()
  })

  it('建线程时叫停，迟到的结果不写入会话，也不启动任务', async () => {
    vi.useFakeTimers()
    const thread = Promise.withResolvers<unknown>()
    const run = setup({ replies: { 'thread/start': () => thread.promise } })
    await vi.advanceTimersByTimeAsync(0)
    expect(run.methods()).toEqual(['thread/start'])
    run.abort()
    await expect(run.result).rejects.toMatchObject({ name: 'ToolAbortedError' })
    thread.resolve({ thread: { id: 'late' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(run.host.saveThread).not.toHaveBeenCalled()
    expect(run.methods()).not.toContain('turn/start')
  })

  it('上一轮迟到的启动和结束通知不会接管新一轮，保留新一轮先到的内容', async () => {
    vi.useFakeTimers()
    const start = Promise.withResolvers<unknown>()
    const run = setup({ replies: { 'turn/start': () => start.promise } })
    await vi.advanceTimersByTimeAsync(0)
    run.notify('turn/started', { turn: { id: 'old' } })
    run.notify('turn/completed', { turn: { id: 'old', status: 'interrupted' } })
    run.notify('turn/started', { turn: { id: 'turn-1' } })
    run.notify('item/agentMessage/delta', { turnId: 'turn-1', itemId: 'm', delta: '新' })
    start.resolve({ turn: { id: 'turn-1' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(run.host.onEnding).not.toHaveBeenCalled()
    expect(run.events.length).toBeGreaterThan(0)
    await (
      await run.steer
    )('继续', '继续', [])
    expect(run.calls.at(-1)?.[1].expectedTurnId).toBe('turn-1')
    run.notify('turn/completed', completed)
    expect(await run.result).toEqual({ stopped: false })
  })

  it('回执前收到的审批和提问等归属确认，只答复当前轮次', async () => {
    vi.useFakeTimers()
    const start = Promise.withResolvers<unknown>()
    const run = setup({ replies: { 'turn/start': () => start.promise } })
    await vi.advanceTimersByTimeAsync(0)
    const handler = run.attached.get('new')!
    const approval = (turnId: string): Promise<unknown> =>
      handler.onRequest({
        id: turnId,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'new', turnId, itemId: 'command' }
      })
    vi.mocked(run.host.requestApproval).mockResolvedValue('approve')
    vi.mocked(run.host.requestQuestion).mockResolvedValue({ action: 'accept', answers: ['a'] })
    const stale = expect(approval('old')).rejects.toThrow('Inactive')
    const current = approval('turn-1')
    const question = handler.onRequest({
      id: 5,
      method: 'item/tool/requestUserInput',
      params: { threadId: 'new', turnId: 'turn-1', itemId: 'item', questions: [{ id: 'q' }] }
    })
    expect(run.host.requestApproval).not.toHaveBeenCalled()
    start.resolve({ turn: { id: 'turn-1' } })
    await stale
    expect(await current).toEqual({ decision: 'accept' })
    expect(await question).toEqual({ answers: { q: { answers: ['a'] } } })
    expect(run.host.requestApproval).toHaveBeenCalledOnce()
    run.notify('turn/completed', completed)
    await run.result
  })

  it('启动回执丢失时用完整的开始和结束通知收尾，保留输出且不重复中断', async () => {
    vi.useFakeTimers()
    const start = Promise.withResolvers<unknown>()
    const run = setup({ replies: { 'turn/start': () => start.promise } })
    await vi.advanceTimersByTimeAsync(0)
    run.notify('turn/started', { turn: { id: 'turn-1' } })
    run.notify('item/agentMessage/delta', { turnId: 'turn-1', itemId: 'm', delta: '输出' })
    run.notify('turn/completed', completed)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await run.result).toEqual({ stopped: false })
    expect(run.events.length).toBeGreaterThan(1)
    expect(run.attached.size).toBe(0)
    start.reject(new Error('timeout'))
    await vi.advanceTimersByTimeAsync(0)
    expect(run.host.onEnding).toHaveBeenCalledOnce()
    expect(run.methods()).not.toContain('turn/interrupt')
  })

  it('停止时立即结束等待归属的审批，不再弹窗', async () => {
    vi.useFakeTimers()
    const run = setup({ replies: { 'turn/start': () => new Promise(() => {}) } })
    await vi.advanceTimersByTimeAsync(0)
    const request = run.attached.get('new')!.onRequest({
      id: 1,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'new', turnId: 'turn-1' }
    })
    run.abort()
    await expect(request).rejects.toThrow('Inactive')
    await vi.advanceTimersByTimeAsync(5000)
    const result = await run.result
    expect(result.stopped).toBe(false)
    expect(result.pendingStop).toBeDefined()
    run.notify('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } })
    await result.pendingStop!.done
    expect(run.attached.size).toBe(0)
    expect(run.host.requestApproval).not.toHaveBeenCalled()
  })

  it('同一线程有两轮回包时不能猜归属，即使旧任务先完成也只回放回执认领的内容', async () => {
    vi.useFakeTimers()
    const start = Promise.withResolvers<unknown>()
    const run = setup({ replies: { 'turn/start': () => start.promise } })
    await vi.advanceTimersByTimeAsync(0)
    run.notify('turn/started', { turn: { id: 'old' } })
    run.notify('turn/completed', { turn: { id: 'old', status: 'completed' } })
    run.notify('item/agentMessage/delta', { turnId: 'turn-1', itemId: 'm', delta: '新' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(run.host.onEnding).not.toHaveBeenCalled()
    start.resolve({ turn: { id: 'turn-1' } })
    await run.steer
    expect(run.events.length).toBeGreaterThan(0)
    run.notify('turn/completed', completed)
    expect(await run.result).toEqual({ stopped: false })
    expect(run.host.onEnding).toHaveBeenCalledOnce()
  })

  it('已收到启动通知后回执超时，先中断正在运行的任务再释放', async () => {
    vi.useFakeTimers()
    const start = Promise.withResolvers<unknown>()
    const run = setup({ replies: { 'turn/start': () => start.promise } })
    await vi.advanceTimersByTimeAsync(0)
    run.notify('turn/started', { turn: { id: 'active' } })
    start.reject(new Error('timeout'))
    await expect(run.result).rejects.toThrow('timeout')
    expect(run.calls.at(-1)).toEqual(['turn/interrupt', { threadId: 'new', turnId: 'active' }])
    expect(run.attached.size).toBe(0)
  })

  it('启动回执超时且中断失败，继续等待真实终态而不是释放并允许重试', async () => {
    vi.useFakeTimers()
    const start = Promise.withResolvers<unknown>()
    const run = setup({
      replies: {
        'turn/start': () => start.promise,
        'turn/interrupt': () => Promise.reject(new Error('failed'))
      }
    })
    await vi.advanceTimersByTimeAsync(0)
    run.notify('turn/started', { turn: { id: 'late' } })
    start.reject(new Error('timeout'))
    const result = await run.result
    expect(result.pendingStop).toBeDefined()
    expect(run.attached.size).toBe(1)
    run.notify('turn/completed', { turn: { id: 'late', status: 'completed' } })
    await result.pendingStop!.done
    expect(run.attached.size).toBe(0)
    expect(run.channels()).toEqual(['error'])
  })

  it('没有启动编号时保留占位，迟到的回执只触发一次中断', async () => {
    vi.useFakeTimers()
    const start = Promise.withResolvers<unknown>()
    const run = setup({ replies: { 'turn/start': () => start.promise } })
    await vi.advanceTimersByTimeAsync(0)
    expect(run.methods()).toContain('turn/start')
    run.abort()
    await vi.advanceTimersByTimeAsync(5000)
    const result = await run.result
    expect(result.stopped).toBe(false)
    expect(result.pendingStop).toBeDefined()
    expect(run.attached.size).toBe(1)
    start.resolve({ turn: { id: 'late' } })
    await vi.advanceTimersByTimeAsync(0)
    await result.pendingStop!.done
    expect(run.attached.size).toBe(0)
    expect(run.calls.at(-1)).toEqual(['turn/interrupt', { threadId: 'new', turnId: 'late' }])
    expect(run.methods().filter((name) => name === 'turn/interrupt')).toHaveLength(1)
    expect(run.channels()).toEqual(['error'])
    expect(run.host.onSteerable).not.toHaveBeenCalled()
  })

  it('停止后才收到输出和终态，不转发内容，收到匹配终态才释放', async () => {
    vi.useFakeTimers()
    const run = setup({ replies: { 'turn/start': () => new Promise(() => {}) } })
    await vi.advanceTimersByTimeAsync(0)
    run.abort()
    await vi.advanceTimersByTimeAsync(5000)
    const result = await run.result
    const released = vi.fn()
    void result.pendingStop!.done.then(released)
    run.notify('item/agentMessage/delta', { turnId: 't', itemId: 'm', delta: '迟到' })
    run.notify('turn/completed', { turn: { id: 'old', status: 'completed' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(released).not.toHaveBeenCalled()
    run.notify('turn/completed', { turn: { id: 't', status: 'interrupted' } })
    await result.pendingStop!.done
    expect(run.attached.size).toBe(0)
    expect(run.channels()).toEqual(['error'])
  })

  it('启动被明确拒绝才解除无编号的等待', async () => {
    vi.useFakeTimers()
    const start = Promise.withResolvers<unknown>()
    const run = setup({ replies: { 'turn/start': () => start.promise } })
    await vi.advanceTimersByTimeAsync(0)
    run.abort()
    await vi.advanceTimersByTimeAsync(5000)
    const result = await run.result
    expect(result.pendingStop).toBeDefined()
    start.reject(new Error('rejected'))
    await result.pendingStop!.done
    expect(run.attached.size).toBe(0)
    expect(run.methods()).not.toContain('turn/interrupt')
  })

  it('启动通知比回执先到时，叫停立即中断', async () => {
    vi.useFakeTimers()
    const run = setup({ replies: { 'turn/start': () => new Promise(() => {}) } })
    await vi.advanceTimersByTimeAsync(0)
    run.abort()
    run.notify('turn/started', { turn: { id: 'turn-1' } })
    expect(run.methods()).toContain('turn/interrupt')
    await vi.advanceTimersByTimeAsync(5000)
    expect(await run.result).toEqual({ stopped: true })
  })

  it('停止：等 Codex 收尾；它不吭声就过几秒算停', async () => {
    const polite = setup()
    await polite.steer
    polite.abort()
    polite.notify('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } })
    expect(await polite.result).toEqual({ stopped: true })
    expect(polite.methods()).toContain('turn/interrupt')
    expect(polite.channels()).toEqual(['stopped'])

    vi.useFakeTimers()
    const silent = setup()
    await silent.steer
    silent.abort()
    await vi.advanceTimersByTimeAsync(5000)
    expect(await silent.result).toEqual({ stopped: true })
    expect(silent.channels()).toEqual(['stopped'])
  })

  it.each(['retry', 'exit', 'completed'])('中断失败后仍然等确认，通过 %s 才释放', async (how) => {
    vi.useFakeTimers()
    const stop = vi.fn().mockRejectedValueOnce(new Error('refused')).mockResolvedValue({})
    const run = setup({ replies: { 'turn/interrupt': stop } })
    await run.steer
    run.abort()
    await vi.advanceTimersByTimeAsync(5000)
    const result = await run.result
    expect(result.stopped).toBe(false)
    expect(result.error).toContain('未能确认')
    expect(run.channels()).toEqual(['error'])
    expect(run.attached.size).toBe(1)
    expect(result.pendingStop).toBeDefined()
    run.notify('item/agentMessage/delta', { turnId: 'turn-1', itemId: 'm', delta: '晚到' })
    if (how === 'retry') {
      result.pendingStop!.retry()
      expect(stop).toHaveBeenCalledTimes(2)
    } else if (how === 'exit') {
      run.attached.get('new')!.onExit(new CodexExitedError('closed'))
    } else {
      run.notify('turn/completed', completed)
    }
    await result.pendingStop!.done
    expect(run.attached.size).toBe(0)
    expect(run.channels()).toEqual(['error'])
  })

  it('中断仍在路上时不提前报成功，迟到的回执释放占位', async () => {
    vi.useFakeTimers()
    const ack = Promise.withResolvers<void>()
    const run = setup({ replies: { 'turn/interrupt': () => ack.promise } })
    await run.steer
    run.abort()
    await vi.advanceTimersByTimeAsync(5000)
    const result = await run.result
    expect(result.pendingStop).toBeDefined()
    expect(run.channels()).toEqual(['error'])
    ack.resolve()
    await result.pendingStop!.done
    expect(run.attached.size).toBe(0)
  })

  it('Codex 进程没了，这一轮报错收尾', async () => {
    const run = setup()
    await run.steer
    run.attached.get('new')?.onExit(new CodexExitedError('crashed'))
    expect(await run.result).toEqual({ stopped: false, error: 'crashed' })
    expect(run.channels()).toEqual(['error'])
  })
})

it('没有的思考档位用离它最近的', () => {
  expect(effortFor('high', MODEL)).toBe('high')
  expect(effortFor('off', MODEL)).toBe('low')
  expect(effortFor('max', MODEL)).toBe('high')
  expect(effortFor('max', { ...MODEL, efforts: ['low', 'high', 'ultra'] })).toBe('high')
  expect(effortFor('xhigh', { ...MODEL, efforts: ['high', 'persistent'] })).toBe('high')
  expect(effortFor('persistent', { ...MODEL, efforts: ['max', 'ultra'] })).toBe('max')
  expect(effortFor('ultra', { ...MODEL, efforts: ['persistent', 'high'] })).toBe('high')
  expect(effortFor('auto', MODEL)).toBe('medium')
  expect(effortFor('high', undefined)).toBeUndefined()
})
