import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type {
  ReferenceCandidate,
  WorkspaceRequest,
  WorkspaceResult
} from '@core/shared/referenceBoard'
import { GATHER_SHARE, useReferenceGather } from './referenceGather'
import { useReferenceWorkspace } from './referenceWorkspace'

const run = vi.hoisted(() => vi.fn<(r: WorkspaceRequest) => Promise<WorkspaceResult>>())
vi.mock('@renderer/api/referenceWorkspace', () => ({ referenceWorkspaceAPI: { run } }))

let serial = 0
const pictures = (count: number, direction: string): ReferenceCandidate[] =>
  Array.from({ length: count }, () => {
    const n = ++serial
    return {
      id: 'i' + n,
      source: 'https://example.com/' + n,
      title: '' + n,
      kind: 'image',
      origin: 'web',
      direction
    }
  })
const groups = [
  { name: '远景', look: '' },
  { name: '特写', look: '' }
]
const plan = { must: [], groups, queries: [0, 1].map((group) => ({ group, query: 'q' + group })) }
let gathers: (request: Extract<WorkspaceRequest, { action: 'gather' }>) => WorkspaceResult
beforeEach(() => {
  setActivePinia(createPinia())
  gathers = () => ({ items: [], seen: 0 })
  run.mockReset().mockImplementation(async (request) => {
    if (request.action === 'gatherPlan') return { plan, query: request.goal }
    return request.action === 'gather' ? gathers(request) : {}
  })
})
const calls = (action: string): WorkspaceRequest[] =>
  run.mock.calls.map(([request]) => request).filter((request) => request.action === action)

it('一类没收够就换词再来，都收够了就停', async () => {
  const gather = useReferenceGather()
  const desk = useReferenceWorkspace()
  gathers = ({ query }) => ({
    items: pictures(query.group ? GATHER_SHARE / 2 : GATHER_SHARE, groups[query.group].name),
    seen: 30
  })
  await gather.start('雨夜')
  expect(calls('gatherPlan')).toMatchObject([{ need: [] }, { need: [0, GATHER_SHARE / 2] }])
  expect(desk.active.items).toHaveLength(GATHER_SHARE * 2)
  expect(gather.current).toMatchObject({ state: 'done', seen: 90 })
  expect(desk.active.title).toBe('雨夜')
  await gather.more()
  expect(calls('gatherPlan').at(-1)).toMatchObject({ need: [4, 4] })
})
it('归到别的方向的也算数，超出名额的不收', async () => {
  const gather = useReferenceGather()
  gathers = () => ({ items: [...pictures(20, '远景'), ...pictures(20, '特写')], seen: 40 })
  await gather.start('雨夜')
  expect(gather.current?.ids).toHaveLength(GATHER_SHARE * 2)
  expect(calls('gatherPlan')).toHaveLength(1)
})
it('停下后留着已经收到的，迟到的不再加', async () => {
  const gather = useReferenceGather()
  const desk = useReferenceWorkspace()
  gathers = ({ query }) => {
    if (query.group) gather.stop()
    return { items: pictures(3, groups[query.group].name), seen: 3 }
  }
  await gather.start('雨夜')
  await vi.waitFor(() => expect(calls('gatherStop')).toHaveLength(1))
  expect(desk.active.items.every((item) => item.direction === '远景')).toBe(true)
  expect(gather.running).toBe(false)
})
it('停下那一刻已经挑好的图留着，再收集时先用', async () => {
  const gather = useReferenceGather()
  const desk = useReferenceWorkspace()
  const late = pictures(3, '特写')
  run.mockImplementation(async (request) => {
    if (request.action === 'gatherPlan') return { plan, query: request.goal }
    if (request.action !== 'gather') return {}
    if (!request.query.group) return { items: pictures(3, '远景'), seen: 3 }
    await vi.waitFor(() => expect(desk.active.items).toHaveLength(3))
    gather.stop()
    return { items: late, seen: 3 }
  })
  await gather.start('雨夜')
  expect(desk.active.items).toHaveLength(3)
  run.mockResolvedValue({ issue: 'failed' })
  await gather.more()
  expect(desk.active.items.slice(3).map((item) => item.source)).toEqual(
    late.map((item) => item.source)
  )
})
it('换到另一块参考板，收来的图还是进原来那块', async () => {
  const gather = useReferenceGather()
  const desk = useReferenceWorkspace()
  const board = desk.active
  gathers = ({ query }) => ({ items: pictures(8, groups[query.group].name), seen: 8 })
  const done = gather.start('雨夜')
  desk.create()
  await done
  expect(desk.active.items).toHaveLength(0)
  expect(desk.workspace.boards.find((b) => b.id === board.id)?.items).toHaveLength(16)
})
it('一张都没收到、没配模型时说明原因，不留空架子', async () => {
  const gather = useReferenceGather()
  await gather.start('雨夜')
  expect(gather.trouble?.issue).toBe('nothing')
  expect(gather.current).toBeUndefined()
  run.mockResolvedValue({ issue: 'noModel' })
  await gather.start('雨夜')
  expect(gather.trouble?.issue).toBe('noModel')
})
it('当时多出来的留着，继续收集时先用上，不用再搜', async () => {
  const gather = useReferenceGather()
  const desk = useReferenceWorkspace()
  gathers = () => ({ items: [...pictures(12, '远景'), ...pictures(12, '特写')], seen: 24 })
  await gather.start('雨夜')
  expect(desk.active.items).toHaveLength(GATHER_SHARE * 2)
  const before = calls('gather').length
  await gather.more()
  expect(desk.active.items).toHaveLength(GATHER_SHARE * 3)
  expect(calls('gather')).toHaveLength(before)
})
