import { randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { getSharp } from '../utils/sharpLoader'
import type { GenerationTask } from '../../shared/referenceGeneration'
import type { ReferenceWorkspace, WorkspaceResult } from '../../shared/referenceBoard'
import { handleGeneration } from './referenceGeneration'

const mocks = vi.hoisted(() => ({
  image: vi.fn(),
  video: vi.fn(),
  submitted: vi.fn(),
  hooks: {} as { onProgress?: (note: string) => void; checked?: ReadonlySet<string> },
  scope: vi.fn<(path: string) => Promise<string | undefined>>(),
  attached: vi.fn<(session: string | undefined, path: string) => Promise<boolean>>()
}))
vi.mock('../agent-v3/tools/builtin/accessScope', () => ({ assertInAccessScope: mocks.scope }))
vi.mock('../agent-v3/core/promptAttachments', () => ({ isSessionAttachment: mocks.attached }))
vi.mock('../ai/store', () => ({
  readSettings: async () => ({
    providers: [
      { id: 'pa', displayName: 'Alpha', kind: 'image', models: [{ id: 'same' }], apiKey: 'secret' },
      { id: 'pb', displayName: 'Beta', kind: 'image', models: [{ id: 'same' }] },
      {
        id: 'pv',
        displayName: 'Video',
        kind: 'video',
        videoApi: 'ark-video',
        models: [{ id: 'v' }]
      },
      {
        id: 'relay',
        displayName: 'Relay',
        kind: 'video',
        videoApi: 'relay-video',
        models: [{ id: 'kling-4.5-preview' }, { id: 'seedance-2' }]
      }
    ],
    roles: { image: { providerId: 'pb', modelId: 'same' } }
  })
}))
vi.mock('../agent-v3/tools/aigc/generateImage', () => ({
  createGenerateImageTool: () => ({ execute: mocks.image })
}))
vi.mock('../agent-v3/tools/aigc/generateVideo', () => ({
  createGenerateVideoTool: (
    hooks: typeof mocks.hooks & { onSubmitted: (token: string) => void }
  ) => {
    mocks.hooks = hooks
    mocks.submitted.mockImplementation(hooks.onSubmitted)
    return { execute: mocks.video }
  }
}))
const sender = { id: 97, send: vi.fn(), isDestroyed: () => false }
let folder: string
let source: string
let board: ReferenceWorkspace
let task: GenerationTask
const run = (data: unknown): Promise<WorkspaceResult> =>
  handleGeneration(sender, data, async () => board)
const generate = (): Promise<WorkspaceResult> => run({ action: 'generate', task })

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.scope.mockResolvedValue(undefined)
  mocks.attached.mockResolvedValue(false)
  folder = await realpath(await mkdtemp(join(tmpdir(), 'gdbox-gen-test-')))
  source = join(folder, 'one.png')
  const sharp = await getSharp()
  await sharp({ create: { width: 100, height: 80, channels: 3, background: 'navy' } })
    .png()
    .toFile(source)
  board = {
    current: 'b',
    boards: [
      {
        id: 'b',
        title: 'Board',
        items: [
          { title: 'Image', kind: 'image', id: 'a', source, origin: 'local' },
          {
            title: 'Web',
            kind: 'video',
            id: 'w',
            origin: 'web',
            source: 'https://www.bilibili.com/video/BV14L41147JS'
          }
        ]
      }
    ]
  }
  task = {
    id: randomUUID(),
    boardId: 'b',
    kind: 'image',
    mode: 'reference',
    providerId: 'pa',
    modelId: 'same',
    prompt: 'new',
    refs: [{ id: 'a' }]
  }
})
afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

describe('inline reference generation', () => {
  it('uses exactly the requested provider and selected region, and cleans temporary files', async () => {
    const { models } = await run({ action: 'generationModels' })
    expect(models?.map((m) => [m.label, m.preferred])).toEqual([
      ['Alpha:same', false],
      ['Beta:same', true],
      ['Video:v', false],
      ['Relay:kling-4.5-preview', false],
      ['Relay:seedance-2', false]
    ])
    expect(JSON.stringify(models)).not.toContain('secret')
    task.refs[0].region = { x: 10, y: 25, width: 70, height: 50 }
    let crop = ''
    const sharp = await getSharp()
    const saved = join(folder, 'output.png')
    mocks.image.mockImplementationOnce(async (id, args) => {
      expect(id).toBe(task.id)
      expect(args).toMatchObject({ model: 'pa:same', count: 1, prompt: 'new' })
      crop = args.reference_images[0]
      expect(await sharp(crop).metadata()).toMatchObject({ width: 70, height: 40 })
      await sharp(crop).toFile(saved)
      return { details: { image_paths: [saved], count: 1 } }
    })
    expect(await generate()).toMatchObject({
      items: [{ origin: 'aigc', source: saved, prompt: 'new', model: 'Alpha:same' }]
    })
    await expect(stat(crop)).rejects.toThrow()
    expect(await stat(source)).toBeTruthy()
  })
  it('rejects stale boards, unknown models, foreign paths, embedded players and invalid crops before submission', async () => {
    await expect(
      run({ action: 'generate', task: { ...task, refs: [{ id: 'a', path: source }] } })
    ).rejects.toThrow()
    expect(await run({ action: 'generate', task: { ...task, boardId: 'unrelated' } })).toEqual({
      issue: 'expired'
    })
    expect(await run({ action: 'generate', task: { ...task, providerId: 'removed' } })).toEqual({
      issue: 'settings'
    })
    task.refs = [{ id: 'w' }]
    expect(await generate()).toMatchObject({ issue: 'webClip' })
    task.refs = [{ id: 'unknown' }]
    expect(await generate()).toMatchObject({ issue: 'missingFile' })
    task.refs = [{ id: 'a', region: { x: 70, y: 0, width: 50, height: 100 } }]
    expect(await generate()).toMatchObject({ issue: 'invalidCrop' })
    expect(mocks.image).not.toHaveBeenCalled()
  })
  it('prevents concurrent orders, stops waiting and resumes the exact submitted video without submitting again', async () => {
    Object.assign(task, {
      kind: 'video',
      providerId: 'pv',
      modelId: 'v',
      mode: 'first',
      ratio: '16:9',
      duration: 5
    })
    const saved = join(folder, 'video.mp4')
    await writeFile(saved, 'video')
    let ready!: () => void
    const started = new Promise<void>((resolve) => {
      ready = resolve
    })
    mocks.video.mockImplementationOnce((_id, _args, signal: AbortSignal) => {
      mocks.submitted('paid-job')
      mocks.hooks.onProgress!('排队中')
      mocks.hooks.onProgress!('生成中 40%')
      ready()
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('stopped')))
      )
    })
    const pending = generate()
    await started
    expect(mocks.video.mock.calls[0][1]).toMatchObject({
      model: 'pv:v',
      ratio: '16:9',
      duration: 5,
      reference_images: [{ path: source, role: 'first_frame' }]
    })
    expect(await generate()).toMatchObject({ issue: 'busy' })
    // 服务商的状态原文不给用户看，只用里面的百分比
    expect(sender.send.mock.calls).toEqual([
      ['agent-v3:reference-progress', { id: task.id, note: '40%' }]
    ])
    await run({ action: 'stopGeneration', id: task.id })
    expect(await pending).toMatchObject({ issue: 'stopped', resumable: true })
    mocks.video.mockResolvedValueOnce({ details: { video_path: saved } })
    const resume = { action: 'resumeGeneration', id: task.id }
    expect(await run(resume)).toMatchObject({
      items: [{ source: saved, kind: 'video', prompt: 'new' }]
    })
    expect(mocks.video.mock.calls[1][1]).toEqual({ resume_job_id: 'paid-job' })
    expect(await run(resume)).toEqual({ issue: 'expired' })
    expect(mocks.video).toHaveBeenCalledTimes(2)
  })
  it('数据目录联接到别的盘，里面的图照样能用', async () => {
    await mkdir(join(folder, 'real'))
    await rename(source, join(folder, 'real', 'one.png'))
    await symlink(join(folder, 'real'), join(folder, 'link'), 'junction')
    const moved = join(folder, 'link', 'one.png')
    board.boards[0].items[0].source = moved
    const saved = join(folder, 'output.png')
    await writeFile(saved, 'image')
    mocks.image.mockResolvedValueOnce({ details: { image_paths: [saved], count: 1 } })
    expect((await generate()).issue).toBeUndefined()
    expect(mocks.image.mock.calls[0][1].reference_images).toEqual([moved])
    board.boards[0].items[0].source = join(folder, 'link')
    expect(await generate()).toMatchObject({ issue: 'missingFile' })
  })
  const video = (providerId = 'pv', modelId = 'v'): void => {
    Object.assign(task, { kind: 'video', providerId, modelId })
  }
  /** 工具把生成层的错误包一层说明，原来的错误放在 cause 里 */
  const fails = (name: string, message: string, extra = {}): void => {
    const cause = Object.assign(new Error(message), { name, ...extra })
    mocks.video.mockImplementationOnce(async () => {
      mocks.submitted('paid-job')
      throw new Error(message + '不要直接重试，先告诉用户', { cause })
    })
  }
  it('任务已经失败的可以重新生成，只有还没取到的才让人取回', async () => {
    video()
    fails('VideoJobFailedError', '审核没过')
    expect(await generate()).toEqual({ issue: 'failed', reason: '审核没过', resumable: false })
    fails('PlanTaskCancelledError', '已取消', { settled: true })
    expect(await generate()).toMatchObject({ resumable: false })
    fails('PlanTaskCancelledError', '没取消成', { settled: false })
    expect(await generate()).toMatchObject({ resumable: true })
    fails('VideoTimeoutError', '等太久，不要重新提交')
    expect(await generate()).toEqual({ issue: 'waiting', resumable: true })
    fails('VideoJobFailedError', '后来还是失败了')
    expect(await run({ action: 'resumeGeneration', id: task.id })).toMatchObject({
      resumable: false
    })
  })
  it('板满时取不回来，腾出位置还能接着取', async () => {
    video()
    fails('VideoInterruptedError', '断了')
    await generate()
    const { items } = board.boards[0]
    board.boards[0].items = Array.from({ length: 300 }, (_, n) => ({ ...items[0], id: 'f' + n }))
    const resume = { action: 'resumeGeneration', id: task.id }
    expect(await run(resume)).toEqual({ issue: 'full', resumable: true })
    board.boards[0].items = items
    const saved = join(folder, 'video.mp4')
    await writeFile(saved, 'video')
    mocks.video.mockResolvedValueOnce({ details: { video_path: saved } })
    expect((await run(resume)).items).toHaveLength(1)
  })
  it('收窄文件访问范围后，网图照样能生视频，范围外的本地图说清原因', async () => {
    video()
    mocks.scope.mockResolvedValue('不在允许访问的范围里')
    mocks.video.mockResolvedValue({ details: {} })
    expect(await generate()).toMatchObject({ issue: 'scope' })
    expect(mocks.video).not.toHaveBeenCalled()
    mocks.attached.mockResolvedValueOnce(true)
    await generate()
    expect(mocks.video).toHaveBeenCalledOnce()
    Object.assign(board.boards[0].items[0], {
      origin: 'web',
      source: 'https://example.com/a',
      preview: source
    })
    await generate()
    expect(mocks.video).toHaveBeenCalledTimes(2)
    expect([...mocks.hooks.checked!]).toEqual([source])
  })
  it('型号不收 WebP 时先转成 PNG，收的照原样发', async () => {
    const path = join(folder, 'one.webp')
    await (await getSharp())(source).webp().toFile(path)
    board.boards[0].items[0].source = path
    const formats: (string | undefined)[] = []
    const sharp = await getSharp()
    mocks.video.mockImplementation(async (_id, args) => {
      const [image] = args.reference_images
      formats.push((await sharp(await readFile(image.path)).metadata()).format)
      expect(mocks.hooks.checked!.has(image.path)).toBe(true)
      return { details: {} }
    })
    video('relay', 'kling-4.5-preview')
    await generate()
    video('relay', 'seedance-2')
    await generate()
    expect(formats).toEqual(['png', 'webp'])
  })
  it('工具给了失败种类就用它，不把写给模型的话带出来', async () => {
    video()
    mocks.video.mockRejectedValueOnce(
      Object.assign(new Error('请这样转告用户：打开设置'), { issue: 'storage' })
    )
    expect(await generate()).toEqual({ issue: 'storage', resumable: false })
  })
  it('refuses to show success for an output that was not saved', async () => {
    mocks.image.mockResolvedValueOnce({
      details: { image_paths: [join(folder, 'missing.png')], count: 1 }
    })
    expect(await generate()).toMatchObject({ issue: 'unsaved' })
  })
})
