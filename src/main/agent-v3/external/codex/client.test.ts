import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'

import { codexArgs, CodexClient } from './client'

it('RPC 回执丢失时释放等待，迟到的回执不会影响下一次请求', async () => {
  vi.useFakeTimers()
  const stdout = new PassThrough()
  const client = new CodexClient(
    { stdin: new PassThrough(), stdout, onExit: vi.fn(), kill: vi.fn() },
    { onNotification: vi.fn(), onRequest: vi.fn(), onExit: vi.fn() }
  )
  try {
    const failed = expect(client.request('initialize', {})).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(120_000)
    await failed
    const next = client.request('account/read', {})
    stdout.write('{"id":1,"result":"late"}\n{"id":2,"result":"ok"}\n')
    expect(await next).toBe('ok')
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    client.kill()
    vi.useRealTimers()
  }
})

it('启动双超时后按原请求号中断，第一次中断失败重试，不会中断同线程的新任务', async () => {
  vi.useFakeTimers()
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  const sent: { method: string; params: unknown }[] = []
  stdin.on('data', (chunk: Buffer) => sent.push(JSON.parse(chunk.toString())))
  const client = new CodexClient(
    { stdin, stdout, onExit: vi.fn(), kill: vi.fn() },
    { onNotification: vi.fn(), onRequest: vi.fn(), onExit: vi.fn() }
  )
  try {
    const params = { threadId: 'thread' }
    const timedOut = expect(client.request('turn/start', params)).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(120_000)
    await timedOut
    const next = client.request('turn/start', params)
    stdout.write('{"id":2,"result":{"turn":{"id":"new"}}}\n')
    expect(await next).toEqual({ turn: { id: 'new' } })
    stdout.write('{"id":1,"result":{"turn":{"id":"late","status":"inProgress"}}}\n')
    stdout.write('{"id":3,"error":{"message":"failed"}}\n')
    await vi.advanceTimersByTimeAsync(0)
    const expected = { method: 'turn/interrupt', params: { ...params, turnId: 'late' } }
    expect(sent.slice(2)).toMatchObject([expected, expected])
    stdout.write('{"id":4,"result":{}}\n')
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    client.kill()
    vi.useRealTimers()
  }
})

const MXC = ['-c', 'features.prefer_mxc=true', 'app-server']
const listed = (stage: string) => async (): Promise<string> =>
  `multi_agent    stable    true\nprefer_mxc    ${stage}    false\n`

describe('codexArgs', () => {
  it('Windows 上支持新沙盒就用它', async () => {
    expect(await codexArgs('codex', 'win32', listed('under development'))).toEqual(MXC)
  })

  it('不认识、已移除、问不出来的不带，带了旧版会启动失败', async () => {
    const plain = ['app-server']
    expect(await codexArgs('codex', 'win32', async () => 'multi_agent  stable  true')).toEqual(
      plain
    )
    expect(await codexArgs('codex', 'win32', listed('removed'))).toEqual(plain)
    expect(await codexArgs('codex', 'win32', () => Promise.reject(new Error('x')))).toEqual(plain)
  })

  it('别的系统不问', async () => {
    expect(await codexArgs('codex', 'darwin', listed('stable'))).toEqual(['app-server'])
  })
})
