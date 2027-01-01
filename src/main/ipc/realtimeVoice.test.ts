import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RealtimeSessionConfig } from '../ai/realtime/types'

const mock = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, args?: unknown, connectionId?: number) => unknown>(),
  connections: [] as Array<{
    history: RealtimeSessionConfig['history']
    instructions: string
    onEvent: RealtimeSessionConfig['onEvent']
    handle: {
      close: ReturnType<typeof vi.fn>
      announce: ReturnType<typeof vi.fn>
      appendAudio: ReturnType<typeof vi.fn>
      commitAudio: ReturnType<typeof vi.fn>
    }
  }>,
  readSettings: vi.fn(),
  cascadeMissing: vi.fn((): string[] => ['语音识别', '语音合成']),
  createCascadeDeps: vi.fn<(...args: unknown[]) => Promise<object>>(async () => ({})),
  cascadeOpened: [] as Array<{ instructions: string }>,
  sky: undefined as
    | undefined
    | {
        report: ReturnType<typeof vi.fn>
        listener: object
        voiceChanged: ReturnType<typeof vi.fn>
      },
  skyOwner: undefined as undefined | object,
  builtin: null as null | object,
  voice: undefined as
    | undefined
    | {
        speak: (text: string) => boolean
        hush: () => void
        running: () => number
        speaking: () => boolean
      }
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, fn: (event: unknown, args?: unknown) => unknown) =>
      mock.handlers.set(name, fn),
    on: (name: string, fn: (event: unknown, args?: unknown) => unknown) =>
      mock.handlers.set(name, fn)
  }
}))
vi.mock('../sky/current', () => ({
  bindSkyVoice: (port: typeof mock.voice) => (mock.voice = port),
  currentSky: () => mock.sky
}))
vi.mock('../voiceOverlay', () => ({
  desktopVoiceActive: () => !!mock.skyOwner,
  desktopVoiceMuted: () => false,
  desktopVoiceOwner: () => mock.skyOwner,
  showSkyOwner: vi.fn()
}))
vi.mock('../ai/stt/builtin', () => ({
  builtinSttModels: { store: { models: async () => mock.builtin } }
}))
vi.mock('../agent-v3/tools/adapted/project/splitByRisk', () => ({ createProjectListTool: vi.fn() }))
// 开会话时会在后台 import 整份工具注册表；不桩掉的话它在测试文件跑完后才失败并打日志，
// vitest 4 起这条迟到的日志会被记成 EnvironmentTeardownError，整轮门禁变红
vi.mock('../agent-v3/tools/registry', () => ({ listToolRisks: () => ({}) }))
vi.mock('../ai/credentials', () => ({ resolveApiKey: async () => 'test-placeholder' }))
vi.mock('../ai/store', () => ({ readSettings: mock.readSettings }))
vi.mock('../agent-v3/core/focusContext', () => ({ getFocusContext: vi.fn() }))
vi.mock('../services/project', () => ({ projectManager: { getInteractiveProjects: () => [] } }))
vi.mock('../ai/piCompletion', () => ({
  completeText: async () => '',
  resolveBinding: async () => ({ provider: {}, modelId: '' }),
  userMessage: (text: string) => text
}))
vi.mock('../ai/realtime/doubaoRealtime', () => ({
  DOUBAO_AUDIO: { inputSampleRate: 16000, outputSampleRate: 24000 },
  isDoubaoRealtimeUrl: () => false,
  openDoubaoRealtimeSession: vi.fn()
}))
vi.mock('../ai/realtime/cascadeDeps', () => ({
  missingForCascade: mock.cascadeMissing,
  createCascadeDeps: mock.createCascadeDeps
}))
vi.mock('../ai/realtime/cascadeRealtime', () => ({
  CASCADE_AUDIO: { inputSampleRate: 16000, outputSampleRate: 24000 },
  openCascadeSession: (config: RealtimeSessionConfig) => {
    mock.cascadeOpened.push({ instructions: config.instructions })
    return { close: vi.fn(), announce: vi.fn(), appendAudio: vi.fn() }
  }
}))
vi.mock('../ai/realtime/openaiRealtime', () => ({
  OPENAI_AUDIO: { inputSampleRate: 24000, outputSampleRate: 24000 },
  openOpenAiRealtimeSession: (config: RealtimeSessionConfig) => {
    const handle = {
      close: vi.fn(),
      announce: vi.fn(),
      appendAudio: vi.fn(),
      commitAudio: vi.fn(),
      sendText: vi.fn(),
      cancelResponse: vi.fn(),
      sendToolResults: vi.fn()
    }
    mock.connections.push({
      onEvent: config.onEvent,
      history: config.history,
      instructions: config.instructions,
      handle
    })
    return handle
  }
}))
const settings = {
  roles: { realtime: { providerId: 'test', modelId: 'test-model' } },
  providers: [{ id: 'test', baseUrl: 'https://test.invalid/v1', apiKey: '', models: [] }]
}

describe('语音 IPC 生命周期', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetModules()
    mock.handlers.clear()
    mock.connections.length = 0
    mock.readSettings.mockReset().mockResolvedValue(settings)
  })
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  async function harness(yieldDictation?: () => void): Promise<{
    sender: { id: number; isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> }
    invoke: (name: string, args?: unknown) => unknown
    start: () => Promise<void>
    notifyAgentRun: typeof import('../agent-v3/host/runObserver').notifyAgentRun
  }> {
    const { registerRealtimeVoiceIPC } = await import('./realtimeVoice')
    const { notifyAgentRun } = await import('../agent-v3/host/runObserver')
    registerRealtimeVoiceIPC(yieldDictation)
    const sender = { id: 1, isDestroyed: () => false, send: vi.fn() }
    const invoke = (name: string, args?: unknown): unknown =>
      mock.handlers.get(`realtime-voice:${name}`)!({ sender }, args)
    const start = async (): Promise<void> => {
      const result = (await invoke('start')) as { connectionId: number }
      mock.connections.at(-1)!.onEvent({ type: 'ready' })
      await vi.advanceTimersByTimeAsync(0)
      invoke('playback-ready', result.connectionId)
    }
    return { sender, invoke, start, notifyAgentRun }
  }

  it('通话等待配置期间抢占独立听写，取消后释放', async () => {
    const release = vi.fn()
    const { invoke } = await harness(release)
    const { isRealtimeVoiceBusy } = await import('./realtimeVoice')
    const gate = Promise.withResolvers<typeof settings>()
    mock.readSettings.mockReturnValueOnce(gate.promise)
    const call = invoke('start')
    expect(release).toHaveBeenCalledOnce()
    expect(isRealtimeVoiceBusy()).toBe(true)
    await invoke('stop')
    expect(isRealtimeVoiceBusy()).toBe(false)
    gate.resolve(settings)
    await expect(call).resolves.toMatchObject({ ok: false })
    expect(mock.connections).toHaveLength(0)
  })

  it('中途开启语音保留长回复末尾的下一步问题，且不扩大历史预算', async () => {
    const { invoke } = await harness()
    const opening = '修复已经完成。'
    const ending = '要不要推送到远端？我只在本地提交了，没有 push。'
    await invoke('start', {
      history: [
        { role: 'user', text: '修复问题' },
        { role: 'assistant', text: opening + '验证结果。'.repeat(300) + ending }
      ]
    })
    const history = mock.connections[0].history!
    expect(history[0]).toEqual({ role: 'user', text: '修复问题' })
    expect(history[1].text.startsWith(opening)).toBe(true)
    expect(history[1].text.endsWith(ending)).toBe(true)
    expect(history[1].text).toBe(opening + '验证结果。'.repeat(300) + ending)
    await invoke('stop')
  })

  it('最新轮过长时通知模型缺少历史，不能当成新对话', async () => {
    const { invoke } = await harness()
    await invoke('start', {
      history: [
        { role: 'user', text: '请求' },
        { role: 'assistant', text: '很长的回答'.repeat(2000) }
      ]
    })
    expect(mock.connections[0].history).toEqual([])
    expect(mock.connections[0].instructions).toContain('并非新对话')
    await invoke('stop')
  })

  it('没有等待审批时提示接续普通对话，不声称没有上下文', async () => {
    const { invoke } = await harness()
    expect(invoke('approve-task', {})).toMatchObject({
      found: false,
      text: expect.stringContaining('dispatch_task')
    })
  })

  it('详细反馈关闭自动结束后，空闲不会挂断', async () => {
    const { invoke, start } = await harness()
    invoke('anti-silence', true)
    invoke('auto-hangup', false)
    await start()
    await vi.advanceTimersByTimeAsync(240_000)
    expect(mock.connections[0].handle.announce).not.toHaveBeenCalled()
    expect(mock.connections[0].handle.close).not.toHaveBeenCalled()
    await invoke('stop')
  })

  it('简洁反馈开启自动结束后，空闲告别完成会关闭通话', async () => {
    const { invoke, start } = await harness()
    invoke('anti-silence', false)
    invoke('auto-hangup', true)
    await start()
    await vi.advanceTimersByTimeAsync(210_000)
    expect(mock.connections[0].handle.announce).toHaveBeenCalledTimes(3)
    expect(mock.connections[0].handle.close).toHaveBeenCalledOnce()
  })

  it('简洁反馈可自动结束，告别期间关闭开关取消挂断', async () => {
    const { invoke, start } = await harness()
    invoke('anti-silence', false)
    invoke('auto-hangup', true)
    await start()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(mock.connections[0].handle.announce).toHaveBeenCalledTimes(3)
    invoke('auto-hangup', false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mock.connections[0].handle.close).not.toHaveBeenCalled()
    await invoke('stop')
  })

  it('挂断期间仍跟踪完成结果，再连后能继续派发', async () => {
    const { invoke, start, notifyAgentRun } = await harness()
    await start()
    const task = invoke('dispatch', {
      instruction: 'create material',
      agentSessionId: 'worker'
    }) as { taskId: string }
    await invoke('stop')
    notifyAgentRun({ type: 'done', sessionId: 'worker' })
    notifyAgentRun({ type: 'released', sessionId: 'worker' })
    await start()
    expect(
      (invoke('describe-task', { taskId: task.taskId }) as { text: string }).text
    ).not.toContain('还在跑')
    expect(invoke('dispatch', { instruction: 'next job', agentSessionId: 'worker' })).toMatchObject(
      { action: 'start' }
    )
    await invoke('stop')
  })

  /*
   * 用户说「不用了，再见」，助手道了别，麦克风却一直开着 —— 他以为挂了，
   * 接下来在旁边说的每句话还在往上传。防冷场那条路只认「没人说话」，听不懂道别。
   */
  it('说了再见就能挂，但有活在跑时先拦一次，用户坚持才放行', async () => {
    const { invoke, start } = await harness()
    await start()

    expect(invoke('end-call', {})).toMatchObject({ hangUp: true })

    invoke('dispatch', { instruction: '删掉那些测试分组', agentSessionId: 'worker' })
    const blocked = invoke('end-call', {}) as { hangUp: boolean; text: string }
    expect(blocked.hangUp).toBe(false)
    // 拦下来之后要让模型说得出在跑什么，只说「不行」的话用户不知道该怎么办
    expect(blocked.text).toContain('删掉那些测试分组')
    expect(invoke('end-call', { force: true })).toMatchObject({ hangUp: true })

    // 挂断本身仍然走渲染层 —— 告别得先念完，这里只回答「能不能」
    expect(mock.connections[0].handle.close).not.toHaveBeenCalled()
    await invoke('stop')
  })

  it('旧连接关闭或报错，不转发给新通话也不关闭新通话', async () => {
    const { sender, invoke, start } = await harness()
    await start()
    await invoke('stop')
    await start()
    sender.send.mockClear()
    mock.connections[0].onEvent({ type: 'closed' })
    mock.connections[0].onEvent({ type: 'error', message: 'old failure' })
    expect(sender.send).not.toHaveBeenCalled()
    expect(mock.connections[1].handle.close).not.toHaveBeenCalled()
    mock.connections[1].onEvent({ type: 'assistant-text', text: '新通话' })
    expect(sender.send).toHaveBeenCalledWith('realtime-voice:event', {
      type: 'assistant-text',
      text: '新通话'
    })
    await invoke('stop')
  })

  it('重连后等待播放设备就绪才派队列和播报，旧就绪通知无效', async () => {
    const { sender, invoke, start, notifyAgentRun } = await harness()
    await start()
    invoke('dispatch', { instruction: 'first', agentSessionId: 'worker' })
    invoke('dispatch', {
      instruction: 'second',
      executionInstruction: 'second only A',
      agentSessionId: 'worker'
    })
    await invoke('stop')
    notifyAgentRun({ type: 'done', sessionId: 'worker' })
    notifyAgentRun({ type: 'released', sessionId: 'worker' })
    const result = (await invoke('start')) as { connectionId: number }
    mock.connections[1].onEvent({ type: 'ready' })
    await vi.advanceTimersByTimeAsync(0)
    sender.send.mockClear()
    invoke('playback-ready', result.connectionId - 2)
    expect(sender.send).not.toHaveBeenCalled()
    expect(mock.connections[1].handle.announce).not.toHaveBeenCalled()
    invoke('playback-ready', result.connectionId)
    expect(sender.send).toHaveBeenCalledWith(
      'realtime-voice:run-task',
      expect.objectContaining({
        instruction: 'second',
        executionInstruction: 'second only A',
        attempt: 1
      })
    )
    expect(mock.connections[1].handle.announce).toHaveBeenCalled()
    await invoke('stop')
  })

  it('问答结束通知带上任务号，不广播其他会话或过期问题', async () => {
    const { sender, invoke, start, notifyAgentRun } = await harness()
    await start()
    const task = invoke('dispatch', { instruction: 'work', agentSessionId: 'worker' }) as {
      taskId: string
    }
    notifyAgentRun({
      type: 'question',
      sessionId: 'worker',
      toolCallId: 'question-1',
      questions: []
    })
    sender.send.mockClear()
    notifyAgentRun({ type: 'question-settled', sessionId: 'other', toolCallId: 'question-other' })
    notifyAgentRun({ type: 'question-settled', sessionId: 'worker', toolCallId: 'question-old' })
    expect(sender.send).not.toHaveBeenCalled()
    notifyAgentRun({ type: 'question-settled', sessionId: 'worker', toolCallId: 'question-1' })
    expect(sender.send).toHaveBeenCalledWith('realtime-voice:event', {
      type: 'question-settled',
      taskId: task.taskId
    })
    await invoke('stop')
  })

  it('反问念出去后把下一句当答案；Sky 开着时那句是说给 Sky 的，不能当答案', async () => {
    const { sender, invoke, start, notifyAgentRun } = await harness()
    await start()
    invoke('dispatch', { instruction: 'work', agentSessionId: 'worker' })
    const ask = async (id: string): Promise<unknown[]> => {
      sender.send.mockClear()
      notifyAgentRun({
        type: 'question',
        sessionId: 'worker',
        toolCallId: id,
        questions: [
          { header: '颜色', question: `${id} 用什么颜色？`, multiSelect: false, options: [] }
        ]
      })
      await vi.advanceTimersByTimeAsync(20_000)
      const events = sender.send.mock.calls.map((call) => call[1] as { type?: string })
      notifyAgentRun({ type: 'question-settled', sessionId: 'worker', toolCallId: id })
      return events.filter((event) => event.type === 'question-announced')
    }
    expect(await ask('q1')).toHaveLength(1)
    mock.sky = { report: vi.fn(), listener: {}, voiceChanged: vi.fn() }
    expect(await ask('q2')).toEqual([])
    expect(mock.sky.report).toHaveBeenCalled()
    mock.sky = undefined
    await invoke('stop')
  })

  it('参考板只能在屏幕上选：下一句不当答案，口头的回答和插话都不转', async () => {
    const { sender, invoke, start, notifyAgentRun } = await harness()
    const { showSkyOwner } = await import('../voiceOverlay')
    vi.mocked(showSkyOwner).mockClear()
    await start()
    invoke('dispatch', { instruction: 'work', agentSessionId: 'worker' })
    sender.send.mockClear()
    notifyAgentRun({
      type: 'question',
      sessionId: 'worker',
      toolCallId: 'board',
      questions: [
        {
          header: '参考',
          question: '森林',
          multiSelect: true,
          options: [],
          referenceBoard: { title: '森林', items: [] }
        }
      ]
    })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(showSkyOwner).toHaveBeenCalledOnce()
    expect(mock.connections[0].handle.announce).toHaveBeenCalledWith(
      expect.objectContaining({ speech: expect.stringContaining('参考板') })
    )
    expect(sender.send).not.toHaveBeenCalledWith(
      'realtime-voice:event',
      expect.objectContaining({ type: 'question-announced' })
    )
    expect(invoke('answer-question', {})).toMatchObject({
      found: false,
      text: expect.stringContaining('参考板')
    })
    const steer = { instruction: '第二张', agentSessionId: 'worker', when: 'now' }
    expect(invoke('dispatch', steer)).toMatchObject({
      ok: false,
      ack: expect.stringContaining('没有转过去')
    })
    await invoke('stop')
  })

  it('Sky 派的活等审批时，用户说「同意」不当成已经转过去', async () => {
    const { invoke, start, notifyAgentRun } = await harness()
    await start()
    mock.sky = { report: vi.fn(), listener: {}, voiceChanged: vi.fn() }
    invoke('dispatch', { instruction: 'job', agentSessionId: 'worker' })
    const approval = { sessionId: 'worker', toolCallId: 'a1' }
    notifyAgentRun({
      type: 'approval',
      ...approval,
      toolName: 'delete_file',
      risk: 'write',
      allowAlways: false
    })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mock.sky.report).toHaveBeenCalledWith(
      expect.stringContaining('确认卡片'),
      expect.stringContaining('转不过去')
    )
    const agree = { instruction: '同意', agentSessionId: 'worker', when: 'now' }
    expect(invoke('dispatch', agree)).toMatchObject({
      ok: false,
      ack: expect.stringContaining('确认卡片')
    })
    notifyAgentRun({ type: 'approval-settled', ...approval })
    expect(invoke('dispatch', agree)).toMatchObject({ ok: true, action: 'steer' })
    mock.sky = undefined
    await invoke('stop')
  })

  it('Sky 叫停时渲染层排着的音频也掐掉，念没念完随时告诉 Sky', async () => {
    const { sender, invoke, start } = await harness()
    await start()
    mock.sky = { report: vi.fn(), listener: {}, voiceChanged: vi.fn() }
    mock.skyOwner = sender
    invoke('floor', { assistantSpeaking: true })
    expect(mock.voice!.speaking()).toBe(true)
    expect(mock.sky.voiceChanged).toHaveBeenCalledOnce()
    sender.send.mockClear()
    mock.voice!.hush()
    expect(sender.send.mock.calls).toEqual([
      ['realtime-voice:event', { type: 'interrupted' }],
      ['realtime-voice:event', { type: 'user-speech-done' }]
    ])
    await invoke('stop')
    expect(mock.voice!.speaking()).toBe(false)
    expect(mock.sky.voiceChanged).toHaveBeenCalledTimes(2)
    mock.sky = undefined
    mock.skyOwner = undefined
  })

  it('语音任务等审批时叫回主窗口，别的对话不管', async () => {
    const { invoke, start, notifyAgentRun } = await harness()
    const { showSkyOwner } = await import('../voiceOverlay')
    const show = vi.mocked(showSkyOwner)
    show.mockClear()
    await start()
    invoke('dispatch', { instruction: 'job', agentSessionId: 'worker' })
    const approval = {
      type: 'approval',
      toolCallId: 'a1',
      toolName: 'ue_save',
      risk: 'write',
      allowAlways: false
    } as const
    notifyAgentRun({ ...approval, sessionId: 'other' })
    expect(show).not.toHaveBeenCalled()
    notifyAgentRun({ ...approval, sessionId: 'worker' })
    expect(show).toHaveBeenCalledOnce()
    await invoke('stop')
  })

  it('读取配置时取消连接，迟到的配置不能再开网络连接', async () => {
    const { invoke } = await harness()
    let resolveSettings: (value: typeof settings) => void = () => {}
    mock.readSettings.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSettings = resolve
        })
    )
    const starting = invoke('start')
    await invoke('stop')
    resolveSettings(settings)
    await expect(starting).resolves.toMatchObject({ ok: false })
    expect(mock.connections).toHaveLength(0)
  })

  /** 还没开好时，别的窗口来一句 stop（比如被让掉的 Spotlight 收尾）不能把这一路取消掉 */
  it('开到一半时别的窗口来 stop：不取消', async () => {
    const { invoke } = await harness()
    let resolveSettings: (value: typeof settings) => void = () => {}
    mock.readSettings.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSettings = resolve
        })
    )
    const starting = invoke('start')
    await mock.handlers.get('realtime-voice:stop')!({ sender: { id: 2 } })
    resolveSettings(settings)

    await expect(starting).resolves.toMatchObject({ ok: true })
    expect(mock.connections).toHaveLength(1)
  })

  it('通话等待配置时备用听写不占麦，松开听写键也不能取消通话', async () => {
    const { invoke } = await harness()
    const spotlight = { id: 2, isDestroyed: () => false, send: vi.fn() }
    const gate = Promise.withResolvers<typeof settings>()
    mock.readSettings.mockReturnValueOnce(gate.promise)
    const call = invoke('start')
    await expect(
      mock.handlers.get('realtime-voice:start-dictation')!({ sender: spotlight })
    ).resolves.toMatchObject({ ok: false, reason: 'busy' })
    await mock.handlers.get('realtime-voice:stop')!({ sender: spotlight })
    expect(mock.connections).toHaveLength(0)
    gate.resolve(settings)
    await expect(call).resolves.toMatchObject({ ok: true })
    expect(mock.connections).toHaveLength(1)
    expect(mock.connections[0].handle.close).not.toHaveBeenCalled()
  })

  it('通话接管已经打开的备用听写，被让掉的那路关掉', async () => {
    const { invoke } = await harness()
    const spotlight = { id: 2, isDestroyed: () => false, send: vi.fn() }
    const dictation = mock.handlers.get('realtime-voice:start-dictation')!({ sender: spotlight })

    await expect(dictation).resolves.toMatchObject({ ok: true })
    const call = invoke('start')
    await expect(call).resolves.toMatchObject({ ok: true })

    expect(mock.connections).toHaveLength(2)
    // 听写那路（先开的）被通话让掉并关掉了，Spotlight 收到一声 closed，带着「被别处接走」的原因
    expect(mock.connections[0].handle.close).toHaveBeenCalled()
    expect(spotlight.send).toHaveBeenCalledWith('realtime-voice:event', {
      type: 'closed',
      reason: 'taken_over'
    })
  })

  it('同窗口旧听写的收尾不能挂断正在接通或已经接通的通话', async () => {
    const { invoke, sender } = await harness()
    const previous = (await invoke('start-dictation')) as { connectionId: number }
    expect(previous.connectionId).toBe(0)
    await invoke('commit-audio', previous.connectionId)
    expect(mock.connections[0].handle.commitAudio).toHaveBeenCalledOnce()
    const gate = Promise.withResolvers<typeof settings>()
    mock.readSettings.mockReturnValueOnce(gate.promise)
    const call = invoke('start')
    await invoke('stop', previous.connectionId)
    gate.resolve(settings)
    await expect(call).resolves.toMatchObject({ ok: true })
    const current = mock.connections[1].handle
    await invoke('stop', previous.connectionId)
    await invoke('commit-audio', previous.connectionId)
    const audio = mock.handlers.get('realtime-voice:audio')!
    audio({ sender }, 'old', previous.connectionId)
    invoke('audio', 'current')
    expect(current.appendAudio.mock.calls).toEqual([['current']])
    expect(current.commitAudio).not.toHaveBeenCalled()
    expect(current.close).not.toHaveBeenCalled()
    await invoke('stop')
    expect(current.close).toHaveBeenCalledOnce()
  })

  it('听写等密钥期间通话先接上了：听写回 busy，不盖掉通话', async () => {
    const { invoke } = await harness()
    const spotlight = { id: 2, isDestroyed: () => false, send: vi.fn() }
    let resolveDictation: (value: typeof settings) => void = () => {}
    mock.readSettings.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDictation = resolve
        })
    )
    const dictation = mock.handlers.get('realtime-voice:start-dictation')!({ sender: spotlight })
    await expect(invoke('start')).resolves.toMatchObject({ ok: true })
    resolveDictation(settings)

    await expect(dictation).resolves.toMatchObject({ ok: false, reason: 'busy' })
    expect(mock.connections).toHaveLength(1)
    expect(mock.connections[0].handle.close).not.toHaveBeenCalled()
  })
})

/**
 * 没绑实时语音，但识别、合成、对话模型都配齐了：通话改走拼装的那一路。
 * 绑了实时语音就一定用它 —— 端到端的比拼装的快，不该被另外三样顶替。
 */
describe('没绑实时语音时的拼装通话', () => {
  const withoutRealtime = {
    roles: {},
    providers: [{ id: 'test', baseUrl: 'https://test.invalid/v1', apiKey: '', models: [] }]
  }

  beforeEach(() => {
    vi.resetModules()
    mock.handlers.clear()
    mock.connections.length = 0
    mock.cascadeOpened.length = 0
    mock.readSettings.mockReset().mockResolvedValue(withoutRealtime)
    mock.cascadeMissing.mockReset()
  })

  async function invoker(): Promise<(name: string, args?: unknown) => unknown> {
    const { registerRealtimeVoiceIPC } = await import('./realtimeVoice')
    registerRealtimeVoiceIPC()
    const sender = { id: 1, isDestroyed: () => false, send: vi.fn() }
    return (name, args) => mock.handlers.get(`realtime-voice:${name}`)!({ sender }, args)
  }

  it('三样配齐：开拼装会话，进 16k 出 24k', async () => {
    mock.cascadeMissing.mockReturnValue([])
    const invoke = await invoker()
    await expect(invoke('audio-spec')).resolves.toEqual({
      ok: true,
      inputSampleRate: 16000,
      outputSampleRate: 24000
    })
    await expect(invoke('start')).resolves.toMatchObject({ ok: true, inputSampleRate: 16000 })
    expect(mock.cascadeOpened).toHaveLength(1)
    expect(mock.connections).toHaveLength(0)
    await invoke('stop')
  })

  describe('Sky', () => {
    const doubao = (kind: string): unknown => ({
      id: `doubao-${kind}`,
      kind,
      apiKey: { kind: 'stored' },
      models: [{ id: `seed-${kind}` }]
    })
    beforeEach(() => {
      mock.sky = { report: vi.fn(), listener: {}, voiceChanged: vi.fn() }
      mock.skyOwner = { id: 1, isDestroyed: () => false, send: vi.fn() }
      mock.createCascadeDeps.mockClear()
    })
    afterEach(() => {
      mock.sky = undefined
      mock.skyOwner = undefined
      mock.builtin = null
    })

    it('用用户选的识别和合成，没选的那样才用豆包', async () => {
      mock.readSettings.mockResolvedValue({
        roles: { stt: { providerId: 'mine', modelId: 'm' } },
        providers: [doubao('stt'), doubao('tts')]
      })
      const invoke = await invoker()
      await invoke('start')
      expect(mock.createCascadeDeps).toHaveBeenLastCalledWith(
        undefined,
        expect.objectContaining({
          listener: mock.sky!.listener,
          stt: { providerId: 'mine', modelId: 'm' },
          tts: { providerId: 'doubao-tts', modelId: 'seed-tts' }
        })
      )
      await invoke('stop')
    })

    it('选的识别服务开在本机却没启动：换成自带的并说一声；自带的没下载就说清怎么办', async () => {
      const providers = [{ id: 'mine', kind: 'stt', baseUrl: 'http://127.0.0.1:1/api' }]
      const stt = { providerId: 'mine', modelId: 'm' }
      mock.readSettings.mockResolvedValue({ roles: { stt }, providers })
      const invoke = await invoker()
      await expect(invoke('start')).resolves.toMatchObject({ ok: false, code: 'unconfigured' })
      mock.builtin = {}
      await invoke('start')
      expect(mock.createCascadeDeps).toHaveBeenLastCalledWith(
        undefined,
        expect.objectContaining({
          stt: { providerId: 'builtin-stt', modelId: 'zipformer-sensevoice' }
        })
      )
      expect((mock.skyOwner as { send: unknown }).send).toHaveBeenCalledWith(
        'sky:event',
        expect.objectContaining({ type: 'say' })
      )
      await invoke('stop')
    })

    it('什么都没配，自带的识别下载好了就用它，没有合成也能开', async () => {
      mock.readSettings.mockResolvedValue({ roles: {}, providers: [] })
      mock.builtin = {}
      const invoke = await invoker()
      await expect(invoke('start')).resolves.toMatchObject({ ok: true, inputSampleRate: 16000 })
      expect(mock.createCascadeDeps).toHaveBeenLastCalledWith(
        undefined,
        expect.objectContaining({
          stt: { providerId: 'builtin-stt', modelId: 'zipformer-sensevoice' },
          tts: undefined
        })
      )
      await invoke('stop')
    })

    it('一个识别都没有：说清去哪儿配，打字照样能用', async () => {
      mock.readSettings.mockResolvedValue({ ...settings })
      const invoke = await invoker()
      await expect(invoke('start')).resolves.toMatchObject({
        ok: false,
        code: 'unconfigured',
        error: expect.stringContaining('语音识别')
      })
    })

    it('没开麦时，后台任务的结果也送到 Sky', async () => {
      vi.useFakeTimers()
      const { notifyAgentRun } = await import('../agent-v3/host/runObserver')
      const invoke = await invoker()
      invoke('dispatch', { instruction: '建一个门', agentSessionId: 'worker' })
      notifyAgentRun({ type: 'started', sessionId: 'worker' })
      expect(mock.voice!.running()).toBe(1)
      notifyAgentRun({
        type: 'report',
        sessionId: 'worker',
        status: 'done',
        message: '门做好了'
      })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(mock.sky!.report).toHaveBeenCalledWith(
        expect.stringContaining('门做好了'),
        expect.any(String)
      )
      expect(mock.voice!.speak('在')).toBe(false)
      vi.useRealTimers()
    })
  })

  it('缺了哪样：照旧报没配实时语音，并说出另一条路', async () => {
    mock.cascadeMissing.mockReturnValue(['语音合成'])
    const invoke = await invoker()
    const result = (await invoke('start')) as { ok: boolean; error?: string }
    expect(result.ok).toBe(false)
    expect(result.error).toContain('「语音识别」和「语音合成」')
    expect(mock.cascadeOpened).toHaveLength(0)
  })

  it('绑了实时语音：用它，不看另外三样', async () => {
    mock.readSettings.mockResolvedValue(settings)
    mock.cascadeMissing.mockReturnValue([])
    const invoke = await invoker()
    await invoke('start')
    expect(mock.connections).toHaveLength(1)
    expect(mock.cascadeOpened).toHaveLength(0)
    await invoke('stop')
  })
})
