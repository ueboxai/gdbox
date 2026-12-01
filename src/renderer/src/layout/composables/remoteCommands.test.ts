import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  appExecuteAgent: vi.fn(async () => undefined),
  stop: vi.fn(async () => ({ success: true })),
  replyApproval: vi.fn(),
  answerAgentQuestion: vi.fn()
}))

vi.mock('@renderer/views/Assistant/composables/appAgentRunner', () => ({
  appExecuteAgent: mocks.appExecuteAgent
}))
vi.mock('@renderer/api/agentV3', () => ({
  agentV3API: { stop: mocks.stop, replyApproval: mocks.replyApproval }
}))
vi.mock('@renderer/views/Assistant/composables/agentEventDispatcher', () => ({
  answerAgentQuestion: mocks.answerAgentQuestion
}))
vi.mock('@renderer/api/remote', () => ({ remoteAPI: {} }))
vi.mock('@renderer/views/Assistant/composables/chatSendPrimitives', () => ({
  ensureSessionWithTitle: vi.fn()
}))

const { runRemoteCommand } = await import('./remoteCommands')
type Deps = Parameters<typeof runRemoteCommand>[1]

function deps(overrides: { busy?: boolean; queued?: string[] } = {}): Deps {
  return {
    chatStore: {
      sessionById: (id: string) => (id === 'chat1' ? { id } : null),
      getAgentSessionId: () => 'agent-1'
    },
    chatMsgStore: { pushUser: vi.fn() },
    streamStore: { isBusy: () => overrides.busy === true },
    approvals: {
      queue: (overrides.queued ?? []).map((toolCallId) => ({ toolCallId })),
      reply: vi.fn()
    },
    ensureTitle: vi.fn()
  } as unknown as Deps
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockClear()
})

describe('runRemoteCommand', () => {
  it('发消息：推气泡、起标题、按对话 id 起一轮', async () => {
    const d = deps()
    expect(await runRemoteCommand({ type: 'send', chatId: 'chat1', text: 'hi' }, d)).toBeNull()
    expect(d.chatMsgStore.pushUser).toHaveBeenCalledWith('chat1', 'hi')
    expect(d.ensureTitle).toHaveBeenCalledWith('chat1', 'hi')
    expect(mocks.appExecuteAgent).toHaveBeenCalledWith('hi', undefined, { chatSid: 'chat1' })
  })

  it('新对话：起标题、推气泡、按新 id 起一轮', async () => {
    const d = deps()
    expect(await runRemoteCommand({ type: 'new', chatId: 'remote-1', text: 'hi' }, d)).toBeNull()
    expect(d.ensureTitle).toHaveBeenCalledWith('remote-1', 'hi')
    expect(d.chatMsgStore.pushUser).toHaveBeenCalledWith('remote-1', 'hi')
    expect(mocks.appExecuteAgent).toHaveBeenCalledWith('hi', undefined, { chatSid: 'remote-1' })
    expect(await runRemoteCommand({ type: 'new', chatId: 'chat1', text: 'hi' }, d)).toBe('exists')
  })

  it('正在跑时不发，也不推气泡', async () => {
    const d = deps({ busy: true })
    expect(await runRemoteCommand({ type: 'send', chatId: 'chat1', text: 'hi' }, d)).toBe('busy')
    expect(d.chatMsgStore.pushUser).not.toHaveBeenCalled()
    expect(mocks.appExecuteAgent).not.toHaveBeenCalled()
  })

  it('对话不存在回 notFound', async () => {
    expect(await runRemoteCommand({ type: 'stop', chatId: 'nope' }, deps())).toBe('notFound')
  })

  it('停止按内核 session 停', async () => {
    await runRemoteCommand({ type: 'stop', chatId: 'chat1' }, deps())
    expect(mocks.stop).toHaveBeenCalledWith('agent-1')
  })

  it('审批：桌面上有卡片就走卡片，没有就直接回传', async () => {
    const withCard = deps({ queued: ['t1'] })
    await runRemoteCommand(
      { type: 'approval', chatId: 'chat1', toolCallId: 't1', verdict: 'approve' },
      withCard
    )
    expect(withCard.approvals.reply).toHaveBeenCalledWith('t1', 'approve')
    expect(mocks.replyApproval).not.toHaveBeenCalled()

    await runRemoteCommand(
      { type: 'approval', chatId: 'chat1', toolCallId: 't2', verdict: 'reject' },
      deps()
    )
    expect(mocks.replyApproval).toHaveBeenCalledWith('t2', 'reject')
  })

  it('回答反问', async () => {
    await runRemoteCommand(
      { type: 'question', chatId: 'chat1', toolCallId: 'q1', action: 'accept', answers: ['A'] },
      deps()
    )
    expect(mocks.answerAgentQuestion).toHaveBeenCalledWith('agent-1', 'q1', 'accept', ['A'])
  })
})
