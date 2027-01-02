import { PassThrough } from 'node:stream'

import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { clientLinkState, openClientLink } from '../../capabilities/mcp/clientLinks'
import { runCodexTurn } from './run'

vi.mock('electron', () => ({ app: { getVersion: () => '0.0.0' } }))

import {
  CodexNotInstalledError,
  CodexService,
  type CodexServiceDeps,
  type CodexThreadHandler
} from './service'

interface Wire {
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: unknown
}

interface FakeCodex {
  sent: Wire[]
  kill: Mock
  spawn: Mock<CodexServiceDeps['spawn']>
  push(message: unknown): void
  exit(detail: string): void
}

/** 假的 `codex app-server`：按方法名回话，其余原样记下 */
function fakeCodex(replies: Record<string, unknown> = {}): FakeCodex {
  const sent: Wire[] = []
  const kill = vi.fn()
  let exit: (detail: string) => void = () => undefined
  const stdout = new PassThrough()
  const push = (message: unknown): void => void stdout.write(`${JSON.stringify(message)}\n`)
  const spawn = vi.fn(() => {
    const stdin = new PassThrough()
    stdin.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().trim().split('\n')) {
        const message = JSON.parse(line) as Wire
        sent.push(message)
        if (message.id !== undefined && message.method && message.method !== 'turn/start') {
          const reply = replies[message.method]
          if (reply instanceof Error) push({ id: message.id, error: { message: reply.message } })
          else push({ id: message.id, result: reply ?? {} })
        }
      }
    })
    return { stdin, stdout, kill, onExit: (listener: typeof exit) => void (exit = listener) }
  })
  return { sent, kill, spawn, push, exit: (detail: string) => exit(detail) }
}

const LOGGED_IN = { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
const MODELS = {
  data: [
    {
      id: 'gpt-x',
      displayName: 'GPT X',
      supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
      defaultReasoningEffort: 'low'
    },
    { id: 'internal', hidden: true }
  ]
}

function serviceWith(codex: FakeCodex, executable: string | null = 'codex'): CodexService {
  return new CodexService({
    locate: async () => executable,
    args: async () => ['app-server'],
    spawn: codex.spawn,
    version: () => '1.0.0'
  })
}

function handler(): CodexThreadHandler {
  return {
    onNotification: vi.fn(),
    onRequest: vi.fn(async () => ({ decision: 'accept' })),
    onExit: vi.fn()
  }
}

afterEach(() => vi.useRealTimers())

describe('CodexService', () => {
  it('先握手再问模型；隐藏的不列；十分钟内不重复问', async () => {
    const codex = fakeCodex({ 'account/read': LOGGED_IN, 'model/list': MODELS })
    const service = serviceWith(codex)
    expect(await service.listModels()).toEqual([
      { id: 'gpt-x', name: 'GPT X', efforts: ['low', 'high'], defaultEffort: 'low' }
    ])
    await service.listModels()
    expect(codex.sent.map((message) => message.method)).toEqual([
      'initialize',
      'initialized',
      'account/read',
      'model/list'
    ])
    await service.shutdown()
  })

  it('没装或没登录就是空清单', async () => {
    const missing = serviceWith(fakeCodex(), null)
    expect(await missing.listModels()).toEqual([])
    await expect(missing.request('thread/start', {})).rejects.toBeInstanceOf(CodexNotInstalledError)

    const loggedOut = serviceWith(
      fakeCodex({ 'account/read': { account: null, requiresOpenaiAuth: true } })
    )
    expect(await loggedOut.listModels()).toEqual([])
    await loggedOut.shutdown()
  })

  it('只问过模型的进程闲两分钟就关；跑过对话的留着，免得写锁被别人拿走', async () => {
    vi.useFakeTimers()
    const idle = fakeCodex({ 'account/read': LOGGED_IN, 'model/list': MODELS })
    await serviceWith(idle).listModels()
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(idle.kill).toHaveBeenCalledOnce()

    const used = fakeCodex({ 'account/read': LOGGED_IN, 'model/list': MODELS })
    const service = serviceWith(used)
    await service.listModels()
    service.markLoaded('t1', { link: 'l1', boxMcp: '' })
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(used.kill).not.toHaveBeenCalled()
  })

  it('清理重复预热、替换、退出和启动失败的 MCP 连接', async () => {
    const codex = fakeCodex({ 'thread/start': { thread: { id: 't1' } } })
    const service = serviceWith(codex)
    const first = openClientLink()
    await service.prepare('a', first, {})
    const duplicate = openClientLink()
    await service.prepare('a', duplicate, {})
    expect(clientLinkState(duplicate)).toBeUndefined()
    expect(clientLinkState(first)).toBeDefined()
    const second = openClientLink()
    await service.prepare('b', second, {})
    expect(clientLinkState(first)).toBeUndefined()
    const loaded = openClientLink()
    service.markLoaded('active', { link: loaded, boxMcp: '' })
    await service.shutdown()
    expect(clientLinkState(second)).toBeUndefined()
    expect(clientLinkState(loaded)).toBeUndefined()
    const failed = openClientLink()
    await serviceWith(fakeCodex(), null).prepare('c', failed, {})
    expect(clientLinkState(failed)).toBeUndefined()
  })

  it('提前开的对话只留一条，对得上才给，给出去就没了', async () => {
    const codex = fakeCodex({ 'thread/start': { thread: { id: 't1' } } })
    const service = serviceWith(codex)
    await Promise.all([service.prepare('a', 'l1', {}), service.prepare('a', 'l2', {})])
    expect(await service.takePrepared('b')).toBeNull()
    expect(await service.takePrepared('a')).toEqual({ threadId: 't1', link: 'l1' })
    expect(await service.takePrepared('a')).toBeNull()
    expect(codex.sent.filter((message) => message.method === 'thread/start')).toHaveLength(1)

    await service.prepare('a', 'l1', {})
    await service.prepare('b', 'l2', {})
    expect(codex.sent.at(-1)).toMatchObject({
      method: 'thread/unsubscribe',
      params: { threadId: 't1' }
    })
    await service.shutdown()
    expect(await service.takePrepared('b')).toBeNull()
  })

  it('提前开失败不报错，下一次照常开', async () => {
    const service = serviceWith(fakeCodex(), null)
    await service.prepare('a', 'l1', {})
    expect(await service.takePrepared('a')).toBeNull()
  })

  it('通知按对话分发，子线程的审批交给派它的那条', async () => {
    const codex = fakeCodex()
    const service = serviceWith(codex)
    await service.request('ping', {})
    const parent = handler()
    service.attach('t1', parent)

    codex.push({ method: 'turn/started', params: { threadId: 't1' } })
    codex.push({ method: 'turn/started', params: { threadId: 'other' } })
    codex.push({
      method: 'thread/started',
      params: { thread: { id: 'sub', parentThreadId: 't1' } }
    })
    codex.push({ id: 90, method: 'item/fileChange/requestApproval', params: { threadId: 'sub' } })
    codex.push({ id: 91, method: 'item/fileChange/requestApproval', params: { threadId: 'other' } })

    await vi.waitFor(() => expect(codex.sent.find((item) => item.id === 91)?.error).toBeDefined())
    expect(parent.onNotification).toHaveBeenCalledOnce()
    expect(parent.onRequest).toHaveBeenCalledOnce()
    expect(codex.sent.find((item) => item.id === 90)?.result).toEqual({ decision: 'accept' })
    await service.shutdown()
  })

  it('界面释放后才到的启动通知仍中断，重复通知和别的线程不受影响', async () => {
    const codex = fakeCodex()
    const service = serviceWith(codex)
    await service.request('ping', {})
    service.markLoaded('mine', { link: 'link', boxMcp: '' })
    service.attach('mine', handler())()
    for (const threadId of ['other', 'mine', 'mine']) {
      codex.push({ method: 'turn/started', params: { threadId, turn: { id: 'late' } } })
    }
    await vi.waitFor(() => expect(codex.sent.at(-1)?.method).toBe('turn/interrupt'))
    expect(codex.sent.filter((m) => m.method === 'turn/interrupt')).toMatchObject([
      { params: { threadId: 'mine', turnId: 'late' } }
    ])
    await service.shutdown()
  })

  it.each(['completed', 'before', 'after', 'reply'])(
    '超时重试时只中断仍在运行的旧任务，保留新任务和同批审批 %s',
    async (late) => {
      vi.useFakeTimers()
      const codex = fakeCodex()
      const service = serviceWith(codex)
      service.markLoaded('t', { link: openClientLink(), boxMcp: '' })
      const first = service.request('turn/start', { threadId: 't' })
      const expired = expect(first).rejects.toThrow('timed out')
      await vi.advanceTimersByTimeAsync(120_000)
      await expired
      const host = {
        emit: vi.fn(),
        requestApproval: vi.fn().mockResolvedValue('approve'),
        requestQuestion: vi.fn(),
        approveBoxTool: vi.fn(),
        remembered: new Set<string>(),
        saveThread: vi.fn(),
        onModeApplied: vi.fn(),
        onSteerable: vi.fn(),
        onEnding: vi.fn(),
        onHistoryLost: vi.fn()
      }
      const result = runCodexTurn(
        service,
        {
          sessionId: 'chat',
          model: 'gpt-x',
          text: '重试',
          images: [],
          threadId: 't',
          cwd: 'H:/Game',
          link: { projectPath: 'H:/Game' },
          mode: () => 'ask',
          thinkingLevel: 'auto',
          signal: new AbortController().signal
        },
        host
      )
      await vi.advanceTimersByTimeAsync(0)
      const starts = codex.sent.filter((m) => m.method === 'turn/start')
      expect(starts).toHaveLength(2)
      const notice = (status: string, id: string): void =>
        codex.push({
          method: status === 'completed' ? 'turn/completed' : 'turn/started',
          params: { threadId: 't', turn: { id, status } }
        })
      if (late === 'before' || late === 'completed') notice('inProgress', 'old')
      if (late === 'completed') notice('completed', 'old')
      await vi.advanceTimersByTimeAsync(2000)
      expect(host.onEnding).not.toHaveBeenCalled()
      codex.push({ id: starts[1].id, result: { turn: { id: 'new' } } })
      notice('inProgress', 'new')
      codex.push({
        method: 'item/commandExecution/requestApproval',
        id: 100,
        params: { threadId: 't', turnId: 'new', itemId: 'cmd' }
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(host.requestApproval).toHaveBeenCalledOnce()
      expect(codex.sent.find((m) => m.id === 100)?.result).toEqual({ decision: 'accept' })
      if (late === 'after') notice('inProgress', 'old')
      notice('completed', 'new')
      expect(await result).toEqual({ stopped: false })
      expect(host.onEnding).toHaveBeenCalledOnce()
      if (late === 'reply') codex.push({ id: starts[0].id, result: { turn: { id: 'old' } } })
      await vi.advanceTimersByTimeAsync(0)
      const stopped = codex.sent.filter((m) => m.method === 'turn/interrupt')
      expect(stopped.map((m) => m.params?.turnId)).toEqual(late === 'completed' ? [] : ['old'])
      await service.shutdown()
    }
  )

  it.each(['reply', 'notice', 'timeout'])(
    '叫停时只收到部分输出，迟到的启动 %s 中断被拒后仍保留会话',
    async (kind) => {
      vi.useFakeTimers()
      const codex = fakeCodex({ 'turn/interrupt': new Error('refused') })
      const service = serviceWith(codex)
      service.markLoaded('t', { link: openClientLink(), boxMcp: '' })
      const controller = new AbortController()
      const emit = vi.fn()
      const work = runCodexTurn(
        service,
        {
          sessionId: 's',
          threadId: 't',
          cwd: 'H:/A',
          model: 'gpt-x',
          text: '继续',
          images: [],
          link: { sessionId: 's' },
          mode: () => 'ask',
          thinkingLevel: 'auto',
          signal: controller.signal
        },
        {
          emit,
          requestApproval: vi.fn(),
          requestQuestion: vi.fn(),
          approveBoxTool: vi.fn(),
          remembered: new Set<string>(),
          saveThread: vi.fn(),
          onModeApplied: vi.fn(),
          onSteerable: vi.fn(),
          onEnding: vi.fn(),
          onHistoryLost: vi.fn()
        }
      )
      await vi.advanceTimersByTimeAsync(0)
      const id = codex.sent.find((message) => message.method === 'turn/start')!.id
      codex.push({
        method: 'item/agentMessage/delta',
        params: { threadId: 't', turnId: 'x', itemId: 'm', delta: '开始' }
      })
      controller.abort()
      await vi.advanceTimersByTimeAsync(kind === 'timeout' ? 120_001 : 5000)
      const result = await work
      expect(result.stopped).toBe(false)
      expect(emit).toHaveBeenCalledWith(
        expect.objectContaining({
          channel: 'agent-v3:error',
          payload: expect.objectContaining({ code: 'CODEX_STOP_UNCONFIRMED' })
        })
      )
      const released = vi.fn()
      void result.pendingStop!.done.then(released)
      const turn = { id: 'x', status: 'inProgress' }
      if (kind === 'notice') codex.push({ method: 'turn/started', params: { threadId: 't', turn } })
      else codex.push({ id, result: { turn } })
      await vi.advanceTimersByTimeAsync(0)
      expect(codex.sent.filter((m) => m.method === 'turn/interrupt')).toHaveLength(2)
      expect(released).not.toHaveBeenCalled()
      codex.push({
        method: 'turn/completed',
        params: { threadId: 't', turn: { id: 'x', status: 'interrupted' } }
      })
      await result.pendingStop!.done
      expect(released).toHaveBeenCalledOnce()
      expect(emit).toHaveBeenCalledTimes(1)
      await service.shutdown()
    }
  )

  it.each(['completed', 'interrupted', 'missing-ack', 'refused', 'delta-only', 'late-terminal'])(
    '上一轮 %s，迟到的通知不会污染下一轮无启动回执时的完整回答',
    async (previous) => {
      vi.useFakeTimers()
      const codex = fakeCodex(
        previous === 'refused' ? { 'turn/interrupt': new Error('refused') } : {}
      )
      const service = serviceWith(codex)
      service.markLoaded('t', { link: openClientLink(), boxMcp: '' })
      const host = {
        emit: vi.fn(),
        requestApproval: vi.fn(),
        requestQuestion: vi.fn(),
        approveBoxTool: vi.fn(),
        remembered: new Set<string>(),
        saveThread: vi.fn(),
        onModeApplied: vi.fn(),
        onSteerable: vi.fn(),
        onEnding: vi.fn(),
        onHistoryLost: vi.fn()
      }
      const start = (signal: AbortSignal): ReturnType<typeof runCodexTurn> =>
        runCodexTurn(
          service,
          {
            sessionId: 's',
            threadId: 't',
            cwd: 'H:/A',
            model: 'gpt-x',
            text: '继续',
            images: [],
            link: { sessionId: 's' },
            mode: () => 'ask',
            thinkingLevel: 'auto',
            signal
          },
          host
        )
      const notice = (id: string, status: string): void =>
        codex.push({
          method: status === 'inProgress' ? 'turn/started' : 'turn/completed',
          params: { threadId: 't', turn: { id, status } }
        })
      const controller = new AbortController()
      const old = start(controller.signal)
      await vi.advanceTimersByTimeAsync(0)
      const id = codex.sent.find((message) => message.method === 'turn/start')!.id
      const deltaOnly = previous === 'delta-only' || previous === 'late-terminal'
      if (deltaOnly) {
        codex.push({
          method: 'item/agentMessage/delta',
          params: { threadId: 't', turnId: 'old', itemId: 'm', delta: '旧内容' }
        })
      } else {
        if (previous !== 'missing-ack') codex.push({ id, result: { turn: { id: 'old' } } })
        notice('old', 'inProgress')
      }
      await vi.advanceTimersByTimeAsync(0)
      if (previous === 'completed') notice('old', 'completed')
      else controller.abort()
      if (previous === 'delta-only') notice('old', 'interrupted')
      await vi.advanceTimersByTimeAsync(5000)
      const result = await old
      if (previous === 'late-terminal') {
        expect(result.pendingStop).toBeDefined()
        notice('old', 'interrupted')
        await result.pendingStop!.done
      } else if (previous === 'refused') {
        expect(codex.sent.filter((message) => message.method === 'turn/interrupt')).toHaveLength(2)
        expect(result.stopped).toBe(false)
        expect(result.error).toContain('未能确认')
        expect(host.emit).toHaveBeenCalledWith(
          expect.objectContaining({ channel: 'agent-v3:error' })
        )
        expect(host.emit).not.toHaveBeenCalledWith(
          expect.objectContaining({ channel: 'agent-v3:stopped' })
        )
        expect(result.pendingStop).toBeDefined()
        notice('old', 'interrupted')
        await result.pendingStop!.done
      } else {
        expect(result).toEqual({ stopped: previous !== 'completed' })
      }
      expect(codex.kill).not.toHaveBeenCalled()
      host.emit.mockClear()
      const next = start(new AbortController().signal)
      await vi.advanceTimersByTimeAsync(0)
      notice('old', 'interrupted')
      codex.push({
        method: 'item/agentMessage/delta',
        params: { threadId: 't', turnId: 'old', itemId: 'm', delta: '旧内容' }
      })
      notice('new', 'inProgress')
      codex.push({
        method: 'item/agentMessage/delta',
        params: { threadId: 't', turnId: 'new', itemId: 'n', delta: '新内容' }
      })
      notice('new', 'completed')
      await vi.advanceTimersByTimeAsync(1000)
      expect(await next).toEqual({ stopped: false })
      expect(host.emit.mock.calls.map(([event]) => event.channel)).toEqual([
        'agent-v3:text',
        'agent-v3:done'
      ])
      expect(host.emit.mock.calls[0][0].payload.text).toBe('新内容')
      await service.shutdown()
    }
  )

  it('进程崩了：正在跑的收到通知，下一次重新拉起', async () => {
    const codex = fakeCodex()
    const service = serviceWith(codex)
    await service.request('ping', {})
    const running = handler()
    service.attach('t1', running)
    service.markLoaded('t1', { link: 'l1', boxMcp: '' })
    codex.exit('crashed')
    expect(running.onExit).toHaveBeenCalledOnce()
    expect(service.loadedThread('t1')).toBeUndefined()
    await service.request('ping', {})
    expect(codex.spawn).toHaveBeenCalledTimes(2)
    await service.shutdown()
  })
})
