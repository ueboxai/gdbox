import { EventEmitter } from 'node:events'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ipcHandlers = new Set<(...args: unknown[]) => void>()

vi.mock('electron', () => ({
  ipcMain: {
    on: (_channel: string, handler: (...args: unknown[]) => void) => {
      ipcHandlers.add(handler)
    },
    removeListener: (_channel: string, handler: (...args: unknown[]) => void) => {
      ipcHandlers.delete(handler)
    }
  }
}))

import {
  createApprovalRequester,
  resendPendingApprovals,
  resendPendingApprovalsTo,
  setApprovalMirrorResolver
} from './approvalChannel'
import type { ApprovalRequest } from '../core/approval'

function fakeSender(id: number): {
  id: number
  isDestroyed: () => boolean
  send: ReturnType<typeof vi.fn>
} {
  return { id, isDestroyed: () => false, send: vi.fn() }
}

function request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    sessionId: 'session-1',
    toolCallId: 'call-1',
    toolName: 'ue_actor_destroy',
    namespace: 'ue',
    risk: 'destructive',
    args: { path: '/Game/Foo' },
    allowAlways: true,
    allowForever: true,
    ...overrides
  }
}

/** 这个窗口最近收到的那张审批卡的编号 */
function cardOf(sender: { send: ReturnType<typeof vi.fn> }): string {
  const cards = sender.send.mock.calls.filter(
    ([channel]) => channel === 'agent-v3:approval-required'
  )
  return (cards.at(-1)?.[1] as { toolCallId: string }).toolCallId
}

/** 回复一次审批：模拟渲染层点了按钮 */
function reply(toolCallId: string, verdict: 'approve' | 'reject'): void {
  for (const handler of [...ipcHandlers]) {
    handler({} as never, { toolCallId, verdict })
  }
}

/**
 * 审批弹窗必须能在刷新之后补发。
 *
 * agent 跑在主进程，刷新只重启了界面：弹窗和它的状态没了，主进程还阻塞在
 * beforeToolCall 里等回复 —— 不补发就一直等到 5 分钟超时，然后按拒绝处理。
 * 用户看到的是「刷新之后卡住不动，最后说这一步被拒绝了」，而他没点过拒绝。
 */
describe('resendPendingApprovals', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    ipcHandlers.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('把还等着的那条重新发一遍，内容和第一次完全一致', () => {
    const sender = fakeSender(1)
    const pending = createApprovalRequester(sender as never)(request())

    expect(sender.send).toHaveBeenCalledTimes(1)
    expect(resendPendingApprovals(sender as never, ['session-1'])).toBe(1)
    expect(sender.send).toHaveBeenCalledTimes(2)
    expect(sender.send.mock.calls[1]).toEqual(sender.send.mock.calls[0])

    reply(cardOf(sender), 'approve')
    return expect(pending).resolves.toBe('approve')
  })

  it('用户已经点过的不再补发', async () => {
    const sender = fakeSender(1)
    const pending = createApprovalRequester(sender as never)(request())

    reply(cardOf(sender), 'reject')
    await expect(pending).resolves.toBe('reject')

    expect(resendPendingApprovals(sender as never, ['session-1'])).toBe(0)
  })

  it('不补发别的会话、也不补发别的窗口的审批', () => {
    const owner = fakeSender(1)
    const stranger = fakeSender(2)
    void createApprovalRequester(owner as never)(request())

    // 会话对不上
    expect(resendPendingApprovals(owner as never, ['session-2'])).toBe(0)
    // 窗口对不上：事件是往当初那个 webContents 发的，别的窗口认领只会弹出
    // 一个它根本没在跑的操作的确认框
    expect(resendPendingApprovals(stranger as never, ['session-1'])).toBe(0)
    expect(stranger.send).not.toHaveBeenCalled()

    reply(cardOf(owner), 'reject')
  })

  it('没有待审批时不发任何东西', () => {
    const sender = fakeSender(1)
    expect(resendPendingApprovals(sender as never, [])).toBe(0)
    expect(sender.send).not.toHaveBeenCalled()
  })
})

/**
 * 独立聊天窗口：一条会话显示在一个窗口里，这一轮却是另一个窗口发起的。
 * 确认框只弹在发起窗口的话，用户正看着的那个窗口里什么都没有。
 */
describe('审批镜像', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    ipcHandlers.clear()
  })

  afterEach(() => {
    setApprovalMirrorResolver(null)
    vi.useRealTimers()
  })

  it('镜像窗口收到同一条审批，落定之后两边一起收掉', async () => {
    const owner = fakeSender(1)
    const viewer = fakeSender(2)
    setApprovalMirrorResolver((sessionId) => (sessionId === 'session-1' ? [viewer as never] : []))

    const pending = createApprovalRequester(owner as never)(request())
    expect(viewer.send).toHaveBeenCalledWith(
      'agent-v3:approval-required',
      expect.objectContaining({ toolCallId: cardOf(owner) })
    )

    reply(cardOf(owner), 'approve')
    await expect(pending).resolves.toBe('approve')
    expect(viewer.send).toHaveBeenLastCalledWith('agent-v3:approval-settled', {
      sessionId: 'session-1',
      toolCallId: cardOf(owner),
      verdict: 'approve'
    })
    expect(owner.send).toHaveBeenLastCalledWith(
      'agent-v3:approval-settled',
      expect.objectContaining({ toolCallId: cardOf(owner) })
    )
  })

  it('解析器把发起窗口自己也算进来时不会发两遍', () => {
    const owner = fakeSender(1)
    setApprovalMirrorResolver(() => [owner as never])
    void createApprovalRequester(owner as never)(request())
    expect(owner.send).toHaveBeenCalledTimes(1)
    reply(cardOf(owner), 'reject')
  })

  it('解析器出错就只发给发起窗口，不耽误这一次审批', async () => {
    const owner = fakeSender(1)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    setApprovalMirrorResolver(() => {
      throw new Error('boom')
    })
    const pending = createApprovalRequester(owner as never)(request())
    expect(owner.send).toHaveBeenCalledTimes(1)
    reply(cardOf(owner), 'approve')
    await expect(pending).resolves.toBe('approve')
    error.mockRestore()
  })

  it('能把待审批补发给不是发起者的窗口', () => {
    const owner = fakeSender(1)
    const viewer = fakeSender(2)
    void createApprovalRequester(owner as never)(request())

    expect(resendPendingApprovalsTo(viewer as never, ['session-2'])).toBe(0)
    expect(resendPendingApprovalsTo(viewer as never, ['session-1'])).toBe(1)
    expect(viewer.send).toHaveBeenCalledWith(
      'agent-v3:approval-required',
      expect.objectContaining({ toolCallId: cardOf(owner) })
    )
    reply(cardOf(owner), 'reject')
  })
})

/** 有的厂商每轮都从同一个号开始编工具调用 id，两条对话会同时等在同一个号上 */
describe('两次审批的工具调用 id 相同', () => {
  it('各有各的编号，答一张不影响另一张', async () => {
    const sender = fakeSender(1)
    const ask = createApprovalRequester(sender as never)
    const first = ask(request())
    const firstCard = cardOf(sender)
    const second = ask(request({ sessionId: 'session-2', toolName: 'run_shell_command' }))
    const secondCard = cardOf(sender)
    expect(secondCard).not.toBe(firstCard)

    reply(firstCard, 'approve')
    await expect(first).resolves.toBe('approve')
    expect(resendPendingApprovals(sender as never, ['session-1', 'session-2'])).toBe(1)
    expect(cardOf(sender)).toBe(secondCard)

    reply(secondCard, 'reject')
    await expect(second).resolves.toBe('reject')
  })
})

describe('不限时的审批', () => {
  function sender(): EventEmitter & { send: ReturnType<typeof vi.fn> } {
    return Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false, send: vi.fn() })
  }

  afterEach(() => vi.useRealTimers())

  it('过了五分钟还等着；限时的那种到点按拒绝处理', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const settled = vi.fn()
    const patient = sender()
    const waiting = createApprovalRequester(patient as never, null)(request()).then(settled)
    const limited = createApprovalRequester(sender() as never)(request({ toolCallId: 'call-2' }))
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    await expect(limited).resolves.toBe('reject')
    expect(settled).not.toHaveBeenCalled()

    reply(cardOf(patient), 'approve')
    await waiting
    expect(settled).toHaveBeenCalledWith('approve')
    warn.mockRestore()
  })

  it('窗口没了就按拒绝收掉，监听不残留', async () => {
    const owner = sender()
    const pending = createApprovalRequester(owner as never, null)(request())
    owner.emit('destroyed')
    await expect(pending).resolves.toBe('reject')
    expect(owner.listenerCount('destroyed')).toBe(0)
  })
})
