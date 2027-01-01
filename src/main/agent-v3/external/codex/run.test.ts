import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AgentV3Event } from '../../host/eventBridge'

import { CodexExitedError } from './client'
import {
  effortFor,
  runCodexTurn,
  type CodexSessionPort,
  type CodexSteer,
  type CodexTurnHost,
  type CodexTurnInput
} from './run'
import type { CodexThreadHandler } from './service'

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
    loaded?: string[]
    prepared?: string
  } = {}
): Run {
  const calls: Array<[string, Record<string, unknown>]> = []
  const takePrepared = vi.fn(async () => options.prepared ?? null)
  const loaded = new Set(options.loaded)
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
    isLoaded: (id: string) => loaded.has(id),
    markLoaded: (id: string) => loaded.add(id),
    listModels: async () => [options.model ?? MODEL],
    takePrepared
  } as unknown as CodexSessionPort

  const events: AgentV3Event[] = []
  const controller = new AbortController()
  const steerable = Promise.withResolvers<CodexSteer>()
  const host = {
    emit: (event: AgentV3Event) => void events.push(event),
    requestApproval: vi.fn(),
    requestQuestion: vi.fn(),
    saveThread: vi.fn(async () => undefined),
    onSteerable: (steer: CodexSteer) => steerable.resolve(steer),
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
        config: { mcp_servers: { gdbox: { url: 'http://127.0.0.1:1/', http_headers: { A: 'b' } } } }
      }
    ])
    expect(run.calls[1]).toMatchObject(['turn/start', { model: 'gpt-x', effort: 'medium' }])
  })

  it('提前开好的那条直接用，也存下 id', async () => {
    const run = setup({ prepared: 'early' })
    await run.steer
    run.notify('turn/completed', completed, 'early')
    await run.result
    expect(run.methods()).toEqual(['turn/start'])
    expect(run.host.saveThread).toHaveBeenCalledWith('early')
  })

  it('盒子重启后续上原来那条；还开着的直接说话', async () => {
    const resumed = setup({ input: { threadId: 'old' } })
    await resumed.steer
    resumed.notify('turn/completed', completed, 'old')
    await resumed.result
    expect(resumed.methods()).toEqual(['thread/resume', 'turn/start'])
    expect(resumed.host.saveThread).not.toHaveBeenCalled()

    const open = setup({ input: { threadId: 'old' }, loaded: ['old'] })
    await open.steer
    open.notify('turn/completed', completed, 'old')
    await open.result
    expect(open.methods()).toEqual(['turn/start'])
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
