/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, AgentMessage } from '@earendil-works/pi-agent-core'
import type { SessionContext } from '../agent-v3/core/createAgent'

type Handler = (event: unknown, args: Record<string, unknown>) => Promise<Record<string, unknown>>
const mock = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  prepare: vi.fn(),
  create: vi.fn(),
  append: vi.fn(),
  load: vi.fn(),
  saveOptions: vi.fn(),
  loadOptions: vi.fn(),
  deleteTranscript: vi.fn(),
  deleteBrowser: vi.fn(),
  deleteCheckpoint: vi.fn(),
  compact: vi.fn(),
  truncate: vi.fn(),
  fork: vi.fn(),
  audit: vi.fn(),
  codex: vi.fn(),
  attachments: vi.fn(),
  forgetAttachments: vi.fn(),
  /** 最近一次建事件桥时宿主挂上的回调：插话回执从这里进 */
  bridgeHooks: undefined as { onUserMessage?: (text: string, steerId?: string) => void } | undefined
}))

/** 审计员交回一份只有一条的复核清单 */
function auditReply(status: 'PASS' | 'FAIL', finding: string): string {
  const item = { id: 1, requirement: '验收', quote: '完成原目标', how: '看', status, finding }
  return `<checklist>${JSON.stringify([item])}</checklist>`
}

vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, handler: Handler) => mock.handlers.set(name, handler) },
  webContents: { getAllWebContents: () => [] }
}))
vi.mock('../services/agentBrowser', () => ({ deleteSessionBrowser: mock.deleteBrowser }))
vi.mock('../agent-v3/core/promptAttachments', () => ({
  savePromptAttachments: mock.attachments,
  forgetSessionAttachments: mock.forgetAttachments,
  formatAttachmentBlock: () => ''
}))
vi.mock('../agent-v3/smoke', () => ({}))
/*
 * 摊原模块，再只覆盖「要变成没有上下文」的那几个。
 *
 * `vi.mock` 是整模块替换，手抄清单漏一个的表现不是报错：`resolveTargetProject`
 * 整段套着 try/catch，缺失导出抛出来会被它吞掉，返回「不指定」那份默认值 ——
 * 于是这个文件里每一次 execute/continue 都在跑兜底分支，一条工程作用域都没验到，
 * 而套件照样全绿。手抄的另一半代价是纯函数被抄成**另一个行为**：
 * `normalizeProjectPath` 的 `.uproject` 削减曾经就没抄进来，测的于是是替身。
 */
vi.mock('../agent-v3/core/projectTargetContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runWithTargetConnectionId: (_target: unknown, run: () => unknown) => run(),
  getTargetConnectionId: (): undefined => undefined
}))
// 同上：列全。`setLockChangeListener` 是在模块注册时直接调用的，
// 漏掉它连 try/catch 都兜不住 —— 整个套件在 import 阶段就炸
vi.mock('../agent-v3/core/assetLock', () => ({
  setLockConflictNotifier: () => {},
  setLockChangeListener: () => {},
  setLockReleaseListener: () => {},
  releaseAll: () => {},
  runWithLockOwner: (_id: string, run: () => unknown) => run()
}))
vi.mock('../sqliteDataBase', () => ({ getPublicDatabase: () => ({}) }))
vi.mock('../sqliteDataBase/models/project', () => ({ getAllProjects: () => [] }))
vi.mock('../services/project/projectManager', () => ({
  projectManager: {
    getInteractiveProjects: () => [],
    getCurrentProject: () => undefined,
    getNonInteractiveProjects: () => []
  }
}))
vi.mock('../agent-v3/toolDiagnostics', () => ({}))
vi.mock('../agent-v3/tools/builtin/localShell', () => ({ isShellAvailable: async () => true }))
vi.mock('../agent-v3/capabilities/mcp', () => ({ ensureConnected: mock.prepare }))
vi.mock('../agent-v3/capabilities/mcp/hostStore', () => ({}))
vi.mock('../agent-v3/tools/registry', () => ({}))
vi.mock('../agent-v3/core/assetSnapshot', () => ({}))
vi.mock('../agent-v3/core/openAsset', () => ({}))
vi.mock('../agent-v3/core/reviewChanges', () => ({}))
vi.mock('../agent-v3/capabilities/plugins/registry', () => ({}))
vi.mock('../agent-v3/core/createAgent', () => ({
  createSessionHooks: () => undefined,
  createUnrealAgent: mock.create,
  runSubAgent: mock.audit
}))
vi.mock('../agent-v3/host/eventBridge', () => ({
  createEventBridge: (_sender: unknown, _sessionId: string, hooks: typeof mock.bridgeHooks) => {
    mock.bridgeHooks = hooks
    return () => {}
  }
}))
vi.mock('../agent-v3/host/approvalChannel', () => ({
  createApprovalRequester: () => async () => 'approve'
}))
vi.mock('../agent-v3/host/questionChannel', () => ({
  createQuestionRequester: () => async () => ({})
}))
vi.mock('../agent-v3/core/streamFn', () => ({
  resolveAgentModel: async () => ({
    models: {},
    summaryModel: {},
    selection: { model: { contextWindow: 10000 } }
  }),
  resolveAgentSelection: async () => ({ model: { contextWindow: 10000 } })
}))
vi.mock('../agent-v3/core/compaction', () => ({
  compactMessages: mock.compact,
  compactionThreshold: (contextWindow: number) => contextWindow * 0.85,
  measureCompaction: () => ({ tokensBefore: 100, tokensAfter: 10, saved: 90 })
}))
vi.mock('../agent-v3/core/compactionCheckpoint', () => ({
  deleteCheckpoint: mock.deleteCheckpoint
}))
vi.mock('../agent-v3/core/transcriptStore', () => ({
  TranscriptStore: class {
    markPersisted = vi.fn()
    append = mock.append
    discard = async (): Promise<void> => {}
  },
  loadTranscript: mock.load,
  truncateTranscript: mock.truncate,
  forkTranscript: mock.fork,
  deleteTranscript: mock.deleteTranscript
}))
vi.mock('../agent-v3/core/sessionExecutionOptions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agent-v3/core/sessionExecutionOptions')>()),
  saveExecutionOptions: mock.saveOptions,
  loadExecutionOptions: mock.loadOptions,
  deleteExecutionOptions: async () => {},
  // 原函数内部直接引用模块里的 load/save（不走上面的替身），会一路走到
  // `app.getPath` —— 这里的 electron 替身没有 app
  copyExecutionOptions: async () => {}
}))
vi.mock('../agent-v3/host/runObserver', () => ({ notifyAgentRun: () => {} }))
vi.mock('./agentV3Codex', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./agentV3Codex')>()),
  executeCodex: mock.codex
}))
vi.mock('./realtimeVoice', () => ({ isVoiceTaskSession: () => false }))
vi.mock('../services', () => ({
  serviceManager: { getWebSocketService: () => ({ getConnectionCount: () => 0 }) }
}))
vi.mock('../agent-v3/capabilities/skills', () => ({ recordSkillMentions: vi.fn() }))

import {
  __resetSessionBindingsForTest,
  getSessionBinding,
  setSessionBinding
} from '../agent-v3/core/sessionBinding'
import { registerAgentV3IPC } from './agentV3'
import { activeAgents, reserveRun } from './agentV3Runs'

const event = { sender: { id: 1, isDestroyed: () => false, send: vi.fn() } }
const manager = { getTools: () => [], getStatuses: () => [] }
const messages: AgentMessage[] = [{ role: 'user', content: 'review only', timestamp: 0 }]
const agent = {
  state: { messages: [] as AgentMessage[], errorMessage: undefined as string | undefined },
  subscribe: vi.fn(),
  prompt: vi.fn(),
  continue: vi.fn(),
  abort: vi.fn(),
  followUp: vi.fn(),
  steer: vi.fn(),
  clearSteeringQueue: vi.fn(),
  hasQueuedMessages: vi.fn(() => true)
}
const created = {
  agent,
  tools: [],
  // 改动台账按**全量**工具名判「这一步算不算改了东西」，所以 createUnrealAgent
  // 现在同时给这一份；替身漏掉它，`/goal` 那几条会话装配当场炸
  allTools: [],
  selection: {
    providerId: 'faux',
    modelId: 'test',
    role: 'agent',
    model: { contextWindow: 10000 }
  },
  // 自动续跑和报错提示按它认「失败不扣费」的套餐模型
  runtime: { freeOnFailure: () => false }
}

function invoke(channel: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return mock.handlers.get(`agent-v3:${channel}`)!(event, args)
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  // 归属表是模块级的，不清会在用例之间串台
  __resetSessionBindingsForTest()
  mock.prepare.mockReset().mockResolvedValue(manager)
  mock.create.mockReset().mockResolvedValue(created)
  mock.load.mockReset().mockResolvedValue(messages)
  mock.append.mockReset().mockResolvedValue(undefined)
  mock.saveOptions.mockReset().mockResolvedValue(undefined)
  mock.loadOptions.mockReset().mockResolvedValue(undefined)
  mock.attachments.mockReset().mockResolvedValue([])
  mock.compact.mockReset()
  mock.truncate.mockReset().mockResolvedValue({ ok: true, messageCount: 1, dropped: 1 })
  mock.fork.mockReset().mockResolvedValue({ ok: true, sessionId: 'branch', messageCount: 2 })
  mock.audit.mockReset().mockResolvedValue({ text: auditReply('PASS', 'checked') })
  mock.deleteTranscript.mockReset().mockResolvedValue(undefined)
  mock.deleteBrowser.mockReset().mockResolvedValue(undefined)
  agent.state.messages = []
  agent.state.errorMessage = undefined
  agent.prompt.mockReset().mockResolvedValue(undefined)
  agent.continue.mockReset().mockResolvedValue(undefined)
  registerAgentV3IPC()
})

describe('Agent V3 真实 IPC 生命周期', () => {
  it.each(['execute', 'continue'])(
    '%s 子任务用量归属父回复，释放后不串到下一轮',
    async (channel) => {
      const sessionId = 'usage-' + channel
      const usage = { input: 12, output: 3, cacheRead: 30, cacheWrite: 1, total: 46, cost: 0 }
      let report: SessionContext['onSubAgentUsage']
      const run = channel === 'execute' ? agent.prompt : agent.continue
      run.mockImplementationOnce(async () => {
        const ctx = mock.create.mock.calls[0][0] as SessionContext
        report = ctx.onSubAgentUsage
        report?.(usage)
      })
      expect(await invoke(channel, { sessionId, prompt: 'work', mode: 'agent' })).toMatchObject({
        success: true
      })
      expect(event.sender.send).toHaveBeenCalledWith('agent-v3:turn-usage', { sessionId, ...usage })
      agent.prompt.mockImplementationOnce(async () => report?.(usage))
      await invoke('execute', { sessionId, prompt: 'next' })
      expect(
        event.sender.send.mock.calls.filter(([name]) => name === 'agent-v3:turn-usage')
      ).toHaveLength(1)
    }
  )

  it('压缩期间拒绝执行、继续、截断和分支，完成后才允许新任务', async () => {
    mock.load.mockResolvedValue([...messages, ...messages])
    const pending = deferred<{ ok: boolean; messages: AgentMessage[] }>()
    const entered = deferred<void>()
    mock.compact.mockImplementationOnce(() => {
      entered.resolve()
      return pending.promise
    })
    const compacting = invoke('compact', { sessionId: 'compact-lock' })
    await entered.promise
    for (const channel of ['execute', 'continue', 'truncate-session', 'fork-session', 'compact']) {
      expect(
        await invoke(channel, { sessionId: 'compact-lock', prompt: 'new work', keepUserTurns: 1 })
      ).toMatchObject({ success: false })
    }
    expect(agent.prompt).not.toHaveBeenCalled()
    expect(mock.truncate).not.toHaveBeenCalled()
    pending.resolve({ ok: true, messages })
    expect(await compacting).toMatchObject({ success: true })
    expect(
      await invoke('execute', { sessionId: 'compact-lock', prompt: 'new work' })
    ).toMatchObject({ success: true })
  })

  /**
   * 「聊到第六轮发现第三轮就走错了」正是分支最该用的时刻。挡住它的一直是
   * 「盘上落后于内存」（turn_end 才落盘），而那件事只影响还没说完的这一轮 ——
   * 跑着的时候读内存那份就绕开了，见 `liveForkSource`。
   */
  describe('输出中的分支', () => {
    const turns = (count: number): AgentMessage[] =>
      Array.from({ length: count }, (_, i) => [
        { role: 'user', content: `问${i + 1}`, timestamp: 0 },
        { role: 'assistant', content: [{ type: 'text', text: `答${i + 1}` }], timestamp: 0 }
      ]).flat() as AgentMessage[]

    /** 起一轮永远不结束的输出，回来时 `run.agent` 已经挂上了 */
    async function startRun(sessionId: string): Promise<void> {
      const reached = deferred<void>()
      agent.prompt.mockImplementationOnce(() => {
        reached.resolve()
        return new Promise(() => {})
      })
      void invoke('execute', { sessionId, prompt: '这一轮还在跑' })
      await reached.promise
      agent.state.messages = turns(3)
    }

    it('从已经收尾的更早一轮分支，切的是内存那份，源会话继续输出', async () => {
      await startRun('live-fork')

      expect(
        await invoke('fork-session', { sessionId: 'live-fork', keepUserTurns: 1 })
      ).toMatchObject({ success: true, sessionId: 'branch' })
      expect(mock.fork).toHaveBeenCalledWith('live-fork', expect.any(String), {
        keepUserTurns: 1,
        sourceMessages: turns(3)
      })
      // 分支没占过锁，也就不该放掉别人的 —— 那一轮仍然登记在跑
      expect(await invoke('execute', { sessionId: 'live-fork', prompt: '再来' })).toMatchObject({
        success: false
      })
    })

    it('整份复制仍然拒绝 —— 要的正是还没说完的这一轮', async () => {
      await startRun('live-whole')

      expect(await invoke('fork-session', { sessionId: 'live-whole' })).toMatchObject({
        success: false,
        reason: 'busy'
      })
      expect(mock.fork).not.toHaveBeenCalled()
    })

    it('切点落在正在输出的这一轮里时拒绝 —— 界面只复制到问题，内核会连半截答案一起带走', async () => {
      await startRun('live-tail')

      expect(
        await invoke('fork-session', { sessionId: 'live-tail', keepUserTurns: 3 })
      ).toMatchObject({ success: false, reason: 'busy' })
      expect(mock.fork).not.toHaveBeenCalled()
    })
  })

  it('压缩期间删除会取消摘要，不允许写回或抢先启动新任务', async () => {
    mock.load.mockResolvedValue([...messages, ...messages])
    const pending = deferred<{ ok: boolean; messages: AgentMessage[] }>()
    const entered = deferred<void>()
    mock.compact.mockImplementationOnce(() => {
      entered.resolve()
      return pending.promise
    })
    const compacting = invoke('compact', { sessionId: 'compact-delete' })
    await entered.promise
    const deleting = invoke('delete-session', { sessionId: 'compact-delete' })
    expect(await invoke('execute', { sessionId: 'compact-delete', prompt: 'new' })).toMatchObject({
      success: false
    })
    pending.resolve({ ok: true, messages })
    expect(await compacting).toMatchObject({ success: false, reason: 'cancelled' })
    expect(await deleting).toMatchObject({ success: true })
    expect(mock.append).not.toHaveBeenCalled()
  })

  it('截断和删除文件的整个异步过程都占用会话', async () => {
    const pending = deferred<{ ok: boolean; messageCount: number; dropped: number }>()
    mock.truncate.mockReturnValueOnce(pending.promise)
    const truncating = invoke('truncate-session', { sessionId: 'truncate-lock', keepUserTurns: 1 })
    expect(await invoke('compact', { sessionId: 'truncate-lock' })).toMatchObject({
      reason: 'busy'
    })
    pending.resolve({ ok: true, messageCount: 1, dropped: 1 })
    await truncating
    const removal = deferred<void>()
    mock.deleteTranscript.mockReturnValueOnce(removal.promise)
    const deleting = invoke('delete-session', { sessionId: 'truncate-lock' })
    expect(await invoke('execute', { sessionId: 'truncate-lock', prompt: 'new' })).toMatchObject({
      success: false
    })
    removal.resolve()
    expect(await deleting).toMatchObject({ success: true })
  })

  it('模型准备期间的只读切换不会被初始配置覆盖，已创建的上下文继续实时读取', async () => {
    const preparation = deferred<typeof manager>()
    mock.prepare.mockReturnValueOnce(preparation.promise)
    const running = invoke('execute', { sessionId: 'live-readonly', prompt: 'work', mode: 'agent' })
    await invoke('set-approval-mode', {
      sessionId: 'live-readonly',
      approvalMode: 'ask',
      mode: 'ask'
    })
    preparation.resolve(manager)
    await running
    const context = mock.create.mock.calls[0][0] as SessionContext
    expect(context.isReadOnly?.()).toBe(true)
    await invoke('set-approval-mode', {
      sessionId: 'live-readonly',
      approvalMode: 'ask',
      mode: 'agent'
    })
    expect(context.isReadOnly?.()).toBe(false)
  })

  it('改权限时当场告诉正在跑的那一轮', async () => {
    const sessionId = 'live-lowered'
    const entry = reserveRun(sessionId, event.sender.id)!
    entry.permissionChanged = vi.fn()
    try {
      await invoke('set-approval-mode', { sessionId, approvalMode: 'ask', mode: 'ask' })
      expect(entry.permissionChanged).toHaveBeenCalledOnce()
    } finally {
      activeAgents.release(sessionId)
    }
  })

  it('下一轮带着只读进来时，本对话内都允许的名单也清掉', async () => {
    await invoke('execute', { sessionId: 'allow-reset', prompt: 'work', mode: 'agent' })
    const allowed = (mock.create.mock.calls[0][0] as SessionContext).alwaysAllowed!
    allowed.add('ue_delete_assets')

    // 渲染层那次 set-approval-mode 没送到，只读是随下一轮 execute 带进来的
    await invoke('execute', { sessionId: 'allow-reset', prompt: 'ask', mode: 'ask' })
    expect(allowed.size).toBe(0)
  })

  it('失败后继续仍装配目标复核，并保存恢复后的轮次', async () => {
    mock.loadOptions.mockResolvedValue({
      mode: 'agent',
      goal: { objective: '完成目标', rounds: 3, checklist: [], mutations: [], settled: false }
    })
    agent.continue.mockImplementationOnce(async () => {
      const event: AgentEvent = {
        type: 'turn_end',
        message: { role: 'assistant', content: [], stopReason: 'stop' },
        toolResults: []
      } as unknown as AgentEvent
      for (const [listener] of agent.subscribe.mock.calls) await listener(event)
    })
    expect(await invoke('continue', { sessionId: 'goal-resume', mode: 'agent' })).toMatchObject({
      success: true
    })
    expect(agent.subscribe).toHaveBeenCalledTimes(2)
    expect(mock.audit).toHaveBeenCalledTimes(1)
    expect(mock.saveOptions).toHaveBeenLastCalledWith(
      'goal-resume',
      expect.objectContaining({
        goal: expect.objectContaining({ objective: '完成目标', rounds: 4, settled: true })
      })
    )
  })

  it('普通消息不冲掉目标：沿用原目标，复核进度清零重来，这句话接在之前说过的后面记给复核', async () => {
    mock.loadOptions.mockResolvedValue({
      mode: 'agent',
      goal: {
        objective: '完成目标',
        requests: ['门改成红色'],
        rounds: 5,
        checklist: [],
        mutations: ['x'],
        settled: true
      }
    })
    await invoke('execute', { sessionId: 'goal-carry', prompt: '顺便把灯调亮', mode: 'agent' })
    expect(mock.saveOptions).toHaveBeenCalledWith(
      'goal-carry',
      expect.objectContaining({
        goal: {
          objective: '完成目标',
          // 2026-12-21：只记最近一句时，前面那句「改成红色」会被这句冲掉
          requests: ['门改成红色', '顺便把灯调亮'],
          rounds: 0,
          checklist: [],
          mutations: [],
          settled: false
        }
      })
    )
  })

  /**
   * 2026-12-21 真机：用户在团队干活中途插话「E02 做完了，改验 CHAR-008」，验收员照旧按 E02 判 ——
   * 插话只给影子队列销了号，从没记进「用户后来说的话」。读进上下文那一刻就要记下并落盘
   */
  it('跑到一半插的话读进上下文后，接着记给复核', async () => {
    mock.loadOptions.mockResolvedValue({
      mode: 'agent',
      goal: { objective: '完成目标', rounds: 0, checklist: [], mutations: [], settled: false }
    })
    let releasePrompt: () => void = () => {}
    const reached = deferred<void>()
    agent.prompt.mockImplementationOnce(() => {
      reached.resolve()
      return new Promise<void>((resolve) => {
        releasePrompt = resolve
      })
    })
    const executing = invoke('execute', { sessionId: 'goal-steer', prompt: '继续', mode: 'agent' })
    await reached.promise

    const kept = await invoke('steer', { sessionId: 'goal-steer', message: '改验 CHAR-008' })
    const dropped = await invoke('steer', { sessionId: 'goal-steer', message: '这句撤回了' })
    expect(
      await invoke('cancel-steer', { sessionId: 'goal-steer', steerId: dropped.steerId })
    ).toMatchObject({
      success: true
    })
    mock.saveOptions.mockClear()
    mock.bridgeHooks?.onUserMessage?.('改验 CHAR-008', kept.steerId as string)
    // 团队来信也走 pi.steer，但不在影子队列里：不算用户说的
    mock.bridgeHooks?.onUserMessage?.('[team mail m1] 我做完了')
    await vi.waitFor(() => expect(mock.saveOptions).toHaveBeenCalledTimes(1))

    expect(mock.saveOptions).toHaveBeenCalledWith(
      'goal-steer',
      expect.objectContaining({
        goal: expect.objectContaining({ requests: ['继续', '改验 CHAR-008'] })
      })
    )
    releasePrompt()
    await executing
  })

  it('取消目标：删掉落盘的目标并通知界面；正在跑时不让取消', async () => {
    mock.loadOptions.mockResolvedValue({
      mode: 'agent',
      goal: { objective: '完成目标', rounds: 1, checklist: [], mutations: [], settled: false }
    })
    expect(await invoke('goal-end', { sessionId: 'goal-cancel' })).toEqual({ success: true })
    expect(mock.saveOptions).toHaveBeenCalledWith('goal-cancel', { mode: 'agent' })
    expect(event.sender.send).toHaveBeenCalledWith('agent-v3:goal-state', {
      sessionId: 'goal-cancel'
    })

    const preparation = deferred<typeof manager>()
    mock.prepare.mockReturnValueOnce(preparation.promise)
    const running = invoke('execute', { sessionId: 'goal-busy', prompt: 'work', mode: 'agent' })
    expect(await invoke('goal-end', { sessionId: 'goal-busy' })).toMatchObject({
      success: false,
      errorKey: 'running'
    })
    preparation.resolve(manager)
    await running
  })

  it('只有复核中断时继续先复核，不重复请求 worker', async () => {
    mock.loadOptions.mockResolvedValue({
      mode: 'agent',
      goal: { objective: '完成目标', rounds: 1, checklist: [], mutations: [], settled: false }
    })
    mock.load.mockResolvedValue([
      ...messages,
      { role: 'assistant', content: '已完成', stopReason: 'stop' }
    ])
    expect(await invoke('continue', { sessionId: 'goal-audit-only', mode: 'agent' })).toMatchObject(
      { success: true }
    )
    expect(mock.audit).toHaveBeenCalledTimes(1)
    expect(agent.continue).not.toHaveBeenCalled()
    expect(mock.saveOptions).toHaveBeenLastCalledWith(
      'goal-audit-only',
      expect.objectContaining({ goal: expect.objectContaining({ rounds: 2, settled: true }) })
    )
  })

  it('继续补复核未通过时，将原目标反馈给 worker 再继续', async () => {
    mock.loadOptions.mockResolvedValue({
      mode: 'agent',
      goal: {
        objective: '完成原目标',
        rounds: 2,
        checklist: [],
        mutations: [],
        settled: false
      }
    })
    mock.load.mockResolvedValue([
      ...messages,
      { role: 'assistant', content: '已完成', stopReason: 'stop' }
    ])
    mock.audit.mockResolvedValue({ text: auditReply('FAIL', '缺少验收') })
    expect(
      await invoke('continue', { sessionId: 'goal-audit-retry', mode: 'agent' })
    ).toMatchObject({ success: true })
    expect(agent.followUp).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('完成原目标') })
    )
    expect(agent.continue).toHaveBeenCalledTimes(1)
    expect(mock.saveOptions).toHaveBeenLastCalledWith(
      'goal-audit-retry',
      expect.objectContaining({
        goal: expect.objectContaining({
          rounds: 3,
          checklist: [expect.objectContaining({ id: 1, status: 'fail', finding: '缺少验收' })]
        })
      })
    )
  })
  it.each(['execute', 'continue'])('%s 准备期间停止，不能开始模型请求', async (channel) => {
    const preparation = deferred<typeof manager>()
    const entered = deferred<void>()
    mock.prepare.mockImplementationOnce(() => {
      entered.resolve()
      return preparation.promise
    })
    const running = invoke(channel, { sessionId: channel, prompt: 'work' })
    await entered.promise
    const stopping = invoke('stop', { sessionId: channel })
    preparation.resolve(manager)
    expect(await running).toMatchObject({ success: true, stopped: true })
    expect(await stopping).toMatchObject({ drained: true })
    expect(agent.prompt).not.toHaveBeenCalled()
    expect(agent.continue).not.toHaveBeenCalled()
  })

  it('同一会话准备期间重复启动只允许一个任务', async () => {
    const preparation = deferred<typeof manager>()
    mock.prepare.mockReturnValueOnce(preparation.promise)
    const running = invoke('execute', { sessionId: 'duplicate', prompt: 'work' })
    expect(await invoke('execute', { sessionId: 'duplicate', prompt: 'again' })).toMatchObject({
      success: false
    })
    preparation.resolve(manager)
    expect(await running).toMatchObject({ success: true })
    expect(agent.prompt).toHaveBeenCalledTimes(1)
  })

  it('Codex 中断未确认时停止不会返回成功、禁止重入，收到终态后恢复', async () => {
    vi.useFakeTimers()
    const sessionId = 'unconfirmed-stop'
    try {
      const entry = reserveRun(sessionId, event.sender.id)!
      const done = deferred<void>()
      entry.pendingStop = { done: done.promise, retry: vi.fn() }
      const stopping = invoke('stop', { sessionId, pendingOnly: true })
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await stopping).toMatchObject({ success: false, drained: false })
      expect(entry.pendingStop.retry).toHaveBeenCalledOnce()
      expect(reserveRun(sessionId, event.sender.id)).toBeUndefined()
      done.resolve()
      activeAgents.release(sessionId)
      const next = reserveRun(sessionId, event.sender.id)!
      expect(next).toBeDefined()
      expect(await invoke('stop', { sessionId, pendingOnly: true })).toMatchObject({
        success: true
      })
      expect(next.controller.signal.aborted).toBe(false)
    } finally {
      activeAgents.release(sessionId)
      vi.useRealTimers()
    }
  })

  it('附件准备期间停止也不能进入 prompt', async () => {
    const attachment = deferred<unknown[]>()
    const entered = deferred<void>()
    mock.attachments.mockImplementationOnce(() => {
      entered.resolve()
      return attachment.promise
    })
    const running = invoke('execute', { sessionId: 'attachment', prompt: 'work' })
    await entered.promise
    const stopping = invoke('stop', { sessionId: 'attachment' })
    attachment.resolve([])
    expect(await running).toMatchObject({ stopped: true })
    expect(await stopping).toMatchObject({ drained: true })
    expect(agent.prompt).not.toHaveBeenCalled()
  })

  it('初始化期间删除先取消并等收尾，再删除历史', async () => {
    const preparation = deferred<typeof manager>()
    mock.prepare.mockReturnValueOnce(preparation.promise)
    const running = invoke('execute', { sessionId: 'delete', prompt: 'work' })
    const deleting = invoke('delete-session', { sessionId: 'delete' })
    expect(mock.deleteTranscript).not.toHaveBeenCalled()
    preparation.resolve(manager)
    await running
    expect(await deleting).toMatchObject({ success: true, wasRunning: true })
    expect(agent.prompt).not.toHaveBeenCalled()
    expect(mock.deleteTranscript).toHaveBeenCalledWith('delete')
    expect(mock.deleteBrowser).toHaveBeenCalledWith('delete')
  })

  /**
   * 删会话要把归属记录一起删掉。
   *
   * 不是纯粹的「免得表一直长」：记录留着的话，`adoptSessionBinding` 会认为这条
   * 会话**已经定过归属**，于是永远不再听渲染层的戳 —— 而 `null`（明确解除）
   * 正是这样一条记录。删了又复用同一个 id 的会话会一直拿不到归属。
   */
  it('删会话连归属记录一起删，不留一条「定过归属」的空壳', async () => {
    setSessionBinding('binding-delete', { projectName: 'GameA', projectPath: 'D:/Games/GameA' })
    expect(getSessionBinding('binding-delete')).toMatchObject({ projectName: 'GameA' })

    expect(await invoke('delete-session', { sessionId: 'binding-delete' })).toMatchObject({
      success: true
    })

    expect(getSessionBinding('binding-delete')).toBeUndefined()
    expect(mock.forgetAttachments).toHaveBeenCalledWith('binding-delete')
  })

  it('撤销附件权限失败时保留会话，允许重新删除', async () => {
    mock.forgetAttachments.mockRejectedValueOnce(new Error('ENOSPC'))
    const args = { sessionId: 'delete-index-failure' }
    expect(await invoke('delete-session', args)).toMatchObject({ success: false, error: 'ENOSPC' })
    expect(mock.deleteTranscript).not.toHaveBeenCalled()
    expect(await invoke('delete-session', args)).toMatchObject({ success: true })
    expect(mock.deleteTranscript).toHaveBeenCalledWith(args.sessionId)
  })

  it('模型初始化失败释放占位，可以再次执行', async () => {
    mock.create.mockRejectedValueOnce(new Error('model unavailable'))
    expect(await invoke('execute', { sessionId: 'retry', prompt: 'work' })).toMatchObject({
      success: false
    })
    expect(await invoke('execute', { sessionId: 'retry', prompt: 'work' })).toMatchObject({
      success: true
    })
  })

  it('重启后的继续任务恢复只读和知识库，界面不能放宽原任务权限', async () => {
    mock.loadOptions.mockResolvedValue({
      mode: 'ask',
      notebook: { id: 'book' },
      thinkingLevel: 'high',
      skillLearning: 'off'
    })
    expect(
      await invoke('continue', { sessionId: 'readonly', mode: 'agent', approvalMode: 'ask' })
    ).toMatchObject({ success: true })
    const context = mock.create.mock.calls[0][0] as SessionContext
    expect(context).toMatchObject({
      mode: 'ask',
      notebook: { id: 'book' },
      thinkingLevel: 'high',
      skillLearning: 'off'
    })
  })

  it('普通任务可以在继续时进一步收紧为只读', async () => {
    mock.loadOptions.mockResolvedValue({ mode: 'agent' })
    await invoke('continue', { sessionId: 'tighten', mode: 'ask' })
    expect(mock.create.mock.calls[0][0]).toMatchObject({ mode: 'ask' })
  })

  it('压缩写盘失败必须报告失败并保留旧检查点', async () => {
    mock.load.mockResolvedValue([...messages, ...messages])
    mock.compact.mockResolvedValue({ ok: true, messages })
    mock.append.mockRejectedValueOnce(new Error('disk full'))
    expect(await invoke('compact', { sessionId: 'compact' })).toMatchObject({
      success: false,
      error: 'disk full'
    })
    expect(mock.append).toHaveBeenCalledWith(messages, { strict: true })
    expect(mock.deleteCheckpoint).not.toHaveBeenCalled()
  })

  /**
   * `execute` 忙的时候回 `code: 'SESSION_BUSY'`，渲染层拿它换成本地化文案。
   * `continue` 是同一种拒绝（会话被占），原来只回原文不带码，于是气泡里
   * 直接摆出「session {uuid} 正在执行中」。两边必须同形。
   */
  it('续跑撞上还在跑的一轮：带 SESSION_BUSY 码，原文照旧留给日志', async () => {
    const reached = deferred<void>()
    agent.prompt.mockImplementationOnce(() => {
      reached.resolve()
      // 一轮永远不结束的输出
      return new Promise(() => {})
    })
    void invoke('execute', { sessionId: 'busy-resume', prompt: 'work' })
    await reached.promise

    const result = await invoke('continue', { sessionId: 'busy-resume' })

    expect(result).toMatchObject({ success: false, code: 'SESSION_BUSY' })
    expect(String(result.error)).toContain('正在执行中')
  })

  it('没配模型：execute 带 MODEL_NOT_CONFIGURED 码，原文照旧留着', async () => {
    const { ModelNotConfiguredError } = await import('../ai/resolveModel')
    mock.create.mockRejectedValueOnce(new ModelNotConfiguredError('尚无可用的 AI 模型。', 'agent'))

    const result = await invoke('execute', { sessionId: 'no-model', prompt: 'hi' })

    expect(result).toMatchObject({ success: false, code: 'MODEL_NOT_CONFIGURED' })
    expect(String(result.error)).toContain('尚无可用的 AI 模型')
  })

  it('插话等钩子时会话已经删除，不再登记图片附件', async () => {
    const sessionId = 'steer-deleted-during-hook'
    const entry = reserveRun(sessionId, event.sender.id)!
    const check = deferred<{ contexts: string[] }>()
    const userPromptSubmit = vi.fn(() => check.promise)
    Object.assign(entry, { agent, hooks: { userPromptSubmit } })
    const steering = invoke('steer', {
      sessionId,
      message: '加上这张图',
      images: [{ type: 'image', data: 'AQ==', mimeType: 'image/png' }]
    })
    const deleting = invoke('delete-session', { sessionId })
    activeAgents.release(sessionId)
    expect(await deleting).toMatchObject({ success: true })
    expect(mock.forgetAttachments).toHaveBeenCalledWith(sessionId)
    check.resolve({ contexts: [] })
    expect(await steering).toMatchObject({ success: false, code: 'NOT_RUNNING' })
    expect(userPromptSubmit).toHaveBeenCalledOnce()
    expect(mock.attachments).not.toHaveBeenCalled()
  })

  /**
   * steer 的第二道闸：进队之前要等附件落盘、媒体处理，这几秒里这一轮可能
   * 刚好跑完。那时内核的插话队列已经没人读了 —— 原来照样回「成功」，
   * 话就这么没了。拒出 NOT_RUNNING，调用方才说得出「这一轮刚好结束」。
   */
  it('等附件落盘期间这一轮结束：steer 按 NOT_RUNNING 拒', async () => {
    let releasePrompt: () => void = () => {}
    const reached = deferred<void>()
    agent.prompt.mockImplementationOnce(() => {
      reached.resolve()
      return new Promise<void>((resolve) => {
        releasePrompt = resolve
      })
    })
    const executing = invoke('execute', { sessionId: 'steer-late', prompt: 'work' })
    await reached.promise

    // 附件落盘卡住：插话停在准备阶段，这一轮在它下面跑完
    const saving = deferred<unknown[]>()
    mock.attachments.mockReturnValueOnce(saving.promise)
    const steering = invoke('steer', { sessionId: 'steer-late', message: '再加一句' })

    releasePrompt()
    // 等整个 handler 收完 —— finally 里才会从登记表摘掉这一轮
    await executing
    saving.resolve([])

    expect(await steering).toMatchObject({ success: false, code: 'NOT_RUNNING' })
  })
})

describe('用 Codex 跑的对话', () => {
  const model = { providerId: 'codex-cli', modelId: 'gpt-x' }

  beforeEach(() => {
    mock.codex.mockReset().mockResolvedValue({ success: true })
  })

  it('发消息、续跑都交给 Codex，盒子助手不装配', async () => {
    await invoke('execute', { sessionId: 'codex-run', prompt: 'hi', sessionModel: model })
    mock.loadOptions.mockResolvedValue({ mode: 'agent', model })
    await invoke('continue', { sessionId: 'codex-continue', mode: 'agent' })
    expect(mock.codex).toHaveBeenCalledTimes(2)
    expect(mock.codex.mock.calls[1]![1]).toMatchObject({
      prompt: expect.stringContaining('ontinue')
    })
    expect(mock.create).not.toHaveBeenCalled()
  })

  it('续跑使用新选的 Codex 模型，不跨到其他来源', async () => {
    mock.loadOptions.mockResolvedValue({ mode: 'agent', model })
    const selected = { ...model, modelId: 'gpt-y' }
    await invoke('continue', { sessionId: 'codex-change', sessionModel: selected })
    expect(mock.codex.mock.lastCall![1]).toMatchObject({ sessionModel: selected })
    await invoke('continue', {
      sessionId: 'codex-other',
      sessionModel: { providerId: 'unrelated', modelId: 'other' }
    })
    expect(mock.codex.mock.lastCall![1].sessionModel).toBeUndefined()
  })

  it('续跑听用户改过的归属，从没定过才回上次执行的工程', async () => {
    const a = { projectName: 'A', projectPath: 'D:/A' }
    const b = { projectName: 'B', projectPath: 'D:/B' }
    const resume = async (sessionId: string, saved: object): Promise<string | undefined> => {
      mock.loadOptions.mockResolvedValue({ mode: 'agent', model, project: a, ...saved })
      await invoke('continue', { sessionId, mode: 'agent' })
      const scope = mock.codex.mock.lastCall![2] as { sessionProject?: { name: string } }
      return scope.sessionProject?.name
    }
    setSessionBinding('codex-moved', b)
    expect(await resume('codex-moved', { sessionProject: a })).toBe('B')
    setSessionBinding('codex-unbound', null)
    expect(await resume('codex-unbound', {})).toBeUndefined()
    // 重启后归属表是空的，执行记录里的归属仍然有效
    expect(await resume('codex-restarted', { sessionProject: b })).toBe('B')
    expect(await resume('codex-never', {})).toBe('A')
  })

  it('压缩由 Codex 自己管，盒子不动它的记录', async () => {
    mock.loadOptions.mockResolvedValue({ mode: 'agent', model })
    expect(await invoke('compact', { sessionId: 'codex-compact' })).toEqual({
      success: false,
      reason: 'codex'
    })
    expect(mock.compact).not.toHaveBeenCalled()
  })
})
