import { beforeEach, describe, it, expect, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick, reactive } from 'vue'
import type { WorkspaceRequest, WorkspaceResult } from '@core/shared/referenceBoard'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import { useReferenceGeneration } from './referenceGeneration'
import { useReferenceWorkspace } from './referenceWorkspace'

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
beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  api.onProgress.mockReturnValue(api.off)
  api.run.mockResolvedValue({})
})

describe('board-local generation', () => {
  it('keeps the task on its original board across navigation, preserves annotations and persists results', async () => {
    const desk = useReferenceWorkspace()
    await desk.load()
    const generation = useReferenceGeneration()
    const original = desk.active
    original.items.push({ ...item, id: 'r', source: 'D:/ref.png' })
    desk.edit([{ id: 'r', exclude: false, note: 'light', uses: [] }], 'Dusk')
    let finish!: (value: WorkspaceResult) => void
    api.run.mockImplementation(async (request) =>
      request.action === 'generate'
        ? new Promise<WorkspaceResult>((resolve) => {
            finish = resolve
          })
        : {}
    )
    generation.open('image')
    const pending = generation.start(input)
    await generation.start(input)
    await vi.waitFor(() => expect(api.onProgress).toHaveBeenCalledOnce())
    const id = generation.panel.taskId
    const listener = api.onProgress.mock.calls[0][0]
    listener({ id: 'another', note: 'wrong' })
    expect(generation.panel.progress).toBe('')
    listener({ id, note: 'preview' })
    expect(generation.panel.progress).toBe('preview')
    desk.create()
    expect(generation.panel.running).toBe(false)
    finish({ items: [item] })
    await pending
    expect(desk.view.items).toEqual([])
    expect(original.items[0]).toEqual(item)
    expect(original.retained?.[0].note).toBe('light')
    expect(api.off).toHaveBeenCalledOnce()
    expect(api.run.mock.calls.filter(([req]) => req.action === 'generate')).toEqual([
      [{ action: 'generate', task: { ...input, id, boardId: original.id } }]
    ])
    expect(
      api.run.mock.calls.some(
        ([r]) =>
          r.action === 'save' &&
          r.workspace.boards.find((b) => b.id === original.id)?.items[0]?.id === 'i'
      )
    ).toBe(true)
    desk.select(original.id)
    expect(generation.panel.added).toEqual(['i'])
  })
  it('does not submit on save failure and does not charge again when retrieving', async () => {
    const desk = useReferenceWorkspace()
    await desk.load()
    const generation = useReferenceGeneration()
    api.run.mockRejectedValueOnce(new Error('locked'))
    await generation.start(input)
    expect(generation.panel.issue).toBe('save')
    expect(api.onProgress).not.toHaveBeenCalled()
    api.run.mockImplementation(async (req) =>
      req.action === 'generate'
        ? { issue: 'stopped', resumable: true }
        : req.action === 'resumeGeneration'
          ? { items: [item] }
          : {}
    )
    await generation.start({ ...input, kind: 'video' })
    const id = generation.panel.retryId
    expect(id).toBeTruthy()
    await generation.start()
    expect(api.run).toHaveBeenCalledWith({ action: 'resumeGeneration', id })
    expect(generation.panel.retryId).toBeUndefined()
    expect(desk.view.items[0]).toEqual(item)
  })
  it('returns directly to a pending Agent question without answering or modifying a personal board', async () => {
    const desk = useReferenceWorkspace()
    await desk.load()
    const generation = useReferenceGeneration()
    const q = reactive({
      toolCallId: 'live',
      sessionId: 'session',
      questions: [{ referenceBoard: { title: 'Agent', items: [] } }]
    }) as unknown as AgentQuestionItem
    desk.openQuestion(q)
    desk.edit([], 'stay')
    await nextTick()
    api.run.mockResolvedValueOnce({ items: [item] })
    await generation.start({ ...input, refs: [] })
    expect(api.run).toHaveBeenCalledWith({
      action: 'generate',
      task: expect.objectContaining({ sessionId: 'session', boardId: 'live' })
    })
    expect(desk.view.items[0]).toEqual(item)
    expect(desk.view.note).toBe('stay')
    expect(q.action).toBeUndefined()
    expect(desk.active.items).toEqual([])
  })
})
