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
vi.mock('./remoteSettings', () => ({}))
vi.mock('./remoteRewind', () => ({}))
vi.mock('./remoteAttachments', () => ({}))
vi.mock('@renderer/composables/useBridgeStatus', () => ({ useConnectedProjects: vi.fn() }))

const { runRemoteCommand, plainData } = await import('./remoteCommands')
const { preparingRuns } = await import('@renderer/views/Assistant/composables/preparingRuns')
const { reactive } = await import('vue')
type Deps = Parameters<typeof runRemoteCommand>[1]

function deps(
  overrides: { busy?: boolean; queued?: string[]; model?: { providerId: string } } = {}
): Deps {
  return {
    chatStore: {
      sessionById: (id: string) => (id === 'chat1' ? { id } : null),
      getAgentSessionId: () => 'agent-1',
      getModel: () => overrides.model
    },
    chatMsgStore: { pushUser: vi.fn() },
    streamStore: { isBusy: () => overrides.busy === true },
    approvals: {
      queue: (overrides.queued ?? []).map((toolCallId) => ({ toolCallId })),
      reply: vi.fn()
    },
    ensureTitle: vi.fn(),
    settings: {
      options: vi.fn(async () => ({ models: [] })),
      get: vi.fn(async () => ({ approvalMode: 'ask' })),
      apply: vi.fn(async () => null),
      bindProject: vi.fn()
    },
    manage: {
      rename: vi.fn(),
      pin: vi.fn(),
      archive: vi.fn(),
      remove: vi.fn(async () => undefined)
    },
    steer: vi.fn(async () => true),
    waitIdle: vi.fn(async () => true),
    rewind: { regenerate: vi.fn(async () => null), edit: vi.fn(async () => null) },
    compact: vi.fn(async () => ({ data: { tokensBefore: 9, tokensAfter: 3, contextWindow: 10 } })),
    prepare: vi.fn(async (text: string) => ({
      content: [{ type: 'text', text }],
      context: '### 文件：表.xlsx',
      mediaFiles: [{ filePath: 'D:/u/clip.mp4', fileName: 'clip.mp4', kind: 'video' }],
      files: [{ fileName: 'clip.mp4', kind: 'video' }]
    }))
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

  it('对话不存在回 notFound', async () => {
    expect(await runRemoteCommand({ type: 'stop', chatId: 'nope' }, deps())).toBe('notFound')
  })

  it('停止按内核 session 停', async () => {
    await runRemoteCommand({ type: 'stop', chatId: 'chat1' }, deps())
    expect(mocks.stop).toHaveBeenCalledWith('agent-1')
  })

  it('这一轮还在准备：就地停掉，不去问还不知道它的主进程', async () => {
    mocks.stop.mockClear()
    const stop = vi.fn()
    preparingRuns.set('agent-1', stop)
    await runRemoteCommand({ type: 'stop', chatId: 'chat1' }, deps())
    preparingRuns.clear()
    expect(stop).toHaveBeenCalledOnce()
    expect(mocks.stop).not.toHaveBeenCalled()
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

  it('Codex 的对话倒不回去：重新生成和编辑回 unsupported，什么都不动', async () => {
    const d = deps({ model: { providerId: 'codex-cli' } })
    const target = { chatId: 'chat1', messageId: 'm1' }
    expect(await runRemoteCommand({ type: 'regenerate', ...target }, d)).toBe('unsupported')
    expect(await runRemoteCommand({ type: 'edit', ...target, text: '改' }, d)).toBe('unsupported')
    expect(d.rewind.regenerate).not.toHaveBeenCalled()
    expect(d.rewind.edit).not.toHaveBeenCalled()
  })

  it('查选项、查设置回 data', async () => {
    const d = deps()
    expect(await runRemoteCommand({ type: 'options' }, d)).toEqual({ data: { models: [] } })
    expect(await runRemoteCommand({ type: 'getSettings', chatId: 'chat1' }, d)).toEqual({
      data: { approvalMode: 'ask' }
    })
  })

  it('查询结果转成纯数据：store 里的响应式对象也能经 IPC 发出去', () => {
    const settings = {
      approvalMode: 'ask',
      contextUsage: reactive({ tokens: 1, contextWindow: 2 })
    }
    expect(() => structuredClone(settings)).toThrow()
    expect(structuredClone(plainData(settings))).toEqual({
      approvalMode: 'ask',
      contextUsage: { tokens: 1, contextWindow: 2 }
    })
    expect(plainData(undefined)).toBeUndefined()
  })

  it('跑着的时候不让换模型，审批档位照改', async () => {
    const d = deps({ busy: true })
    const model = { providerId: 'p', modelId: 'm' }
    expect(
      await runRemoteCommand({ type: 'setSettings', chatId: 'chat1', settings: { model } }, d)
    ).toBe('busy')
    expect(
      await runRemoteCommand(
        { type: 'setSettings', chatId: 'chat1', settings: { approvalMode: 'auto-edit' } },
        d
      )
    ).toBeNull()
    expect(d.settings.apply).toHaveBeenCalledWith('chat1', { approvalMode: 'auto-edit' })
  })

  it('新对话：设置和项目先落到对话上，再起这一轮', async () => {
    const d = deps()
    const order: string[] = []
    vi.mocked(d.settings.apply).mockImplementation(async () => {
      order.push('settings')
      return null
    })
    mocks.appExecuteAgent.mockImplementation(async () => {
      order.push('run')
    })
    await runRemoteCommand(
      {
        type: 'new',
        chatId: 'remote-2',
        text: 'hi',
        settings: { approvalMode: 'yolo' },
        project: { name: 'Pixel Runner' }
      },
      d
    )
    expect(d.settings.bindProject).toHaveBeenCalledWith('remote-2', { name: 'Pixel Runner' })
    expect(order).toEqual(['settings', 'run'])
  })

  it('跑着的时候发消息：插进这一轮，告诉手机是插话', async () => {
    const d = deps({ busy: true })
    expect(await runRemoteCommand({ type: 'send', chatId: 'chat1', text: '换个方向' }, d)).toEqual({
      data: { steered: true }
    })
    expect(d.steer).toHaveBeenCalledWith('chat1', 'agent-1', '换个方向')
    expect(d.chatMsgStore.pushUser).not.toHaveBeenCalled()
  })

  it('插不进去（这一轮正在收尾）：等它空出来再当新一轮发；等不到才回 busy', async () => {
    const d = deps({ busy: true })
    vi.mocked(d.steer).mockResolvedValueOnce(false)
    expect(await runRemoteCommand({ type: 'send', chatId: 'chat1', text: 'x' }, d)).toBeNull()
    expect(d.waitIdle).toHaveBeenCalledWith('chat1')
    expect(d.chatMsgStore.pushUser).toHaveBeenCalledWith('chat1', 'x')
    expect(mocks.appExecuteAgent).toHaveBeenCalled()

    vi.mocked(d.steer).mockResolvedValueOnce(false)
    vi.mocked(d.waitIdle).mockResolvedValueOnce(false)
    expect(await runRemoteCommand({ type: 'send', chatId: 'chat1', text: 'y' }, d)).toBe('busy')
  })

  it('改名、置顶、归档、删除；跑着的对话不让删', async () => {
    const d = deps()
    await runRemoteCommand({ type: 'rename', chatId: 'chat1', title: '  新名  ' }, d)
    expect(d.manage.rename).toHaveBeenCalledWith('chat1', '新名')
    await runRemoteCommand({ type: 'pin', chatId: 'chat1', pinned: true }, d)
    expect(d.manage.pin).toHaveBeenCalledWith('chat1', true)
    await runRemoteCommand({ type: 'archive', chatId: 'chat1', archived: true }, d)
    expect(d.manage.archive).toHaveBeenCalledWith('chat1', true)
    await runRemoteCommand({ type: 'delete', chatId: 'chat1' }, d)
    expect(d.manage.remove).toHaveBeenCalledWith('chat1')
    expect(await runRemoteCommand({ type: 'delete', chatId: 'chat1' }, deps({ busy: true }))).toBe(
      'busy'
    )
  })

  it('重新生成、编辑后重发转给回退那一套；编辑的空文字不收', async () => {
    const d = deps()
    await runRemoteCommand({ type: 'regenerate', chatId: 'chat1', messageId: 'a1' }, d)
    expect(d.rewind.regenerate).toHaveBeenCalledWith('chat1', 'a1')
    await runRemoteCommand({ type: 'edit', chatId: 'chat1', messageId: 'u1', text: ' 新的 ' }, d)
    expect(d.rewind.edit).toHaveBeenCalledWith('chat1', 'u1', '新的')
    expect(
      await runRemoteCommand({ type: 'edit', chatId: 'chat1', messageId: 'u1', text: ' ' }, d)
    ).toBe('empty')
  })

  it('带附件：整理成这一轮的消息，正文和音视频随这一轮交出去；跑着的时候不插话，等它空出来', async () => {
    const d = deps({ busy: true })
    const attachments = [{ path: 'D:/u/clip.mp4', name: 'clip.mp4', mime: 'video/mp4', size: 9 }]
    expect(
      await runRemoteCommand({ type: 'send', chatId: 'chat1', text: '', attachments }, d)
    ).toBeNull()
    expect(d.steer).not.toHaveBeenCalled()
    expect(d.waitIdle).toHaveBeenCalledWith('chat1')
    expect(d.prepare).toHaveBeenCalledWith('', attachments)
    expect(d.chatMsgStore.pushUser).toHaveBeenCalledWith(
      'chat1',
      [{ type: 'text', text: '' }],
      undefined,
      [{ fileName: 'clip.mp4', kind: 'video' }]
    )
    expect(d.ensureTitle).toHaveBeenCalledWith('chat1', 'clip.mp4')
    expect(mocks.appExecuteAgent).toHaveBeenCalledWith(
      [{ type: 'text', text: '' }],
      '### 文件：表.xlsx',
      {
        chatSid: 'chat1',
        mediaFiles: [{ filePath: 'D:/u/clip.mp4', fileName: 'clip.mp4', kind: 'video' }]
      }
    )
  })

  it('压缩上下文：按内核 session 压，跑着的时候不让', async () => {
    const d = deps()
    expect(await runRemoteCommand({ type: 'compact', chatId: 'chat1' }, d)).toEqual({
      data: { tokensBefore: 9, tokensAfter: 3, contextWindow: 10 }
    })
    expect(d.compact).toHaveBeenCalledWith('chat1', 'agent-1')
    expect(await runRemoteCommand({ type: 'compact', chatId: 'chat1' }, deps({ busy: true }))).toBe(
      'busy'
    )
  })
})
