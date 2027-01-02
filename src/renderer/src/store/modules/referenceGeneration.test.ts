import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'
import type { WorkspaceRequest, WorkspaceResult } from '@core/shared/referenceBoard'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import { useReferenceGeneration, type GenerationJob } from './referenceGeneration'
import { BOARD_LIMIT, useReferenceWorkspace } from './referenceWorkspace'

const api = vi.hoisted(() => ({
  run: vi.fn<(req: WorkspaceRequest) => Promise<WorkspaceResult>>(),
  onProgress: vi.fn(),
  off: vi.fn()
}))
vi.mock('@renderer/api/referenceWorkspace', () => ({ referenceWorkspaceAPI: api }))

const input = {
  providerId: 'b',
  modelId: 'm',
  kind: 'image' as const,
  prompt: 'Dusk',
  mode: 'reference' as const,
  refs: [{ id: 'r' }]
}
const item = {
  id: 'i',
  source: 'D:/generated.png',
  title: 'Generated',
  origin: 'aigc' as const,
  kind: 'image' as const
}
const where = { place: { x: 10, y: 20, w: 200, ratio: 2 }, ask: '傍晚', from: ['r'] }
type Store = ReturnType<typeof useReferenceGeneration>
type Desk = ReturnType<typeof useReferenceWorkspace>

async function setup(): Promise<{ desk: Desk; generation: Store }> {
  const desk = useReferenceWorkspace()
  await desk.load()
  return { desk, generation: useReferenceGeneration() }
}
const generated = (): WorkspaceRequest[] =>
  api.run.mock.calls.map(([req]) => req).filter((req) => req.action === 'generate')
const only = (generation: Store): GenerationJob => generation.jobs[0]

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  api.onProgress.mockReturnValue(api.off)
  api.run.mockResolvedValue({})
})

describe('画布上的生成任务', () => {
  it('切到别的参考板，结果仍回到原来那块，落在占位的地方', async () => {
    const { desk, generation } = await setup()
    const original = desk.active
    let finish!: (value: WorkspaceResult) => void
    api.run.mockImplementation(async (request) =>
      request.action === 'generate'
        ? new Promise<WorkspaceResult>((resolve) => (finish = resolve))
        : {}
    )
    const id = generation.start(input, where)
    await vi.waitFor(() => expect(generated()).toHaveLength(1))
    const listener = api.onProgress.mock.calls[0][0]
    listener({ id: 'another', note: 'wrong' })
    expect(only(generation).progress).toBe('')
    listener({ id, note: '50%' })
    expect(only(generation).progress).toBe('50%')
    desk.create()
    expect(generation.current).toEqual([])
    finish({ items: [item] })
    await vi.waitFor(() => expect(generation.jobs).toEqual([]))
    expect(desk.view.items).toEqual([])
    expect(original.items).toEqual([{ ...item, from: ['r'], ask: '傍晚' }])
    expect(original.layout?.i).toEqual(where.place)
    expect(generation.finished).toMatchObject({ board: original.id, items: [{ id: 'i' }] })
    expect(generated()).toEqual([
      { action: 'generate', task: { ...input, id, boardId: original.id } }
    ])
    expect(api.off).toHaveBeenCalledOnce()
  })

  it('等结果时拖动、删除、撤销过别的图，结果照样进参考板', async () => {
    const { desk, generation } = await setup()
    desk.active.items = [{ ...item, id: 'old', source: 'D:/old.png' }]
    let finish!: (value: WorkspaceResult) => void
    api.run.mockImplementation(async (request) =>
      request.action === 'generate'
        ? new Promise<WorkspaceResult>((resolve) => (finish = resolve))
        : {}
    )
    generation.start(input, where)
    await vi.waitFor(() => expect(generated()).toHaveLength(1))
    desk.active.items = desk.active.items.map((entry) => ({ ...entry }))
    finish({ items: [item] })
    await vi.waitFor(() => expect(generation.jobs).toEqual([]))
    expect(desk.active.items.map((entry) => entry.id)).toEqual(['old', 'i'])
  })

  it('等结果时删掉参考板又撤销，结果还在上面', async () => {
    const { desk, generation } = await setup()
    const { id } = desk.active
    let finish!: (value: WorkspaceResult) => void
    api.run.mockImplementation(async (request) =>
      request.action === 'generate'
        ? new Promise<WorkspaceResult>((resolve) => (finish = resolve))
        : {}
    )
    generation.start(input, where)
    await vi.waitFor(() => expect(generated()).toHaveLength(1))
    const restore = desk.drop(id)!
    finish({ items: [item] })
    await vi.waitFor(() => expect(generation.jobs).toEqual([]))
    restore()
    expect(desk.active.id).toBe(id)
    expect(desk.active.items.map((entry) => entry.id)).toEqual(['i'])
  })

  it('同一块参考板一个一个跑，排队的可以取消', async () => {
    const { generation } = await setup()
    const finish: ((value: WorkspaceResult) => void)[] = []
    api.run.mockImplementation(async (request) =>
      request.action === 'generate'
        ? new Promise<WorkspaceResult>((resolve) => finish.push(resolve))
        : {}
    )
    generation.start(input, where)
    generation.start({ ...input, prompt: '第二张' }, where)
    generation.start({ ...input, prompt: '第三张' }, where)
    await vi.waitFor(() => expect(finish).toHaveLength(1))
    expect(generation.jobs.map((job) => job.state)).toEqual(['running', 'queued', 'queued'])
    await generation.stop(generation.jobs[1])
    finish[0]({ items: [item] })
    await vi.waitFor(() => expect(finish).toHaveLength(2))
    expect(generated()).toHaveLength(2)
    expect(generated()[1]).toMatchObject({ task: { prompt: '第三张' } })
  })

  it('没存上盘就不提交；已提交的视频重新取，不再花一次钱', async () => {
    const { desk, generation } = await setup()
    api.run.mockRejectedValueOnce(new Error('locked'))
    generation.start(input, where)
    await vi.waitFor(() => expect(only(generation).state).toBe('failed'))
    expect(only(generation).issue).toBe('save')
    expect(generated()).toEqual([])
    generation.remove(only(generation).id)

    api.run.mockImplementation(async (req) =>
      req.action === 'generate'
        ? { issue: 'stopped', resumable: true }
        : req.action === 'resumeGeneration'
          ? { items: [item] }
          : {}
    )
    const id = generation.start({ ...input, kind: 'video' }, where)
    await vi.waitFor(() => expect(only(generation).resumable).toBe(true))
    generation.retry(only(generation))
    await vi.waitFor(() => expect(generation.jobs).toEqual([]))
    expect(api.run).toHaveBeenCalledWith({ action: 'resumeGeneration', id })
    expect(generated()).toHaveLength(1)
    expect(desk.view.items[0].id).toBe('i')
  })

  it('结果出来时板满了，腾出位置再放，不重新提交', async () => {
    const { desk, generation } = await setup()
    api.run.mockImplementation(async (req) => {
      if (req.action !== 'generate') return {}
      desk.active.items = Array.from({ length: BOARD_LIMIT }, (_, n) => ({ ...item, id: 'f' + n }))
      return { items: [item] }
    })
    generation.start(input, where)
    await vi.waitFor(() => expect(only(generation).issue).toBe('full'))
    generation.retry(only(generation))
    await vi.waitFor(() => expect(only(generation).issue).toBe('full'))
    desk.active.items = desk.active.items.slice(1)
    generation.retry(only(generation))
    await vi.waitFor(() => expect(generation.jobs).toEqual([]))
    expect(generated()).toHaveLength(1)
    expect(desk.active.items.at(-1)?.id).toBe('i')
  })

  it('只放下一部分时留着占位：没存下的提醒，放不下的腾出位置再放', async () => {
    const { desk, generation } = await setup()
    api.run.mockImplementation(async (req) =>
      req.action === 'generate' ? { items: [item], issue: 'partial' } : {}
    )
    generation.start(input, where)
    await vi.waitFor(() => expect(only(generation).issue).toBe('partial'))
    expect(desk.active.items).toHaveLength(1)
    expect(only(generation).place.y).toBeGreaterThan(where.place.y + 100)
    generation.remove(only(generation).id)

    const second = { ...item, id: 'j', source: 'D:/second.png' }
    desk.active.items = Array.from({ length: BOARD_LIMIT - 1 }, (_, n) => ({
      ...item,
      id: 'f' + n
    }))
    api.run.mockImplementation(async (req) =>
      req.action === 'generate' ? { items: [item, second] } : {}
    )
    generation.start(input, where)
    await vi.waitFor(() => expect(only(generation).issue).toBe('full'))
    desk.active.items = desk.active.items.slice(1)
    generation.retry(only(generation))
    await vi.waitFor(() => expect(generation.jobs).toEqual([]))
    expect(desk.active.items.slice(-2).map((entry) => entry.id)).toEqual(['i', 'j'])
    expect(generated()).toHaveLength(2)
  })

  it('对话里的参考：结果进这次提问，不碰自己的参考板，也不替用户回答', async () => {
    const { desk, generation } = await setup()
    const question = reactive({
      toolCallId: 'live',
      sessionId: 'session',
      questions: [{ referenceBoard: { title: 'Agent', items: [] } }]
    }) as unknown as AgentQuestionItem
    desk.openQuestion(question)
    desk.edit({ note: 'stay' })
    api.run.mockResolvedValueOnce({ items: [item] })
    generation.start({ ...input, refs: [] }, where)
    await vi.waitFor(() => expect(generation.jobs).toEqual([]))
    expect(generated()[0]).toMatchObject({ task: { sessionId: 'session', boardId: 'live' } })
    expect(desk.view.items[0].id).toBe('i')
    expect(desk.view.layout?.i).toEqual(where.place)
    expect(desk.view.note).toBe('stay')
    expect(question.action).toBeUndefined()
    expect(desk.active.items).toEqual([])
  })
})
