/**
 * @vitest-environment node
 *
 * gen_sprite_video。视频模型、ffmpeg 抽帧、下载都替身，抠图拼图集走真的（sharp）。
 *
 * 盯的是：
 *   1. 生成时首尾帧都是同一张定稿图；没给定稿图不花钱直接拦下
 *   2. 原始视频留在 .gdbox/raw/，不给 description 再调一次是拿它重做、不再生成
 *   3. 同一角色的第二段动作拼进同一个 .tres；回执里的帧数和动画是从写出去的文件读回来的
 *   4. 下载失败时把任务号交出来，不叫模型重新生成
 *   5. 视频中转只收公网链接：定稿图先传对象存储；没提交的失败不说扣了费，允许原样再来
 */

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const generateVideo = vi.fn()
const resumeVideo = vi.fn()
const forEachVideoFrame = vi.fn()

vi.mock('../../../ai/video', () => ({
  generateVideo: (...args: unknown[]) => generateVideo(...args),
  resumeVideo: (...args: unknown[]) => resumeVideo(...args),
  encodeVideoJob: (job: { id: string }) => `ark:${job.id}`
}))
const readSettings = vi.fn()
vi.mock('../../../ai/store', () => ({ readSettings: () => readSettings() }))
vi.mock('../../../godot/aigc/videoFrames', () => ({
  forEachVideoFrame: (...args: unknown[]) => forEachVideoFrame(...args)
}))

const storage = {
  isObjectStorageReady: vi.fn(async () => true),
  readObjectStorageConfig: vi.fn(async () => ({ endpoint: 'https://storage.example' })),
  isPrivateEndpoint: () => false,
  uploadMediaFile: vi.fn<(file: string) => Promise<{ key: string }>>(async () => ({ key: 'hero' })),
  mediaUrlFor: vi.fn(async () => 'https://cdn.example/hero.png')
}
vi.mock('../../../services/objectStorage/objectStorageService', () => ({
  isObjectStorageReady: () => storage.isObjectStorageReady(),
  readObjectStorageConfig: () => storage.readObjectStorageConfig(),
  isPrivateEndpoint: () => storage.isPrivateEndpoint(),
  uploadMediaFile: (file: string) => storage.uploadMediaFile(file),
  mediaUrlFor: () => storage.mediaUrlFor()
}))

import { isNotSubmitted } from '../defineTool'
import { blank, type Rgba } from '../../../godot/aigc/pixels'
import { createGenSpriteVideoTool } from './genSpriteVideo'

type AnyTool = { execute: (id: string, params: unknown) => Promise<unknown> }
const presets = mkdtempSync(join(tmpdir(), 'gdbox-presets-'))
const tool = createGenSpriteVideoTool(async () => presets) as unknown as AnyTool
const run = (params: Record<string, unknown>): Promise<unknown> => tool.execute('call-1', params)
const textOf = (result: unknown): string =>
  (result as { content: { text?: string }[] }).content.map((part) => part.text ?? '').join('')
const detailsOf = <T = Record<string, unknown>>(result: unknown): T =>
  (result as { details: T }).details

function fill(img: Rgba, x0: number, y0: number, w: number, h: number, rgb: number[]): void {
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++) img.data.set([...rgb, 255], (y * img.width + x) * 4)
}

/** 绿底小人，手臂按 phase 摆：周期 6 */
function frame(phase: number): Rgba {
  const img = blank(80, 80)
  fill(img, 0, 0, 80, 80, [0, 255, 0])
  fill(img, 34, 20, 12, 44, [200, 60, 40])
  fill(img, 46, 26 + phase * 3, 8, 4, [240, 200, 160])
  return img
}

/** 抽帧替身：交出 n 帧周期 6 的动作 */
function feedFrames(n: number): void {
  forEachVideoFrame.mockImplementation(
    async (_path: string, _options: unknown, onFrame: (f: Rgba, i: number) => void) => {
      for (let i = 0; i < n; i++) onFrame(frame(i % 6), i)
      return n
    }
  )
}

let project: string
let reference: string

beforeEach(async () => {
  vi.clearAllMocks()
  readSettings.mockResolvedValue({ providers: [], roles: {} })
  project = mkdtempSync(join(tmpdir(), 'gdbox-proj-'))
  writeFileSync(join(project, 'project.godot'), 'config_version=5\n')
  reference = join(project, 'hero_ref.png')
  writeFileSync(
    reference,
    await sharp({ create: { width: 8, height: 8, channels: 3, background: '#00ff00' } })
      .png()
      .toBuffer()
  )
  generateVideo.mockResolvedValue({
    url: 'https://cdn.example/v.mp4',
    job: { id: 'j1' },
    usage: null
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
  )
  feedFrames(13)
})

describe('gen_sprite_video', () => {
  it('没给定稿图：不调视频模型，直接说明要什么', async () => {
    await expect(
      run({ project_path: project, name: 'hero', action: 'idle', description: 'breathing' })
    ).rejects.toThrow(/reference_image/)
    expect(generateVideo).not.toHaveBeenCalled()
  })

  it('生成：首尾帧同一张定稿图，绿底提示词；原始视频留存，循环点截好，产物写进工程', async () => {
    const result = await run({
      project_path: project,
      name: 'Hero',
      action: 'idle',
      description: 'breathing slowly',
      reference_image: reference
    })
    const request = generateVideo.mock.calls[0][0] as {
      prompt: string
      images: { url: string; role: string }[]
    }
    expect(request.images.map((i) => i.role)).toEqual(['first_frame', 'last_frame'])
    expect(request.images[0].url).toBe(request.images[1].url)
    expect(request.prompt).toMatch(/#00FF00/)
    expect(request.prompt).toMatch(/seamless loop/)

    const details = detailsOf<{ outputs: string[]; video_path: string; job_id: string }>(result)
    expect(details.outputs).toEqual([
      'res://assets/gen/sprites/hero.png',
      'res://assets/gen/sprites/hero.tres'
    ])
    expect(details.video_path).toMatch(/[\\/]\.gdbox[\\/]raw[\\/]hero_idle_\d+\.mp4$/)
    expect(details.job_id).toBe('ark:j1')
    expect(readFileSync(details.video_path)).toEqual(Buffer.from([1, 2, 3]))

    const tres = readFileSync(join(project, 'assets/gen/sprites/hero.tres'), 'utf8')
    expect(tres).toContain('path="res://assets/gen/sprites/hero.png"')
    // 13 帧周期 6：截到回到首帧之前，留 6 帧
    expect((tres.match(/AtlasTexture/g) ?? []).length).toBe(6)
    expect(textOf(result)).toMatch(/保留 6 帧/)
    expect(textOf(result)).not.toMatch(/^注意/)
  })

  it('默认分辨率跟着视频厂商走：可灵没有 720p，用 480p；用户指定的照发', async () => {
    const kling = {
      id: 'kling',
      kind: 'video',
      displayName: '可灵视频',
      videoApi: 'kling-video',
      models: [{ id: 'kling-4.5-preview' }]
    }
    const ark = {
      id: 'ark',
      kind: 'video',
      displayName: '方舟',
      videoApi: 'ark-video',
      models: [{ id: 'doubao-seedance-2-5' }]
    }
    readSettings.mockResolvedValue({
      providers: [ark, kling],
      roles: { video: { providerId: 'kling', modelId: 'kling-4.5-preview' } }
    })
    const params = {
      project_path: project,
      name: 'hero',
      action: 'idle',
      description: 'breathing',
      reference_image: reference
    }
    await run(params)
    await run({ ...params, resolution: '1080p' })
    // 指定了别家的模型，就按那一家的来，不看绑定
    await run({ ...params, model: 'seedance' })
    expect(generateVideo.mock.calls.map(([request]) => request.resolution)).toEqual([
      '480p',
      '1080p',
      '720p'
    ])
  })

  describe('视频中转', () => {
    const relay = (id: string, ...models: string[]): object => ({
      id,
      kind: 'video',
      displayName: id,
      videoApi: 'relay-video',
      models: models.map((model) => ({ id: model }))
    })
    const params = (): Record<string, unknown> => ({
      project_path: project,
      name: 'hero',
      action: 'idle',
      description: 'breathing',
      reference_image: reference
    })
    const bind = (modelId: string): void => {
      readSettings.mockResolvedValue({
        providers: [relay('other', modelId), relay('mine', modelId)],
        roles: { video: { providerId: 'mine', modelId } }
      })
    }

    it('定稿图传到对象存储换成链接；同名型号用已绑定的那家', async () => {
      bind('seedance-2')
      await run({ ...params(), reference_image: 'res://hero_ref.png', model: 'seedance-2' })
      expect(storage.uploadMediaFile).toHaveBeenCalledWith(reference)
      expect(generateVideo.mock.calls[0][0]).toMatchObject({
        providerId: 'mine',
        modelId: 'seedance-2',
        duration: 4,
        resolution: '720p',
        images: [
          { url: 'https://cdn.example/hero.png', role: 'first_frame' },
          { url: 'https://cdn.example/hero.png', role: 'last_frame' }
        ]
      })
    })

    it('默认时长、分辨率、尾帧按型号能收的给', async () => {
      bind('MiniMax-Hailuo-2.3')
      await run(params())
      const request = generateVideo.mock.calls[0][0]
      expect(request).toMatchObject({ duration: 6, resolution: '768p' })
      expect(request.images.map((i: { role: string }) => i.role)).toEqual(['first_frame'])
    })

    it('参数不收、没配对象存储：不上传不提交，不说扣了费，同样的请求可以再来', async () => {
      bind('seedance-2')
      const failWith = async (extra: object): Promise<Error> =>
        (await run({ ...params(), ...extra }).catch((e: unknown) => e)) as Error

      const invalid = await failWith({ duration: 2 })
      expect(invalid.message).toMatch(/4–15 秒/)
      storage.isObjectStorageReady.mockResolvedValueOnce(false)
      const noStorage = await failWith({})
      expect(noStorage.message).toMatch(/对象存储/)
      for (const error of [invalid, noStorage]) {
        expect(error.message).not.toMatch(/已经扣/)
        expect(isNotSubmitted(error)).toBe(true)
      }
      expect(storage.uploadMediaFile).not.toHaveBeenCalled()
      expect(generateVideo).not.toHaveBeenCalled()
    })
  })

  it('扣费说明看有没有提交：没提交的说没扣，提交之后的才说多半扣了', async () => {
    const params = {
      project_path: project,
      name: 'hero',
      action: 'idle',
      description: 'breathing',
      reference_image: reference
    }
    const fail = async (): Promise<Error> => (await run(params).catch((e: unknown) => e)) as Error

    generateVideo.mockRejectedValueOnce(
      Object.assign(new Error('还没有配置视频模型'), { name: 'VideoNotConfiguredError' })
    )
    const before = await fail()
    expect(before.message).toMatch(/没有扣费/)
    expect(isNotSubmitted(before)).toBe(true)

    generateVideo.mockImplementationOnce(
      async (request: { onSubmitted: (token: string, api: string) => void }) => {
        request.onSubmitted('ark:j1', 'ark-video')
        throw new Error('视频生成任务失败：审核不过')
      }
    )
    const after = await fail()
    expect(after.message).toMatch(/审核不过[\s\S]*额度多半已经扣了/)
    expect(isNotSubmitted(after)).toBe(false)
  })

  it('同一角色第二段动作拼进同一个 .tres；不给 description 是拿上次的视频重做、不再生成', async () => {
    await run({
      project_path: project,
      name: 'hero',
      action: 'idle',
      description: 'breathing',
      reference_image: reference
    })
    feedFrames(5)
    const second = await run({
      project_path: project,
      name: 'hero',
      action: 'attack',
      description: 'slash',
      reference_image: reference,
      loop: false
    })
    expect(generateVideo.mock.calls[1][0].images.map((i: { role: string }) => i.role)).toEqual([
      'first_frame'
    ])
    expect(detailsOf<{ animations: string[] }>(second).animations).toEqual(['idle', 'attack'])
    const tres = readFileSync(join(project, 'assets/gen/sprites/hero.tres'), 'utf8')
    expect((tres.match(/AtlasTexture/g) ?? []).length).toBe(11)

    generateVideo.mockClear()
    feedFrames(13)
    const redo = await run({ project_path: project, name: 'hero', action: 'idle', fps: 8 })
    expect(generateVideo).not.toHaveBeenCalled()
    expect(textOf(redo)).toMatch(/8 fps/)
    expect(detailsOf<{ animations: string[] }>(redo).animations).toEqual(['attack', 'idle'])
  })

  it('换身高要换名字：同一图集里各段动作比例必须一致', async () => {
    await run({
      project_path: project,
      name: 'hero',
      action: 'idle',
      description: 'breathing',
      reference_image: reference
    })
    await expect(
      run({ project_path: project, name: 'hero', action: 'idle', frame_height: 64 })
    ).rejects.toThrow(/换个 name/)
  })

  it('下载失败：把任务号交出来，叫用 resume_job_id 取回而不是重新生成', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('gone', { status: 404 }))
    )
    await expect(
      run({
        project_path: project,
        name: 'hero',
        action: 'idle',
        description: 'breathing',
        reference_image: reference
      })
    ).rejects.toThrow(/resume_job_id=ark:j1/)
    expect(existsSync(join(project, 'assets/gen/sprites/hero.tres'))).toBe(false)
  })

  it('碰到画面边缘的帧：第一行就是注意，不是成功', async () => {
    forEachVideoFrame.mockImplementation(
      async (_p: string, _o: unknown, onFrame: (f: Rgba, i: number) => void) => {
        for (let i = 0; i < 6; i++) {
          const img = frame(i)
          fill(img, 34, 20, 12, 60, [200, 60, 40])
          onFrame(img, i)
        }
        return 6
      }
    )
    const result = await run({
      project_path: project,
      name: 'hero',
      action: 'idle',
      source_video: reference,
      loop: false
    })
    expect(generateVideo).not.toHaveBeenCalled()
    expect(textOf(result).split('\n')[0]).toMatch(/^注意/)
    expect(textOf(result)).toMatch(/碰到了画面边缘/)
  })
})
