import { PassThrough } from 'node:stream'

import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'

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
        if (message.id !== undefined && message.method) {
          push({ id: message.id, result: replies[message.method] ?? {} })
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
    service.markLoaded('t1')
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(used.kill).not.toHaveBeenCalled()
  })

  it('提前开的对话只留一条，对得上才给，给出去就没了', async () => {
    const codex = fakeCodex({ 'thread/start': { thread: { id: 't1' } } })
    const service = serviceWith(codex)
    await Promise.all([service.prepare('a', {}), service.prepare('a', {})])
    expect(await service.takePrepared('b')).toBeNull()
    expect(await service.takePrepared('a')).toBe('t1')
    expect(await service.takePrepared('a')).toBeNull()
    expect(codex.sent.filter((message) => message.method === 'thread/start')).toHaveLength(1)

    await service.prepare('a', {})
    await service.prepare('b', {})
    expect(codex.sent.at(-1)).toMatchObject({
      method: 'thread/unsubscribe',
      params: { threadId: 't1' }
    })
    await service.shutdown()
    expect(await service.takePrepared('b')).toBeNull()
  })

  it('提前开失败不报错，下一次照常开', async () => {
    const service = serviceWith(fakeCodex(), null)
    await service.prepare('a', {})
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

  it('进程崩了：正在跑的收到通知，下一次重新拉起', async () => {
    const codex = fakeCodex()
    const service = serviceWith(codex)
    await service.request('ping', {})
    const running = handler()
    service.attach('t1', running)
    service.markLoaded('t1')
    codex.exit('crashed')
    expect(running.onExit).toHaveBeenCalledOnce()
    expect(service.isLoaded('t1')).toBe(false)
    await service.request('ping', {})
    expect(codex.spawn).toHaveBeenCalledTimes(2)
    await service.shutdown()
  })
})
