import { beforeEach, it, expect, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import type {
  WorkspaceRequest,
  WorkspaceResult,
  ReferenceCandidate
} from '@core/shared/referenceBoard'
import { REFERENCE_BOARDS_MAX } from '@core/shared/referenceBoard'
import { BOARD_LIMIT, useReferenceWorkspace } from './referenceWorkspace'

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
  desk.edit({ retained: [pick], note: 'note' })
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
  desk.edit({ retained: [], note: 'draft' })
  expect(desk.active.note).toBe('note')
  desk.select(first)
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
it('把连续改动攒成一次存盘，改到一半又变了会再存一次', async () => {
  vi.useFakeTimers()
  try {
    const desk = useReferenceWorkspace()
    await desk.load()
    run.mockClear()
    desk.add([media])
    await nextTick()
    for (let n = 0; n < 5; n++) {
      desk.place({ I1: { x: n, y: 0, w: 100, ratio: 1 } })
      await nextTick()
    }
    await vi.advanceTimersByTimeAsync(400)
    expect(run).toHaveBeenCalledTimes(1)
    const [request] = run.mock.calls[0]
    expect(request.action === 'save' && request.workspace.boards[0].layout?.I1.x).toBe(4)
  } finally {
    vi.useRealTimers()
  }
})
it('上一次还没存完就关页面，最后的改动照样发出去', async () => {
  const desk = useReferenceWorkspace()
  await desk.load()
  run.mockImplementation(() => new Promise(() => undefined))
  void desk.save()
  desk.edit({ note: '最后一句' })
  await nextTick()
  run.mockClear()
  window.dispatchEvent(new Event('beforeunload'))
  const notes = run.mock.calls.map(([r]) => r.action === 'save' && r.workspace.boards[0].note)
  expect(notes).toContain('最后一句')
})
it('搜到的图留下来沿用原编号，超过上限的不收', async () => {
  const desk = useReferenceWorkspace()
  await desk.load()
  const id = crypto.randomUUID()
  expect(desk.addItems([{ ...media, id }])[0].id).toBe(id)
  // 对话里的短编号在个人参考板里会撞，换掉
  expect(desk.addItems([{ ...media, source: 'C:/b.jpg' }])[0].id).not.toBe('I1')
  const many = Array.from({ length: BOARD_LIMIT }, (_, n) => ({ ...media, source: `C:/${n}.jpg` }))
  expect(desk.add(many)).toBe(BOARD_LIMIT - 2)
})
it('删掉的参考板可以撤销，删光会补一块空的', async () => {
  const desk = useReferenceWorkspace()
  await desk.load()
  desk.active.title = '机库'
  const id = desk.active.id
  const undo = desk.drop(id)
  expect(desk.workspace.boards).toHaveLength(1)
  expect(desk.active.id).not.toBe(id)
  undo?.()
  expect(desk.workspace.boards).toHaveLength(1)
  expect(desk.active.title).toBe('机库')
})
it('撤销删除不会超过上限：新建的空板让位，都有内容就不放回', async () => {
  const desk = useReferenceWorkspace()
  await desk.load()
  const fill = (): void => {
    while (desk.workspace.boards.length < REFERENCE_BOARDS_MAX) {
      desk.create()
      desk.active.title = '有内容'
    }
  }
  desk.active.title = '机库'
  const { id } = desk.active
  fill()
  const undo = desk.drop(id)!
  desk.create()
  expect(undo()).toBe(true)
  expect(desk.workspace.boards).toHaveLength(REFERENCE_BOARDS_MAX)
  expect(desk.active.title).toBe('机库')
  const again = desk.drop(id)!
  fill()
  expect(again()).toBe(false)
  expect(desk.workspace.boards).toHaveLength(REFERENCE_BOARDS_MAX)
  desk.drop(desk.active.id)
  expect(again()).toBe(true)
})
