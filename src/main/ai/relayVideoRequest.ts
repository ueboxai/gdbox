import { relayVideoSpec } from './relayVideoModels'
import type { GenerateVideoRequest } from './video'

// 万相 2.6 的 resolution 优先于 size。指定比例时只发对应像素尺寸，避免退回默认横屏。
const wanSizes: Record<string, [string, string]> = {
  '16:9': ['1280*720', '1920*1080'],
  '9:16': ['720*1280', '1080*1920'],
  '4:3': ['1088*832', '1632*1248'],
  '3:4': ['832*1088', '1248*1632'],
  '1:1': ['960*960', '1440*1440']
}

/** 只映射校验通过的参数。各家对同一张图的缺省解释不同，首尾帧和参考图必须显式分开。 */
export function relayVideoRequest(input: GenerateVideoRequest): { path: string; body: string } {
  const {
    modelId: model,
    prompt,
    duration,
    resolution,
    ratio,
    audio,
    seed,
    images = [],
    videos = [],
    audios = [],
    documents = [],
    videoMode,
    keepOriginalSound,
    shots
  } = input
  const spec = relayVideoSpec(model)
  if (!spec) throw new Error('未知的视频中转型号。')
  let path = '/videos/generations'
  if (input.draftId) {
    return {
      path,
      body: JSON.stringify({
        model,
        draft_task_id: input.draftId,
        resolution: resolution ?? '1080p'
      })
    }
  }
  const first = images.find((i) => !i.role || i.role === 'first_frame')?.url
  const last = images.find((i) => i.role === 'last_frame')?.url
  const refs = images.filter((i) => i.role === 'reference').map((i) => i.url)
  const frames = [first, last].filter(Boolean)
  const urls = images.length ? (frames.length ? frames : refs) : undefined
  const references = refs.length ? refs : undefined
  const videoUrls = videos.length ? videos : undefined
  const audioUrls = audios.length ? audios : undefined
  const auto = ratio === 'adaptive' ? 'auto' : ratio
  const imageRoles = images.length
    ? images.map(({ url, role }) => ({
        url,
        role:
          role === 'reference' && spec.family !== 'kling4' && spec.family !== 'kling45'
            ? 'reference_image'
            : (role ?? 'first_frame')
      }))
    : undefined
  const videoRoles = videoUrls?.map((url) => ({ url, role: 'reference_video' }))
  const audioRoles = audioUrls?.map((url) => ({ url, role: 'reference_audio' }))
  const body: Record<string, unknown> = {
    model,
    prompt,
    duration,
    resolution,
    aspect_ratio: ratio,
    seed
  }
  const metadata: Record<string, unknown> = {}
  switch (spec.family) {
    case 'muse':
      Object.assign(body, {
        duration: duration ?? 10,
        resolution: '720p',
        aspect_ratio: auto,
        generate_audio: audio ?? true,
        video_mode: videoMode,
        first_frame_image: first,
        last_frame_image: last,
        image_urls: references,
        video_urls: videoUrls,
        audio_urls: audioUrls,
        document_urls: documents.length ? documents : undefined
      })
      break
    case 'kling45':
      Object.assign(body, {
        duration: duration ?? 5,
        resolution: resolution ?? '1080p',
        aspect_ratio: frames.length ? undefined : auto,
        image_with_roles: imageRoles
      })
      break
    case 'veo':
      body.image_urls = urls
      if (urls) metadata.generation_type = first ? 'frame' : 'reference'
      break
    case 'veoOfficial':
      if (first) body.image_urls = [first]
      if (last) metadata.lastFrame = last
      if (references) metadata.referenceImages = references
      if (audio !== undefined) metadata.generateAudio = audio
      break
    case 'omni':
      Object.assign(body, { image_urls: references, first_image_url: first, last_image_url: last })
      break
    case 'omniVip':
      body.image_urls = urls
      if (urls) body.generation_type = first ? 'frame' : 'reference'
      body.video_urls = videoUrls
      break
    case 'omniOfficial':
      body.image_urls = urls
      body.video_list = videoUrls?.map((video_url) => ({ video_url }))
      metadata.task =
        videoMode ??
        (first
          ? 'image_to_video'
          : references || videoUrls
            ? 'reference_to_video'
            : 'text_to_video')
      break
    case 'doubao':
      body.image_with_roles = imageRoles
      if (references && !resolution) body.resolution = '720p'
      body.generate_audio = audio
      break
    case 'seedance':
      Object.assign(body, {
        image_with_roles: imageRoles,
        video_with_roles: videoRoles,
        audio_with_roles: audioRoles,
        generate_audio: audio,
        video_operation: videoMode,
        draft: input.draft
      })
      if (spec.edit) {
        body.duration = videoMode === 'edit' ? -1 : (duration ?? 5)
        if (videoMode || first) body.aspect_ratio = 'adaptive'
      }
      if (input.draft) body.resolution = '480p'
      break
    case 'seedanceExt':
      Object.assign(body, {
        duration: undefined,
        aspect_ratio: undefined,
        resolution: resolution === '4k' ? '4K' : resolution,
        seconds: duration,
        size: ratio,
        reference_images: references,
        video_with_roles: videoRoles,
        audio_with_roles: audioRoles
      })
      break
    case 'happywan':
    case 'wan3':
      Object.assign(body, {
        aspect_ratio: undefined,
        ratio: videoMode ? 'adaptive' : ratio,
        audio,
        image_with_roles: imageRoles,
        video_with_roles: videoRoles,
        audio_with_roles: audioRoles
      })
      if (videoMode === 'edit') body.duration = -1
      if (spec.family === 'happywan') body.reference_task_type = videoMode
      // 万相 3.0 根据提示词识别编辑/延长，协议没有单独的操作字段。
      if (spec.family === 'wan3' && videoMode)
        body.prompt = (videoMode === 'edit' ? '编辑视频：' : '续写视频：') + prompt
      if (documents.length) metadata.media = [{ type: 'file', url: documents[0] }]
      if (input.referenceLink) metadata.media = [{ type: 'link', url: input.referenceLink }]
      break
    case 'happyhorse':
      body.action = videoUrls
        ? 'video-edit'
        : first
          ? 'image-to-video'
          : references
            ? 'reference-to-video'
            : 'text-to-video'
      body.resolution = resolution?.toUpperCase()
      if (first) body.image_urls = [first]
      body.reference_images = references
      body.url = videos[0]
      if (keepOriginalSound !== undefined)
        body.audio_setting = keepOriginalSound ? 'origin' : 'auto'
      if (seed === 0) {
        body.seed = undefined
        metadata.seed = 0
      }
      break
    case 'wan26':
      if (ratio) {
        body.resolution = undefined
        body.aspect_ratio = undefined
        body.size = wanSizes[ratio][resolution === '720p' ? 0 : 1]
      }
      body.audio = audio
      body.image_urls = urls
      if (videoUrls) metadata.reference_urls = videoUrls
      if (audios.length) metadata.audio_url = audios[0]
      break
    case 'kling':
    case 'klingOmni':
      body.resolution = undefined
      if (resolution) body.mode = resolution === '4k' ? '4k' : resolution === '720p' ? 'std' : 'pro'
      else if (spec.id === 'kling-v2-6' && (last || audio)) body.mode = 'pro'
      body.audio = audio
      if (videoUrls && spec.family === 'kling') {
        body.reference_images = urls
        body.video_list = [{ video_url: videos[0] }]
      } else {
        body.image_with_roles = imageRoles
        if (videoUrls)
          body.video_list = [
            {
              video_url: videos[0],
              refer_type: videoMode === 'edit' ? 'base' : 'feature',
              keep_original_sound:
                keepOriginalSound === undefined ? undefined : keepOriginalSound ? 'yes' : 'no'
            }
          ]
      }
      if (shots) {
        body.multi_shot = true
        body.shot_type = 'customize'
        body.multi_prompt = shots.map((shot, i) => ({
          index: i + 1,
          prompt: shot.prompt,
          duration: shot.duration
        }))
        body.duration = shots.reduce((sum, s) => sum + s.duration, 0)
      }
      break
    case 'klingTurbo':
      body.reference_images = urls
      break
    case 'kling4':
      body.aspect_ratio = auto
      body.image_with_roles = imageRoles
      body.video_with_roles = videoUrls?.map((url, i) => ({
        url,
        role: i === 0 && videoMode === 'edit' ? 'base_video' : 'reference'
      }))
      if (keepOriginalSound !== undefined) metadata.keep_original_sound = keepOriginalSound
      break
    case 'hailuo':
      body.resolution = resolution?.toUpperCase()
      if (first) body.image_urls = [first]
      if (last) metadata.last_frame_image = last
      break
    case 'h3':
      Object.assign(body, {
        resolution: resolution?.toUpperCase(),
        image_with_roles: imageRoles,
        video_with_roles: videoRoles,
        audio_with_roles: audioRoles
      })
      break
    case 'vidu':
      body.audio = audio
      if (input.subjects) {
        metadata.subjects = input.subjects.map((s) => ({
          name: s.name.trim(),
          images: s.images.map((n) => refs[n - 1])
        }))
      } else body.image_urls = urls
      if (videoUrls) metadata.videos = videoUrls
      break
    case 'viduAli':
      body.audio = audio
      body.resolution =
        resolution?.toUpperCase() ?? (spec.id === 'viduq3-drama' ? '1080P' : undefined)
      body.image_urls = urls
      body.url = videos[0]
      if (audios.length) metadata.audio_url = audios[0]
      break
    case 'vidu4':
      body.video_generation_mode = first ? 'image_to_video' : 'reference_images_to_video'
      body.audio = audio
      body.image_urls = urls
      if (resolution?.endsWith('k')) body.resolution = resolution.toUpperCase()
      if (audioUrls) metadata.sounds = audioUrls
      break
    case 'grok':
      if (videoMode) {
        const action = videoMode === 'edit' ? 'remix' : 'extend'
        path = input.sourceJobId
          ? '/videos/' + encodeURIComponent(input.sourceJobId) + '/' + action
          : '/videos/extend'
        body.video_urls = videoUrls
        if (images.length) body.images = images.map((i) => i.url)
      } else {
        body.image = first
        body.reference_images = references
      }
      break
    case 'grok15':
      body.image = first
      body.last_frame = last
      body.reference_images = references
      if (!spec.id.endsWith('official'))
        body.video_generation_mode = first
          ? 'first_frame_image_to_video'
          : references
            ? 'reference_images_to_video'
            : 'text_to_video'
      break
    case 'magi':
      body.video_generation_mode = first
        ? 'first_frame_image_to_video'
        : references || videoUrls || audioUrls
          ? 'reference_to_video'
          : 'text_to_video'
      body.image_urls = first ? [first] : references
      body.last_frame_url = last
      body.video_urls = videoUrls
      body.audio_urls = audioUrls
      body.generate_audio = audio
      break
    case 'pixverse':
      body.audio = audio
      body.aspect_ratio = auto
      if (first) body.image_urls = [first]
      body.image_references = references?.map((url) => ({ url }))
      body.video_references = videoUrls?.map((url) => ({ url }))
      body.audio_references = audioUrls?.map((url) => ({ url }))
      break
  }
  if (Object.keys(metadata).length) body.metadata = metadata
  return { path, body: JSON.stringify(body) }
}
