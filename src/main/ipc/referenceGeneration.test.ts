import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { getSharp } from '../utils/sharpLoader'
import type { GenerationTask } from '../../shared/referenceGeneration'
import type { ReferenceWorkspace, WorkspaceResult } from '../../shared/referenceBoard'
import { handleGeneration } from './referenceGeneration'

const mocks = vi.hoisted(() => ({ image: vi.fn(), video: vi.fn(), submitted: vi.fn() }))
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
      }
    ],
    roles: { image: { providerId: 'pb', modelId: 'same' } }
  })
}))
vi.mock('../agent-v3/tools/aigc/generateImage', () => ({
  createGenerateImageTool: () => ({ execute: mocks.image })
}))
vi.mock('../agent-v3/tools/aigc/generateVideo', () => ({
  createGenerateVideoTool: (submitted: (token: string) => void) => {
    mocks.submitted.mockImplementation(submitted)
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
  it('uses exactly the requested provider and selected region, sends progress, and cleans temporary files', async () => {
    const { models } = await run({ action: 'generationModels' })
    expect(models?.map((m) => [m.label, m.preferred])).toEqual([
      ['Alpha:same', false],
      ['Beta:same', true],
      ['Video:v', false]
    ])
    expect(JSON.stringify(models)).not.toContain('secret')
    task.refs[0].region = { x: 10, y: 25, width: 70, height: 50 }
    let crop = ''
    const sharp = await getSharp()
    const saved = join(folder, 'output.png')
    mocks.image.mockImplementationOnce(async (id, args, _signal, report) => {
      expect(id).toBe(task.id)
      expect(args).toMatchObject({ model: 'pa:same', count: 1, prompt: 'new' })
      crop = args.reference_images[0]
      expect(await sharp(crop).metadata()).toMatchObject({ width: 70, height: 40 })
      await sharp(crop).toFile(saved)
      report({ content: [{ type: 'text', text: 'working' }] })
      return { details: { image_paths: [saved], count: 1 } }
    })
    expect(await generate()).toMatchObject({
      items: [{ origin: 'aigc', source: saved, prompt: 'new', model: 'Alpha:same' }]
    })
    expect(sender.send).toHaveBeenCalledWith('agent-v3:reference-progress', {
      id: task.id,
      note: 'working'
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
    expect(await generate()).toEqual({ issue: 'busy' })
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
  it('refuses to show success for an output that was not saved', async () => {
    mocks.image.mockResolvedValueOnce({
      details: { image_paths: [join(folder, 'missing.png')], count: 1 }
    })
    expect(await generate()).toMatchObject({ issue: 'unsaved' })
  })
})
