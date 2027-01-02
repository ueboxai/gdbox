import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type {
  ReferenceCandidate,
  WorkspaceRequest,
  WorkspaceResult
} from '@core/shared/referenceBoard'
import { useReferenceFind } from './referenceFind'
import { useReferenceWorkspace } from './referenceWorkspace'

const run = vi.hoisted(() => vi.fn<(r: WorkspaceRequest) => Promise<WorkspaceResult>>())
vi.mock('@renderer/api/referenceWorkspace', () => ({ referenceWorkspaceAPI: { run } }))
const picture: ReferenceCandidate = {
  id: 'a',
  source: 'https://example.com/a',
  title: 'A',
  kind: 'image',
  origin: 'web'
}
const origin = { x: 0, y: 300 }
beforeEach(() => {
  setActivePinia(createPinia())
  run.mockReset().mockResolvedValue({})
})

it('后一次搜索盖掉前一次，迟到的旧结果不算', async () => {
  const find = useReferenceFind()
  let late!: (value: WorkspaceResult) => void
  run.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)))
  const first = find.find({ query: '机甲', kind: 'image' }, origin)
  run.mockResolvedValueOnce({ items: [{ ...picture, id: 'b' }] })
  await find.find({ query: '飞船', kind: 'image' }, origin)
  late({ items: [picture] })
  await first
  expect(find.current).toMatchObject({ query: '飞船', state: 'ready', items: [{ id: 'b' }] })
})

it('找相似先看图得到搜索词，再用它搜', async () => {
  const find = useReferenceFind()
  run.mockResolvedValueOnce({ query: '科幻 机库' }).mockResolvedValueOnce({ items: [picture] })
  await find.find({ similar: [{ ...picture, uses: ['light'] }] }, origin)
  expect(run.mock.calls[1][0]).toEqual({ action: 'search', query: '科幻 机库', kind: 'image' })
  expect(find.current).toMatchObject({ query: '科幻 机库', state: 'ready' })
})

it('看不了图时说明原因，不拿空词去搜', async () => {
  const find = useReferenceFind()
  run.mockResolvedValueOnce({ issue: 'noVision' })
  await find.find({ similar: [{ ...picture, uses: [] }] }, origin)
  expect(run).toHaveBeenCalledTimes(1)
  expect(find.current).toMatchObject({ state: 'failed', issue: 'noVision' })
})

it('每块参考板各有各的结果', async () => {
  const desk = useReferenceWorkspace()
  const find = useReferenceFind()
  run.mockResolvedValue({ items: [picture] })
  await find.find({ query: '机甲', kind: 'image' }, origin)
  const board = desk.key
  desk.create()
  expect(find.current).toBeUndefined()
  desk.select(board)
  expect(find.current?.items).toHaveLength(1)
  find.clear()
  expect(find.current).toBeUndefined()
})
