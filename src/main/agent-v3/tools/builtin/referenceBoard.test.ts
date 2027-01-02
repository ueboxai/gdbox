import {
  mkdir,
  mkdtemp,
  rm,
  writeFile,
  readdir,
  readFile,
  realpath,
  symlink
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getSharp } from '../../../utils/sharpLoader'
import { pageMetadata, searchReferences } from '../../../services/referenceSearch'
import { repairPendingQuestions } from '../../core/resume'
import type { ReferenceBoard, ReferenceDecision } from '../../../../shared/referenceBoard'
import { parseDecision, ReferenceRun } from './referenceBoard'
import { pendingReferenceBoard } from '../../../services/referenceSession'
import type { AskUserToolDeps } from './askUser'
import type { UnrealAgentTool } from '../defineTool'

vi.mock('../../host/questionChannel', () => ({ hasPendingQuestion: () => false }))
vi.mock('../../../services/webSearch', () => ({ searchWeb: vi.fn() }))
vi.mock('./accessScope', () => ({ assertInAccessScope: async () => undefined }))

let root: string
beforeEach(async () => {
  // CI 的临时目录是 8.3 短路径（RUNNER~1），产品代码给的是真实路径
  root = await realpath(await mkdtemp(join(tmpdir(), 'gdbox-board-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const pick = { id: 'I1', exclude: false, uses: ['light' as const], note: '仅窗边' }
const decision: ReferenceDecision = { action: 'confirm', note: '保留原有操作', picks: [pick] }
const answer = (value: ReferenceDecision): { action: 'accept'; answers: string[] } => ({
  action: 'accept' as const,
  answers: [JSON.stringify(value)]
})
const media = async (): Promise<Buffer> =>
  (await getSharp())({
    create: { width: 320, height: 180, channels: 3, background: 'navy' }
  })
    .png()
    .toBuffer()
const search = vi.fn(async () => ({
  success: true,
  provider: 'browser' as const,
  items: ['one', 'duplicate', 'broken'].map((name) => ({
    title: name,
    url: 'https://example.org/' + name,
    snippet: ''
  }))
}))
async function read(url: string): Promise<{ url: string; type: string; bytes: Buffer }> {
  if (url.endsWith('broken')) throw new Error('HTTP 403')
  if (url.endsWith('jpg')) return { url, type: 'image/png', bytes: await media() }
  return {
    url,
    type: 'text/html',
    bytes: Buffer.from(
      '<meta property="og:image" content="/hero.jpg"><meta name="author" content="Artist">'
    )
  }
}
function setup(
  request: AskUserToolDeps['request'],
  sessionId = 'chat',
  project?: string
): {
  run: ReferenceRun
  find: UnrealAgentTool<never>
  board: UnrealAgentTool<never>
} {
  const run = new ReferenceRun()
  const [find, board] = run.tools({
    root,
    sessionId,
    request,
    project: () => project,
    search: (args, dir, signal) => searchReferences(args, dir, signal, { search, read })
  })
  return { run, find, board }
}

describe('visual reference workflow', () => {
  it('accepts a generated item only on the live question and releases it after confirmation', async () => {
    const file = join(root, 'starter.png')
    const output = join(root, 'variant.png')
    await writeFile(file, await media())
    await writeFile(output, await media())
    const { board } = setup(async (req) => {
      const active = pendingReferenceBoard('chat', req.toolCallId)!
      expect(pendingReferenceBoard('other', req.toolCallId)).toBeUndefined()
      const added = active.register({
        title: 'Variant',
        source: output,
        origin: 'aigc',
        kind: 'image'
      })
      active.board.items.push(added)
      return answer({ ...decision, picks: [{ ...pick, id: added.id }] })
    })
    const result = await board.execute('live', {
      title: 'Test',
      items: [{ file, reason: 'starter' }]
    })
    expect(JSON.stringify(result.content)).toContain('variant.png')
    expect(pendingReferenceBoard('chat', 'live')).toBeUndefined()
  })

  it('offers public HTML video files and verified media responses, filtering poster-only search hits', async () => {
    const readVideo = vi.fn(async (url: string) => {
      if (url.endsWith('duplicate') || url.endsWith('movie.mp4'))
        return { url, type: 'video/mp4', bytes: Buffer.alloc(0) }
      return {
        url,
        type: 'text/html',
        bytes: Buffer.from(
          url.endsWith('one')
            ? '<video><source src="http://127.0.0.1/a.mp4"><source src="/movie.mp4"></video>'
            : '<meta property="og:type" content="video.other">'
        )
      }
    })
    const found = await searchReferences(
      { kind: 'video', query: 'mountain', limit: 5 },
      root,
      undefined,
      { search, read: readVideo }
    )
    expect(found.candidates).toMatchObject([
      { source: 'https://example.org/one', videoUrl: 'https://example.org/movie.mp4' },
      { source: 'https://example.org/duplicate', videoUrl: 'https://example.org/duplicate' }
    ])
    expect(found.failures).toHaveLength(1)
    expect(readVideo.mock.calls.some(([url]) => url.includes('127.0.0.1'))).toBe(false)
    const manual = await searchReferences(
      { kind: 'video', urls: ['https://example.org/broken'], limit: 1 },
      root,
      undefined,
      { search, read: readVideo }
    )
    expect(manual.candidates[0].videoUrl).toBeUndefined()
  })

  it('checks a wider pool against the request before downloading originals', async () => {
    const wide = vi.fn(async () => ({
      success: true,
      provider: 'browser' as const,
      items: ['wrong', 'right'].map((name) => ({
        title: name,
        url: 'https://example.org/' + name,
        snippet: '',
        previews: [`https://example.org/${name}.jpg`, 'http://127.0.0.1/thumb.jpg']
      }))
    }))
    const matcher = {
      ready: vi.fn(async () => true),
      sort: vi.fn(async (_query, items, load) => {
        await expect(load(items[0].previews[1], AbortSignal.timeout(1000))).rejects.toThrow()
        return [...items].reverse()
      })
    }
    const ask = (kind: 'image' | 'video', limit: number): ReturnType<typeof searchReferences> =>
      searchReferences({ kind, query: '庭院 雪景', limit }, root, undefined, {
        search: wide,
        read,
        matcher
      })
    const found = await ask('image', 1)
    expect(wide).toHaveBeenLastCalledWith('庭院 雪景', { limit: 40, media: 'image' })
    expect(found.candidates.map((c) => c.title)).toEqual(['right'])
    // 没配判定模型、找视频：和原来一样
    matcher.ready.mockResolvedValue(false)
    expect((await ask('image', 1)).candidates[0].title).toBe('wrong')
    expect(wide).toHaveBeenLastCalledWith('庭院 雪景', { limit: 2, media: 'image' })
    await ask('video', 1).catch(() => undefined)
    expect(matcher.sort).toHaveBeenCalledOnce()
  })

  it('uses the search binding, ignores private metadata, deduplicates actual previews and labels video pages', async () => {
    const { find, run } = setup(vi.fn())
    const result = await find.execute('search', { kind: 'image', query: 'mountain' })
    expect(search).toHaveBeenCalledWith('mountain', { limit: 10, media: 'image' })
    expect(result.content.filter((c) => c.type === 'image')).toHaveLength(1)
    expect(result.content[0]).toMatchObject({
      text: expect.stringContaining('1 条候选，1 条不可用')
    })
    expect(run.blocks('editor_save_all', true)).toBe(true)
    const video = await find.execute('v', {
      kind: 'video',
      urls: ['https://www.bilibili.com/video/BV123456']
    })
    expect(video.content[0]).toMatchObject({ text: expect.stringContaining('V2') })
    expect(
      pageMetadata(
        '<meta property="og:image" content="http://127.0.0.1/x"><main><img src="/a.png"></main>',
        'https://example.org'
      ).previews
    ).toEqual(['https://example.org/a.png'])
    const noRead = vi.fn(read)
    await expect(
      searchReferences(
        { kind: 'image', urls: ['file:///bad', 'http://localhost/'], limit: 1 },
        root,
        undefined,
        { search, read: noRead }
      )
    ).rejects.toThrow()
    expect(noRead).not.toHaveBeenCalled()
  })

  it('matches receipts to files reached through a linked folder', async () => {
    await mkdir(join(root, 'real'))
    await symlink(join(root, 'real'), join(root, 'link'), 'junction')
    await writeFile(join(root, 'real', 'draft.mp4'), 'video fixture')
    const video = join(root, 'link', 'draft.mp4')
    let shown: ReferenceBoard | undefined
    const { run, board } = setup(
      async (req) => {
        shown = req.questions[0].referenceBoard!
        return answer({ ...decision, picks: [{ ...pick, id: shown.items[0].id }] })
      },
      'chat',
      root
    )
    run.observe('generate_video', {
      success: true,
      model: 'video-model',
      prompt: '白天',
      video_path: video
    })
    run.observe('analyze_video', { success: true, video_path: video, frames: true })
    await board.execute('board', {
      title: 'Linked',
      items: [{ file: join(root, 'real', 'draft.mp4'), reason: 'camera' }]
    })
    expect(shown?.items[0]).toMatchObject({
      origin: 'aigc',
      model: 'video-model',
      analysis: 'frames'
    })
  })

  it('holds production, carries a marked selection into the next board and uses both generation receipts', async () => {
    const image = join(root, 'draft.png')
    const video = join(root, 'draft.mp4')
    await writeFile(image, await media())
    await writeFile(video, 'video fixture')
    const boards: ReferenceBoard[] = []
    const region = { x: 20, y: 0, width: 65, height: 35 }
    const { run, find, board } = setup(
      async (req) => {
        expect(req.autoAnswerAfterMs).toBeUndefined()
        expect(run.blocks('editor_save_all', true)).toBe(true)
        expect(run.blocks('generate_video', true)).toBe(true)
        expect(run.blocks('task', false)).toBe(true)
        const current = req.questions[0].referenceBoard!
        boards.push(current)
        if (boards.length === 1)
          return answer({ ...decision, action: 'generate_video', picks: [{ ...pick, region }] })
        return answer({
          ...decision,
          picks: [
            ...current.retained!,
            { ...pick, id: current.items[0].id, exclude: true },
            { ...pick, id: current.items[1].id, uses: ['timing'], start: 2, end: 4 }
          ]
        })
      },
      'chat',
      root
    )
    run.observe('load_skill', { skillName: 'visual-references' })
    expect(run.blocks('editor_save_all', true)).toBe(true)
    await find.execute('find', { kind: 'image', query: 'mountain' })
    await board.execute('board', { title: 'One', items: [{ id: 'I1', reason: '窗边' }] })
    expect(run.blocks('generate_video', true)).toBe(false)
    expect(run.blocks('write', true)).toBe(true)
    run.observe('generate_image', {
      success: true,
      model: 'image-model',
      prompt: '夜',
      image_paths: [image]
    })
    run.observe('generate_video', {
      success: true,
      model: 'video-model',
      prompt: '白天',
      video_path: video
    })
    run.observe('analyze_video', { success: true, video_path: video, frames: true })
    const result = await board.execute('second', {
      title: 'Two',
      items: [
        { file: image, reason: 'lighting' },
        { file: video, reason: 'camera' }
      ]
    })
    expect(boards[1].items.map((i) => i.origin)).toEqual(['aigc', 'aigc', 'web'])
    expect(boards[1].items[1].analysis).toBe('frames')
    expect(boards[1].retained?.[0].region).toEqual(region)
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('用户已确认') })
    expect(run.blocks('editor_save_all', true)).toBe(false)
    run.observe('load_skill', { skillName: 'visual-references', alreadyLoaded: true })
    expect(run.blocks('editor_save_all', true)).toBe(false)
    const recall = await setup(vi.fn(), 'next', join(root, 'Test.uproject')).board.execute('read', {
      action: 'recall'
    })
    expect(recall.content[0]).toMatchObject({
      text: expect.stringContaining('"model":"video-model"')
    })
    expect(recall.content[0]).toMatchObject({ text: expect.stringContaining('"exclude":true') })
    const other = await setup(vi.fn(), 'different').board.execute('read', { action: 'recall' })
    expect(other.content[0]).toMatchObject({ text: expect.stringContaining('未找到') })
  })

  it('排除过的不再带回来，换几批都有位置；选满了也能重新展示', async () => {
    const files = await Promise.all(
      Array.from({ length: 40 }, async (_, n) => {
        const file = join(root, `${n}.png`)
        await writeFile(file, await media())
        return { file, reason: 'x' }
      })
    )
    const boards: ReferenceBoard[] = []
    let keep = 0
    const { board } = setup(async (req) => {
      const current = req.questions[0].referenceBoard!
      boards.push(current)
      return answer({
        action: 'replace',
        note: '',
        picks: current.items.map(({ id }, n) => ({ ...pick, id, exclude: n >= keep }))
      })
    })
    await board.execute('a', { title: '一', items: files.slice(0, 16) })
    await board.execute('b', { title: '二', items: files.slice(16, 32) })
    expect(boards[1].items).toHaveLength(16)
    expect(boards[1].retained).toEqual([])
    // 换个编号再拿出来也不行
    await expect(
      board.execute('c', { title: '三', items: [{ id: boards[0].items[0].id, reason: 'x' }] })
    ).rejects.toThrow('排除')
    keep = 16
    await board.execute('d', { title: '四', items: files.slice(24, 40) })
    await expect(board.execute('e', { title: '五', items: files.slice(0, 1) })).rejects.toThrow(
      '不带 items'
    )
    await board.execute('f', { title: '五' })
    expect(boards.at(-1)!.retained).toHaveLength(16)
  })

  it('reopens a scoped version with remapped IDs, selections, notes and a new local option', async () => {
    const region = { x: 1, y: 2, width: 30, height: 45 }
    const oldImage = join(root, 'original.png')
    const currentImage = join(root, 'new.png')
    const oldVideo = join(root, 'original.mp4')
    await writeFile(oldImage, await media())
    await writeFile(currentImage, await media())
    await writeFile(oldVideo, 'local fixture')
    const old = setup(
      async (req) => {
        const items = req.questions[0].referenceBoard!.items
        return answer({
          ...decision,
          picks: [
            { ...pick, region },
            { ...pick, id: items[1].id, exclude: true, start: 1, end: 4 },
            { ...pick, id: items[2].id }
          ]
        })
      },
      'old',
      root
    )
    await old.find.execute('source', { kind: 'image', query: 'light' })
    await old.board.execute('save', {
      title: '侧光',
      items: [
        { id: 'I1', reason: 'light' },
        { file: oldVideo, reason: 'timing' },
        { file: oldImage, reason: 'shape' }
      ]
    })
    const ask = vi.fn<AskUserToolDeps['request']>(async (req) => {
      const data = req.questions[0].referenceBoard!
      expect(data.note).toBe(decision.note)
      expect(data.items[0].source).toBe(currentImage)
      expect(data.items[1].preview).toBeTruthy()
      expect(data.retained).toMatchObject([
        { id: 'I2', region },
        { id: 'V3', start: 1, end: 4, exclude: true },
        { id: 'I4' }
      ])
      expect(current.run.blocks('editor_save_all', true)).toBe(true)
      return answer({ ...decision, picks: [...data.retained!, { ...pick, id: data.items[0].id }] })
    })
    const current = setup(ask, 'new', root)
    const history = async (): Promise<{ version: string }[]> => {
      const r = await current.board.execute('list', { action: 'history' })
      return JSON.parse((r.content[0] as { text: string }).text.split('\n')[1])
    }
    const [{ version }] = await history()
    expect(ask).not.toHaveBeenCalled()
    const dir = join(root, (await readdir(root)).find((name) => /^[a-f0-9]{64}$/.test(name))!)
    const savedFile = join(dir, version + '.json')
    const before = await readFile(savedFile, 'utf8')
    await current.find.execute('preloaded', {
      kind: 'video',
      urls: ['https://www.bilibili.com/video/BV123456']
    })
    await current.board.execute('open', {
      action: 'reopen',
      version,
      items: [{ file: currentImage, reason: 'new' }]
    })
    expect(ask).toHaveBeenCalledOnce()
    expect(current.run.blocks('editor_save_all', true)).toBe(false)
    expect(await history()).toHaveLength(2)
    expect(await readFile(savedFile, 'utf8')).toBe(before)
    await expect(
      current.board.execute('bad', { action: 'reopen', version: '../bad' })
    ).rejects.toThrow()
    const other = setup(ask, 'other', join(root, 'other'))
    const empty = await other.board.execute('empty', { action: 'reopen' })
    expect(empty.content[0]).toMatchObject({ text: expect.stringContaining('未找到') })
    await rm(oldVideo)
    const partial = setup(
      async (req) => {
        expect(req.questions[0].referenceBoard).toMatchObject({ unavailable: 1 })
        return { action: 'cancel' }
      },
      'third',
      root
    )
    const stopped = await partial.board.execute('open', { action: 'reopen', version })
    expect(stopped.terminate).toBe(true)
    expect(partial.run.blocks('editor_save_all', true)).toBe(true)
  })

  it('binds a user-chosen first frame to its exact file and blocks a silent paid fallback', async () => {
    const file = join(root, 'first.png')
    await writeFile(file, await media())
    const requested: ReferenceDecision = {
      ...decision,
      action: 'generate_video',
      firstFrameId: 'I1'
    }
    const { run, board } = setup(async () => answer(requested))
    const result = await board.execute('a', {
      title: '概念图',
      items: [{ file, reason: '初始画面' }]
    })
    const images = [{ role: 'first_frame', path: file }]
    expect(
      JSON.parse((result.content[0] as { text: string }).text.split('\n').at(-1)!)
    ).toMatchObject({ reference_images: images })
    expect(run.videoInputIssue('generate_video', { reference_images: images })).toBeUndefined()
    expect(run.videoInputIssue('generate_video', { resume_job_id: 'old' })).toBeUndefined()
    for (const args of [
      {},
      { reference_images: ['other.png'] },
      { reference_images: [{ role: 'reference', path: file }] }
    ])
      expect(run.videoInputIssue('generate_video', args)).toContain('首帧')
    const local = {
      id: 'I1',
      source: file,
      kind: 'image' as const,
      origin: 'local' as const,
      title: '概念图'
    }
    expect(() =>
      parseDecision({ title: 'x', items: [{ ...local, origin: 'web' }] }, JSON.stringify(requested))
    ).toThrow()
    for (const change of [
      { firstFrameId: 'I2' },
      { action: 'confirm' },
      { picks: [{ ...pick, region: { x: 1, y: 1, width: 20, height: 20 } }] }
    ])
      expect(() =>
        parseDecision({ title: 'x', items: [local] }, JSON.stringify({ ...requested, ...change }))
      ).toThrow()
  })

  it.each([
    { action: 'cancel' as const },
    { ...answer(decision), auto: true },
    answer({ ...decision, action: 'stop' }),
    answer({ ...decision, picks: [] })
  ])('does not approve $action automatically', async (outcome) => {
    const { run, board, find } = setup(async () => outcome)
    await find.execute('find', { query: 'fog', kind: 'image' })
    const result = await board.execute('ask', {
      title: 'One',
      items: [{ id: 'I1', reason: 'fog' }]
    })
    expect(result.terminate).toBe(true)
    expect(run.blocks('generate_image', true)).toBe(true)
    expect(run.blocks('write', true)).toBe(true)
  })

  it('rejects missing paths, stale IDs, invalid times and forged choices before proceeding', async () => {
    const ask = vi.fn()
    const { board } = setup(ask)
    for (const item of [
      { file: join(root, 'gone.mp4') },
      { id: 'I1' },
      { file: 'https://invalid/' }
    ]) {
      await expect(
        board.execute('a', { title: 'One', items: [{ ...item, reason: 'test' }] })
      ).rejects.toThrow()
    }
    expect(ask).not.toHaveBeenCalled()
    const data: ReferenceBoard = {
      title: 'x',
      items: [{ id: 'I1', title: 'x', source: 'test', origin: 'local', kind: 'video' }]
    }
    for (const change of [{ start: 10, end: 3 }, { exclude: true }, { id: 'other' }]) {
      expect(() =>
        parseDecision(data, JSON.stringify({ ...decision, picks: [{ ...pick, ...change }] }))
      ).toThrow()
    }
    const repaired = repairPendingQuestions([
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'a', name: 'present_reference_board', arguments: {} }]
      }
    ] as Parameters<typeof repairPendingQuestions>[0])
    expect(repaired[1]).toMatchObject({
      toolName: 'present_reference_board',
      content: [{ text: expect.stringContaining('不得制作') }]
    })
  })
})
