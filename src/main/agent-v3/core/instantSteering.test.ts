/** @vitest-environment node */
import { Agent, type AgentEvent, type StreamFn } from '@earendil-works/pi-agent-core'
import { createAssistantMessageEventStream, createModels } from '@earendil-works/pi-ai'
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall
} from '@earendil-works/pi-ai/providers/faux'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { cancelSteer, queueSteer, type PendingSteer } from '../host/steerQueue'
import { defineTool, type UnrealAgentTool } from '../tools/defineTool'
import { EDITOR_NAMESPACE } from '../tools/toolNames'
import { InstantSteering } from './instantSteering'

function controlled(
  name: string,
  namespace = 'aigc'
): {
  tool: UnrealAgentTool
  release: (text: string) => void
  reject: (error: Error) => void
  execute: (stop?: AbortSignal) => Promise<{ text: string }>
  signal: () => AbortSignal | undefined
} {
  let release!: (text: string) => void
  let reject!: (err: Error) => void
  let signal: AbortSignal | undefined
  const pending = new Promise<string>((resolve, fail) => {
    release = resolve
    reject = fail
  })
  const execute = vi.fn(async (stop?: AbortSignal) => {
    signal = stop
    return { text: await pending }
  })
  const tool = defineTool({
    name,
    namespace,
    description: name,
    risk: name === 'web_read' ? 'safe' : 'mutating',
    concurrency: 'sequential',
    input: z.object({}),
    execute: (_, ctx) => execute(ctx.signal)
  })
  return { tool, release, reject, execute, signal: () => signal }
}

const call = (name: string, id = 'one'): ReturnType<typeof fauxAssistantMessage> =>
  fauxAssistantMessage([fauxToolCall(name, {}, { id })])

function setup(
  tools: UnrealAgentTool[],
  first?: StreamFn
): {
  agent: Agent
  steer: (text: string) => string
  pending: PendingSteer[]
  inputs: string[]
  events: AgentEvent[]
  faux: ReturnType<typeof fauxProvider>
  after: () => Promise<undefined>
  blocked: Set<string>
} {
  const faux = fauxProvider({ tokensPerSecond: 100000 })
  const models = createModels()
  models.setProvider(faux.provider)
  const steering = new InstantSteering()
  const inputs: string[] = []
  const events: AgentEvent[] = []
  const pending: PendingSteer[] = []
  const after = vi.fn(async () => undefined)
  const agent = new Agent({
    streamFn: (model, context, options) => {
      inputs.push(JSON.stringify(context.messages))
      if (inputs.length === 1 && first) return first(model, context, options)
      return models.streamSimple(model, context, options)
    },
    initialState: {
      model: faux.getModel(),
      systemPrompt: 'test',
      tools: tools.map((tool) => steering.wrap(tool as UnrealAgentTool<never>))
    },
    steeringMode: 'all',
    toolExecution: 'parallel',
    afterToolCall: after
  })
  const blocked = new Set<string>()
  steering.bind(agent, blocked)
  agent.subscribe((event) => {
    events.push(event)
  })
  const steer = (text: string): string =>
    queueSteer(pending, agent, text, { role: 'user', content: text, timestamp: 0 })
  return { agent, steer, pending, inputs, events, faux, after, blocked }
}

describe('即时插话', () => {
  it('模型没有返回响应头也立即续推理，旧流迟到的工具调用不会执行', async () => {
    const work = controlled('generate_image')
    const old = createAssistantMessageEventStream()
    let stop: AbortSignal | undefined
    const { agent, steer, faux, inputs, events } = setup([work.tool], (_, __, options) => {
      stop = options?.signal
      return old
    })
    faux.setResponses([fauxAssistantMessage('new plan')])
    const run = agent.prompt('old plan')
    await vi.waitFor(() => expect(stop).toBeDefined())
    steer('use browser')
    expect(stop?.aborted).toBe(true)
    expect(agent.signal?.aborted).toBe(false)
    await run
    old.push({ type: 'done', reason: 'toolUse', message: call('generate_image') })
    old.end()
    expect(work.execute).not.toHaveBeenCalled()
    expect(inputs[1]).toContain('use browser')
    expect(events.filter((e) => e.type === 'agent_end')).toHaveLength(1)
    expect(agent.state.errorMessage).toBeUndefined()
  })

  it('输出中插话保留正文，不执行半截工具调用，也不被内部来信抢占', async () => {
    const work = controlled('generate_image')
    const old = createAssistantMessageEventStream()
    const { agent, steer, faux, inputs } = setup([work.tool], () => old)
    faux.setResponses([fauxAssistantMessage('changed')])
    const run = agent.prompt('first')
    const partial = fauxAssistantMessage([
      { type: 'text', text: 'visible' },
      { type: 'thinking', thinking: 'private' },
      fauxToolCall('generate_image', {}, { id: 'partial-id' })
    ])
    old.push({ type: 'start', partial })
    await vi.waitFor(() => expect(agent.state.streamingMessage).toBeDefined())
    agent.steer({ role: 'user', content: 'team', timestamp: 0 })
    expect(inputs).toHaveLength(1)
    steer('switch')
    await run
    old.end(partial)
    expect(inputs[1]).toContain('visible')
    expect(inputs[1]).toContain('team')
    expect(inputs[1]).toContain('switch')
    expect(inputs[1]).not.toContain('partial-id')
    expect(inputs[1]).not.toContain('private')
    expect(work.execute).not.toHaveBeenCalled()
  })

  it('编辑器操作不被中止，后面的同批写入不派发，保留真实结果和未撤回的指令', async () => {
    const edit = controlled('editor_save_all', EDITOR_NAMESPACE)
    const { agent, steer, pending, faux, inputs, blocked } = setup([edit.tool])
    faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall(edit.tool.name, {}, { id: 'a' }),
        fauxToolCall(edit.tool.name, {}, { id: 'b' })
      ]),
      fauxAssistantMessage('done')
    ])
    const run = agent.prompt('edit')
    await vi.waitFor(() => expect(edit.execute).toHaveBeenCalledOnce())
    steer('new direction')
    const id = steer('withdraw this')
    expect(cancelSteer(pending, agent, id)).toBe('cancelled')
    expect(edit.signal()?.aborted).toBe(false)
    expect(inputs).toHaveLength(1)
    edit.release('saved in editor')
    await run
    expect(inputs[1]).toContain('saved in editor')
    expect(inputs[1]).toContain('new direction')
    expect(inputs[1]).not.toContain('withdraw this')
    expect(edit.execute).toHaveBeenCalledOnce()
    expect(blocked.has('b')).toBe(true)
  })

  it('后台计费任务只提交一次，允许连续插话，真实结果进原回执且只结束一次', async () => {
    const music = controlled('generate_video')
    const { agent, steer, faux, inputs, events, after } = setup([music.tool])
    faux.setResponses([
      call(music.tool.name),
      call(music.tool.name, 'retry'),
      fauxAssistantMessage('browser'),
      fauxAssistantMessage('still active'),
      call(music.tool.name, 'again'),
      fauxAssistantMessage('finished')
    ])
    const run = agent.prompt('make music')
    await vi.waitFor(() => expect(music.execute).toHaveBeenCalledOnce())
    steer('use browser')
    await vi.waitFor(() => expect(inputs).toHaveLength(3))
    expect(inputs[1]).toContain('use browser')
    expect(inputs[2]).toContain('未重复提交')
    expect(music.signal()?.aborted).toBe(false)
    expect(events.some((e) => e.type === 'tool_execution_end' && e.toolCallId === 'one')).toBe(
      false
    )
    steer('update')
    await vi.waitFor(() => expect(inputs[3]).toContain('update'))
    music.release('original.mp3')
    await run
    expect(inputs[4]).toContain('original.mp3')
    expect(inputs[4]).not.toContain('backgroundToolCall')
    expect(music.execute).toHaveBeenCalledOnce()
    expect(
      events.filter((e) => e.type === 'tool_execution_end' && e.toolCallId === 'one')
    ).toHaveLength(1)
    expect(after).toHaveBeenCalledTimes(3)
    expect(
      agent.state.messages.filter((m) => m.role === 'toolResult' && m.toolCallId === 'one')
    ).toHaveLength(1)
  })

  it('后台失败按失败交回', async () => {
    const task = controlled('generate_video')
    const { agent, steer, faux, inputs, events } = setup([task.tool])
    faux.setResponses([
      call(task.tool.name),
      fauxAssistantMessage('checking'),
      fauxAssistantMessage('failed')
    ])
    const run = agent.prompt('video')
    await vi.waitFor(() => expect(task.execute).toHaveBeenCalledOnce())
    steer('keep talking')
    await vi.waitFor(() => expect(inputs).toHaveLength(2))
    task.reject(new Error('provider refused'))
    await run
    expect(inputs[2]).toContain('provider refused')
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'tool_execution_end', isError: true })
    )
  })

  it('后台编译不被打断，也不能并发写工程', async () => {
    const build = controlled('publish_playtest')
    const edit = controlled('editor_save_all', EDITOR_NAMESPACE)
    const { agent, steer, faux, inputs } = setup([build.tool, edit.tool])
    faux.setResponses([
      call(build.tool.name),
      call(edit.tool.name, 'two'),
      fauxAssistantMessage('waiting'),
      fauxAssistantMessage('done')
    ])
    const run = agent.prompt('compile')
    await vi.waitFor(() => expect(build.execute).toHaveBeenCalledOnce())
    steer('what happened')
    await vi.waitFor(() => expect(inputs[2]).toContain('为保护工程'))
    expect(build.signal()?.aborted).toBe(false)
    build.release('compile complete')
    await run
    expect(edit.execute).not.toHaveBeenCalled()
    expect(inputs[3]).toContain('compile complete')
  })

  it('只读查询可以放弃等待，排队不触发插话', async () => {
    const read = controlled('web_read', 'web')
    const { agent, steer, faux, inputs } = setup([read.tool])
    faux.setResponses([
      call(read.tool.name),
      fauxAssistantMessage('new'),
      fauxAssistantMessage('last')
    ])
    const run = agent.prompt('read')
    await vi.waitFor(() => expect(read.execute).toHaveBeenCalledOnce())
    agent.followUp({ role: 'user', content: 'queued', timestamp: 0 })
    expect(read.signal()?.aborted).toBe(false)
    steer('instead')
    await run
    expect(read.signal()?.aborted).toBe(true)
    expect(inputs[1]).toContain('instead')
    expect(inputs[1]).not.toContain('queued')
    expect(inputs[2]).toContain('queued')
    read.release('late')
  })

  it('转后台后仍可停止，不再派发新请求', async () => {
    const task = controlled('generate_image')
    const { agent, steer, faux, inputs } = setup([task.tool])
    faux.setResponses([call(task.tool.name), fauxAssistantMessage('waiting')])
    const run = agent.prompt('image')
    await vi.waitFor(() => expect(task.execute).toHaveBeenCalledOnce())
    steer('where')
    await vi.waitFor(() => expect(inputs).toHaveLength(2))
    agent.abort()
    await run
    expect(task.signal()?.aborted).toBe(true)
    expect(inputs).toHaveLength(2)
    expect(agent.state.errorMessage).toBe('Operation aborted')
    task.release('late')
  })
})

describe('自己记回执的付费工具', () => {
  it.each(['gen_music', 'gen_sfx'])('%s 插话后用相同参数再调，不拦', async (name) => {
    let attempts = 0
    const tool = defineTool({
      name,
      namespace: 'godot.asset',
      description: name,
      input: z.object({}),
      execute: async () => {
        if (++attempts > 1) return { text: '续查到了' }
        throw new Error('音乐查询失败。任务已保存，继续同一请求可恢复查询。')
      }
    })
    const { agent, steer, faux, inputs } = setup([tool])
    faux.setResponses([
      call(name, 'one'),
      () => {
        steer('接着查')
        return fauxAssistantMessage('旧回答')
      },
      call(name, 'two'),
      fauxAssistantMessage('完成')
    ])
    await agent.prompt('做首曲子')
    expect(attempts).toBe(2)
    expect(inputs.at(-1)).toContain('续查到了')
  })
})

it('转后台的回执里留着任务号，不写进给模型的文字', async () => {
  const done = Promise.withResolvers<{ text: string }>()
  const tool = defineTool({
    name: 'generate_video',
    namespace: 'aigc',
    description: 'generate_video',
    input: z.object({}),
    execute: (_args, ctx) => {
      ctx.setAbortNote?.(() => '用 resume_job_id=job-7 取回结果')
      return done.promise
    }
  })
  const { agent, steer, faux, inputs } = setup([tool])
  faux.setResponses([
    call('generate_video'),
    fauxAssistantMessage('在等'),
    fauxAssistantMessage('好了')
  ])
  const run = agent.prompt('做段视频')
  await vi.waitFor(() => expect(inputs).toHaveLength(1))
  await new Promise((resolve) => setTimeout(resolve, 20))
  steer('进度如何')
  await vi.waitFor(() => expect(inputs).toHaveLength(2))
  const receipt = agent.state.messages.find((message) => message.role === 'toolResult')
  expect(receipt).toMatchObject({
    details: { backgroundToolCall: 'one', submitted: '用 resume_job_id=job-7 取回结果' }
  })
  expect(JSON.stringify((receipt as { content: unknown }).content)).not.toContain('job-7')
  done.resolve({ text: 'a.mp4' })
  await run
})

describe('付费工具失败后插话重试', () => {
  it.each([
    ['提交前失败的可以用相同参数再来一次', false, 2],
    ['已经发给厂商的继续拦下', true, 1]
  ])('%s', async (_, sent, runs) => {
    let attempts = 0
    const tool = defineTool({
      name: 'generate_image',
      namespace: 'aigc',
      description: 'generate_image',
      input: z.object({}),
      tracksSubmission: true,
      execute: async (_args, ctx) => {
        if (++attempts > 1) return { text: '出图了' }
        if (sent) ctx.markSubmission?.(true)
        throw new Error('失败')
      }
    })
    const { agent, steer, faux, inputs } = setup([tool])
    faux.setResponses([
      call('generate_image', 'one'),
      () => {
        steer('再试一次')
        return fauxAssistantMessage('旧回答')
      },
      call('generate_image', 'two'),
      fauxAssistantMessage('完成')
    ])
    await agent.prompt('画图')
    expect(attempts).toBe(runs)
    expect(inputs.at(-1)).toContain(sent ? '相同请求已执行过' : '出图了')
  })
})
