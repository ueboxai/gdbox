import { beforeEach, it, expect, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import type {
  WorkspaceRequest,
  WorkspaceResult,
  ReferenceCandidate
} from '@core/shared/referenceBoard'
import { prepareReferenceDraft, takeReferenceDraft } from '@renderer/utils/referenceDraft'
import { useReferenceWorkspace } from './referenceWorkspace'

const run = vi.hoisted(() => vi.fn<(r: WorkspaceRequest) => Promise<WorkspaceResult>>())
vi.mock('@renderer/api/referenceWorkspace', () => ({ referenceWorkspaceAPI: { run } }))
const media: ReferenceCandidate = {
  id: 'I1',
  source: 'C:/photo.jpg',
  title: 'A',
  kind: 'image',
  origin: 'local'
}
beforeEach(() => {
  setActivePinia(createPinia())
  run.mockReset().mockResolvedValue({})
})
it('keeps boards separate, deduplicates files and never submits private selections automatically', async () => {
  const desk = useReferenceWorkspace()
  await desk.load()
  const first = desk.active.id
  run.mockResolvedValueOnce({ items: [media, media] })
  await desk.importFiles([media.source, media.source], { model: 'sample' })
  expect(desk.active.items).toHaveLength(1)
  expect(desk.active.items[0]).toMatchObject({ origin: 'aigc', model: 'sample' })
  const pick = { id: desk.active.items[0].id, note: 'light', exclude: false, uses: [] }
  desk.edit([pick], 'note')
  await nextTick()
  desk.create()
  expect(desk.active.items).toHaveLength(0)
  desk.select(first)
  expect(desk.active.retained).toEqual([pick])
  desk.openQuestion({
    sessionId: 's',
    toolCallId: 'call',
    questions: [
      {
        header: '',
        question: '',
        options: [],
        multiSelect: true,
        referenceBoard: { items: [media], title: 'chat' }
      }
    ]
  })
  desk.edit([], 'draft')
  expect(desk.active.note).toBe('note')
  desk.select(first)
  const sid = prepareReferenceDraft('review', desk.active, {
    action: 'confirm',
    picks: [pick],
    note: 'note'
  })
  expect(takeReferenceDraft('another')).toBeUndefined()
  expect(takeReferenceDraft(sid)).toContain(media.source)
  expect(takeReferenceDraft(sid)).toBeUndefined()
})
it('does not replace unreadable boards with an empty default', async () => {
  run.mockRejectedValueOnce(new Error('corrupt'))
  const desk = useReferenceWorkspace()
  await desk.load()
  expect(desk.loadError).toBe(true)
  await desk.save()
  expect(run).toHaveBeenCalledTimes(1)
  await desk.load()
  expect(desk.loadError).toBe(false)
})
it('存不了的文件不收，mkv 收', async () => {
  const desk = useReferenceWorkspace()
  await desk.load()
  const clip: ReferenceCandidate = { ...media, kind: 'video', source: 'C:/clip.mkv' }
  expect(desk.add([{ ...clip, source: 'C:/clip.flv' }, clip])).toBe(1)
})
it('有几项没存上时提示一次，别的照常存盘', async () => {
  const desk = useReferenceWorkspace()
  await desk.load()
  run.mockResolvedValue({ skipped: 1 })
  await desk.save()
  expect(desk.saveError).toBe(false)
  expect(desk.skipped).toBe(1)
  desk.skipped = 0
  await desk.save()
  expect(desk.skipped).toBe(0)
})
