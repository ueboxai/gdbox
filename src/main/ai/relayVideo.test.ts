import { describe, expect, it } from 'vitest'
import { listedModelCategory } from './modelCategory'
import { relayVideoProblem } from './relayVideo'
import { RELAY_VIDEO_MODELS, relayVideoSpec } from './relayVideoModels'
import { relayVideoRequest } from './relayVideoRequest'
import type { GenerateVideoRequest } from './video'

const first = { url: 'https://cdn.example/first.jpg', role: 'first_frame' } as const
const last = { url: 'https://cdn.example/last.jpg', role: 'last_frame' } as const
const ref = { url: 'https://cdn.example/ref.jpg', role: 'reference' } as const
const video = 'https://cdn.example/clip.mp4'
const audio = 'https://cdn.example/voice.mp3'
const pdf = 'https://cdn.example/script.pdf'
const shots = [
  { prompt: '入场', duration: 2 },
  { prompt: '转身', duration: 3 }
]

type Options = Partial<GenerateVideoRequest>
function request(modelId: string, options: Options = {}): Record<string, unknown> {
  const input = { modelId, prompt: '追踪镜头', ...options }
  expect(relayVideoProblem(input)).toBeUndefined()
  const built = relayVideoRequest(input)
  expect(built.path).toBe('/videos/generations')
  return JSON.parse(built.body)
}

describe('视频中转目录与提交参数', () => {
  it('每个型号一条记录，查找忽略大小写，目录外型号不能直接透传', () => {
    const ids = RELAY_VIDEO_MODELS.map((s) => s.id.toLowerCase())
    expect(new Set(ids).size).toBe(64)
    expect(ids).toHaveLength(64)
    expect(relayVideoSpec('VEO3.1-FAST-OFFICIAL')?.id).toBe('Veo3.1-fast-official')
    expect(relayVideoProblem({ modelId: 'unknown', prompt: 'a' })).toBeTruthy()
  })

  it.each(RELAY_VIDEO_MODELS)(
    '$id 能识别、生成合法请求并拒绝越界时长',
    ({ id, min, max, resolutions }) => {
      expect(listedModelCategory(id)).toBe('video')
      const options: Options = { resolution: resolutions[0], duration: min }
      if (
        [
          'viduq3-pro-fast',
          'viduq4-preview',
          'wan2.6-flash',
          'MiniMax-Hailuo-2.3-Fast',
          'grok-imagine-video-1.5-official'
        ].includes(id)
      )
        options.images = [first]
      else if (['viduq3-ad', 'viduq3-drama', 'viduq3-mix', 'viduq3'].includes(id)) {
        options.images = [ref]
        options.videos = [video]
      }
      const body = request(id, options)
      expect(body).toMatchObject({ model: id, prompt: '追踪镜头' })
      expect(body.duration ?? body.seconds).toBe(min)
      expect(body.resolution ?? body.mode).toBeDefined()
      expect(
        relayVideoProblem({ ...options, modelId: id, prompt: 'a', duration: max + 1 })
      ).toContain('时长')
    }
  )

  it('Veo 普通版、官方版与 Omni 使用不同的图片分组', () => {
    expect(request('veo3.1-lite', { images: [last, first] })).toMatchObject({
      image_urls: [first.url, last.url],
      metadata: { generation_type: 'frame' }
    })
    expect(
      request('Veo3.1-quality-official', {
        images: [ref],
        audio: false,
        duration: 8,
        resolution: '4k'
      })
    ).toEqual({
      model: 'Veo3.1-quality-official',
      prompt: '追踪镜头',
      duration: 8,
      resolution: '4k',
      metadata: { referenceImages: [ref.url], generateAudio: false }
    })
    expect(request('Veo3.1-fast-official', { images: [first, last] })).toMatchObject({
      image_urls: [first.url],
      metadata: { lastFrame: last.url }
    })
    expect(request('gemini-omni-1.2-flash-preview', { images: [first, last] })).toMatchObject({
      first_image_url: first.url,
      last_image_url: last.url
    })
    expect(
      request('gemini-omni-1.1-flash-preview-vip', { images: [ref], videos: [video] })
    ).toMatchObject({ generation_type: 'reference', image_urls: [ref.url], video_urls: [video] })
    expect(
      request('gemini-omni-1.1-flash-preview-official', { videos: [video], videoMode: 'extend' })
    ).toMatchObject({ video_list: [{ video_url: video }], metadata: { task: 'extend' } })
  })

  it('豆包、Seedance 编辑和扩展版明确转换字段，不传空数组', () => {
    expect(request('doubao-seedance-1-0-pro-quality', { images: [ref] })).toMatchObject({
      resolution: '720p',
      image_with_roles: [{ url: ref.url, role: 'reference_image' }]
    })
    expect(
      request('seedance-2-6', {
        videoMode: 'edit',
        videos: [video],
        audios: [audio],
        audio: false,
        seed: 0
      })
    ).toEqual({
      model: 'seedance-2-6',
      prompt: '追踪镜头',
      duration: -1,
      aspect_ratio: 'adaptive',
      seed: 0,
      video_operation: 'edit',
      generate_audio: false,
      video_with_roles: [{ url: video, role: 'reference_video' }],
      audio_with_roles: [{ url: audio, role: 'reference_audio' }]
    })
    expect(request('seedance-2.5-ext', { duration: 8, ratio: '16:9', images: [ref] })).toEqual({
      model: 'seedance-2.5-ext',
      prompt: '追踪镜头',
      seconds: 8,
      size: '16:9',
      reference_images: [ref.url]
    })
    expect(
      request('seedance-2.6-ext', {
        duration: 15,
        resolution: '4k',
        ratio: '21:9',
        images: [ref],
        videos: [video]
      })
    ).toEqual({
      model: 'seedance-2.6-ext',
      prompt: '追踪镜头',
      seconds: 15,
      resolution: '4K',
      size: '21:9',
      reference_images: [ref.url],
      video_with_roles: [{ url: video, role: 'reference_video' }]
    })
    expect(request('seedance-2-5', { draft: true })).toMatchObject({
      draft: true,
      duration: 5,
      resolution: '480p'
    })
    expect(request('seedance-2-5', { draftId: 'task', prompt: '', resolution: '4k' })).toEqual({
      model: 'seedance-2-5',
      draft_task_id: 'task',
      resolution: '4k'
    })
  })

  it('万相根据协议选取尺寸、角色与编辑指令', () => {
    expect(request('happywan-prime', { images: [last], resolution: '4k' })).toMatchObject({
      image_with_roles: [last]
    })
    expect(request('happywan', { videos: [video], videoMode: 'extend' })).toMatchObject({
      ratio: 'adaptive',
      reference_task_type: 'extend'
    })
    expect(
      request('happyhorse-1.1', {
        videos: [video],
        images: [ref],
        videoMode: 'edit',
        keepOriginalSound: true,
        seed: 0
      })
    ).toMatchObject({
      action: 'video-edit',
      url: video,
      reference_images: [ref.url],
      metadata: { seed: 0 },
      audio_setting: 'origin'
    })
    expect(
      request('wan3.0-video', { documents: [pdf], videoMode: 'edit', videos: [video] })
    ).toMatchObject({
      ratio: 'adaptive',
      duration: -1,
      prompt: '编辑视频：追踪镜头',
      metadata: { media: [{ type: 'file', url: pdf }] }
    })
    expect(request('wan2.6-flash', { videos: [video], ratio: '9:16', resolution: '720p' })).toEqual(
      {
        model: 'wan2.6-flash',
        prompt: '追踪镜头',
        size: '720*1280',
        metadata: { reference_urls: [video] }
      }
    )
  })

  it('可灵分别发送分镜、动作视频、编辑源和关键帧', () => {
    expect(request('kling-v3', { shots, resolution: '4k' })).toMatchObject({
      mode: '4k',
      duration: 5,
      multi_shot: true,
      shot_type: 'customize',
      multi_prompt: shots.map((shot, i) => ({ ...shot, index: i + 1 }))
    })
    expect(request('kling-v3', { images: [ref], videos: [video] })).toMatchObject({
      reference_images: [ref.url],
      video_list: [{ video_url: video }]
    })
    expect(
      request('kling-video-o1', { videos: [video], videoMode: 'edit', keepOriginalSound: false })
    ).toMatchObject({
      video_list: [{ video_url: video, refer_type: 'base', keep_original_sound: 'no' }]
    })
    expect(
      request('kling-4.0', { videos: [video, video], videoMode: 'edit', keepOriginalSound: true })
    ).toMatchObject({
      video_with_roles: [
        { url: video, role: 'base_video' },
        { url: video, role: 'reference' }
      ],
      metadata: { keep_original_sound: true }
    })
    const frames = [first, { ...ref, role: 'keyframe' } as const, last]
    expect(request('kling-4.0', { images: frames })).toMatchObject({ image_with_roles: frames })
  })

  it('海螺、Vidu、Grok、MAGI、PixVerse 的不同输入结构', () => {
    expect(
      request('MiniMax-Hailuo-02', { images: [first, last], resolution: '768p' })
    ).toMatchObject({
      resolution: '768P',
      image_urls: [first.url],
      metadata: { last_frame_image: last.url }
    })
    expect(request('MiniMax-H3', { images: [ref], resolution: '2k' })).toMatchObject({
      resolution: '2K',
      image_with_roles: [{ url: ref.url, role: 'reference_image' }]
    })
    expect(request('viduq3', { images: [ref], subjects: [{ name: '主角', images: [1] }] })).toEqual(
      {
        model: 'viduq3',
        prompt: '追踪镜头',
        metadata: { subjects: [{ name: '主角', images: [ref.url] }] }
      }
    )
    expect(request('viduq3-drama', { videos: [video], images: [ref] })).toMatchObject({
      url: video,
      resolution: '1080P',
      image_urls: [ref.url]
    })
    expect(request('viduq4-preview', { images: [ref], audios: [audio] })).toMatchObject({
      video_generation_mode: 'reference_images_to_video',
      metadata: { sounds: [audio] }
    })
    expect(request('grok-video-1.0', { images: [first, ref] })).toMatchObject({
      image: first.url,
      reference_images: [ref.url]
    })
    expect(request('grok-video-1.5', { images: [first, last] })).toMatchObject({
      video_generation_mode: 'first_frame_image_to_video',
      image: first.url,
      last_frame: last.url
    })
    expect(request('magi-2', { audios: [audio], seed: 0 })).toEqual({
      model: 'magi-2',
      prompt: '追踪镜头',
      video_generation_mode: 'reference_to_video',
      audio_urls: [audio],
      seed: 0
    })
    expect(request('magi-2.5', { images: [first, last], ratio: '16:9', audio: false })).toEqual({
      model: 'magi-2.5',
      prompt: '追踪镜头',
      aspect_ratio: '16:9',
      video_generation_mode: 'first_frame_image_to_video',
      image_urls: [first.url],
      last_frame_url: last.url,
      generate_audio: false
    })
    expect(
      request('pixverse-v7', { images: [ref], audios: [audio], videos: [video], ratio: 'adaptive' })
    ).toMatchObject({
      aspect_ratio: 'auto',
      image_references: [{ url: ref.url }],
      video_references: [{ url: video }],
      audio_references: [{ url: audio }]
    })
  })

  const invalid: Array<[string, Options]> = [
    ['Veo3.1-lite-official', { resolution: '4k' }],
    ['Veo3.1-quality-official', { duration: 6, images: [ref] }],
    ['veo3.1-lite', { images: [first, ref] }],
    ['gemini-omni-1.1-flash-preview-vip', { videos: [video], duration: 6 }],
    ['seedance-2-5', { draft: true, resolution: '720p' }],
    ['seedance-2-5', { draftId: 'task' }],
    ['seedance-2-6', { draft: true }],
    ['seedance-2.5-ext', { duration: 15, videos: [video] }],
    ['seedance-2', { audios: [audio] }],
    ['happywan', { videoMode: 'extend', videos: [video], images: [ref] }],
    ['wan3.0-video', { images: [first], documents: [pdf] }],
    ['wan3.0-video', { referenceLink: 'http://localhost:8080' }],
    ['wan2.6-flash', {}],
    ['wan2.6', { duration: 11, videos: [video] }],
    ['kling-v2-6', { duration: 8 }],
    ['kling-v3', { shots, duration: 6 }],
    ['kling-v3', { videos: [video] }],
    ['kling-v3-omni', { videoMode: 'edit', videos: [video], images: [first] }],
    ['kling-4.0-flash', { images: [last] }],
    ['kling-4.0', { images: [first, last, ref] }],
    ['kling-4.0', { videos: Array(6).fill(video) }],
    ['MiniMax-H3-Max-Turbo', { images: [ref] }],
    ['MiniMax-Hailuo-02', { duration: 10, resolution: '1080p' }],
    ['viduq3', { images: [ref], subjects: [{ name: '未提供', images: [2] }] }],
    ['viduq4-preview', { images: [first], audios: [audio] }],
    ['grok-video-1.5', { images: [ref], resolution: '1080p' }],
    ['grok-video-1.0', { videoMode: 'extend', sourceJobId: '../bad' }],
    ['grok-imagine-video-official', { videoMode: 'extend', videos: [video], duration: 12 }],
    ['magi-2', { seed: -1 }],
    ['magi-2.5', { images: [first], ratio: '21:9' }],
    ['magi-2.5', { resolution: '720p' }],
    ['seedance-2.6-ext', { images: [first] }],
    ['seedance-2.6-ext', { resolution: '480p' }],
    ['seedance-2.5-flash-ext', { resolution: '1080p' }],
    ['seedance-2.6-flash-ext', { images: Array(11).fill(ref) }],
    ['pixverse-v7', { images: [first], ratio: '16:9' }],
    ['pixverse-v7', { audios: [audio] }]
  ]
  it.each(invalid)('%s 不能丢弃不兼容参数后继续生成 %#', (modelId, options) => {
    expect(relayVideoProblem({ modelId, prompt: 'a', ...options })).toBeTruthy()
  })
})
