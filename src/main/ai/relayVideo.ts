import { isPublicMediaUrl } from './relayMediaUrl'
import type { GenerateVideoRequest } from './video'

import { relayVideoSpec, SEEDANCE_DRAFT } from './relayVideoModels'

export { isPublicMediaUrl as isPublicVideoUrl }

const EXTRA_RATIOS = ['3:2', '2:3', '5:4', '4:5', '9:21']

/** 工具上传本地文件之前检查一次，直接调用视频接口时也要守住相同的限制。 */
export function relayVideoProblem(input: GenerateVideoRequest): string | undefined {
  const { images = [], videos = [], audios = [], documents = [] } = input
  const paths = [...images.map((image) => image?.url), ...videos, ...audios, ...documents]
  if (paths.some((path) => !path?.trim())) return '参考素材地址不能为空。'
  const spec = relayVideoSpec(input.modelId)
  if (!spec) return '当前视频中转协议没有适配这个型号，请从已支持的视频模型中选择。'
  const { family, id, frames, ratios } = spec
  const { duration, resolution, ratio, videoMode, seed, audio, sourceJobId } = input
  const first = images.filter((item) => !item.role || item.role === 'first_frame').length
  const last = images.filter((item) => item.role === 'last_frame').length
  const middle = images.filter((item) => item.role === 'keyframe').length
  const refs = images.filter((item) => item.role === 'reference').length
  const frameCount = first + last + middle
  if (refs + frameCount !== images.length) return '图片角色无效。'
  if (first > 1 || last > 1) return '首帧和尾帧各只能给一张。'
  if (first && !frames) return id + ' 不支持首帧，请用 reference 指定参考图。'
  if (middle && frames !== 'keyframes') return id + ' 不支持中间帧。'
  if (last && (!frames || frames === 'first')) return id + ' 不支持尾帧。'
  if (last && !first && frames === 'pair') return '给尾帧时必须同时给首帧。'
  if (input.draft !== undefined && id !== SEEDANCE_DRAFT)
    return '只有 seedance-2-5 使用 draft 参数。'
  if (input.shots && id !== 'kling-v3' && id !== 'kling-v3-omni') return id + ' 不支持自定义分镜。'
  if (input.subjects && id !== 'viduq3') return id + ' 不支持主体分组。'
  if (sourceJobId !== undefined && (family !== 'grok' || !videoMode || !sourceJobId.trim()))
    return 'source_job_id 仅用于 Grok 编辑或续写，请填写源任务号。'
  if (sourceJobId) {
    const parts = sourceJobId.trim().split(':')
    if (parts.length > 1 && parts[0] !== input.providerId)
      return '源任务与所选服务商不符，请使用提交原视频的服务商。'
    if (parts.length > 2 || !/^[\w-]+$/.test(parts[parts.length - 1])) return '源任务号格式不正确。'
  }
  if (
    input.referenceLink !== undefined &&
    (family !== 'wan3' || !isPublicMediaUrl(input.referenceLink))
  )
    return '只有万相 3.0 支持 reference_link，请提供公开网页地址。'
  if (
    input.keepOriginalSound !== undefined &&
    (!videos.length || !['kling4', 'klingOmni', 'happyhorse'].includes(family))
  )
    return 'keep_original_sound 需要支持保留原声的型号和参考视频。'
  if (family === 'kling45') return klingProblem(input, refs)
  if (input.draftId) {
    if (id !== SEEDANCE_DRAFT) return id + ' 不支持样片转正片。'
    if (
      input.prompt.trim() ||
      paths.length ||
      duration !== undefined ||
      ratio ||
      videoMode ||
      seed !== undefined ||
      audio !== undefined ||
      input.draft !== undefined ||
      (resolution && resolution !== '1080p' && resolution !== '4k')
    )
      return 'Seedance 样片转正片只收样片编号和 1080p 或 4k 分辨率。'
    return undefined
  }
  if (ratio && !ratios?.includes(ratio))
    return id + ' 不支持该比例。' + (ratios ? '可用 ' + ratios.join('、') : '请省略 ratio。')
  if (family === 'muse') return museVideoProblem(input, refs)
  if (documents.length && family !== 'wan3')
    return '只有 Muse Video 2 和万相 3.0 支持 PDF 参考文档。'
  if (refs > (spec.refs ?? 0)) return id + ' 最多支持 ' + (spec.refs ?? 0) + ' 张参考图。'
  if (videos.length > (spec.videos ?? 0))
    return id + ' 最多支持 ' + (spec.videos ?? 0) + ' 个参考视频。'
  if (audios.length > (spec.audios ?? 0))
    return id + ' 最多支持 ' + (spec.audios ?? 0) + ' 条参考音频。'
  if (
    frameCount &&
    (refs || videos.length || audios.length) &&
    !['kling', 'klingOmni', 'grok', 'omniOfficial', 'omniVip', 'wan26'].includes(family)
  )
    return id + ' 的首尾帧与参考素材不能混用。'
  if (videoMode && !(videoMode === 'edit' ? spec.edit : videoMode === 'extend' && spec.extend))
    return id + ' 不支持该 video_mode。'
  if (videoMode && !videos.length && !sourceJobId) return '编辑和续写需要源视频或源任务。'
  if (resolution && !spec.resolutions.includes(resolution))
    return id + ' 支持的分辨率为 ' + spec.resolutions.join('、') + '。'
  const auto = duration === -1 && ['seedance', 'happywan', 'wan3'].includes(family)
  if (
    duration !== undefined &&
    !auto &&
    (!Number.isInteger(duration) || duration < spec.min || duration > spec.max)
  )
    return id + ' 的时长须为 ' + spec.min + '–' + spec.max + ' 秒的整数。'
  if (audio !== undefined && !spec.audio) return id + ' 不支持 audio。'
  if (seed !== undefined) {
    if (!spec.seed) return id + ' 不支持 seed。'
    const min = family === 'veoOfficial' ? 1 : ['magi', 'happyhorse'].includes(family) ? 0 : -1
    const max = ['magi', 'happyhorse'].includes(family) ? 2147483647 : 4294967295
    if (!Number.isInteger(seed) || seed < min || seed > max) return id + ' 的 seed 超出范围。'
  }
  if (
    audios.length &&
    !refs &&
    !videos.length &&
    (['h3', 'pixverse', 'seedanceExt', 'wan3'].includes(family) ||
      (family === 'seedance' && !spec.edit))
  )
    return id + ' 的参考音频必须搭配参考图或视频。'
  switch (family) {
    case 'veoOfficial':
      if (duration && ![4, 6, 8].includes(duration)) return 'Veo 仅支持 4、6 或 8 秒。'
      if (duration && duration !== 8 && (refs || (resolution && resolution !== '720p')))
        return 'Veo 多图参考、1080p 和 4k 必须使用 8 秒。'
      break
    case 'omniVip':
      if (refs === 2 || (first && refs)) return '请提供一张首帧，或 1、3 张参考图。'
      if (videos.length && duration) return '有参考视频时请省略时长。'
      if (duration && ![4, 6, 8, 10].includes(duration)) return '该型号仅支持 4、6、8 或 10 秒。'
      break
    case 'omniOfficial':
      if (images.length > 10 || (first && (refs || videos.length)))
        return '请使用一张首帧，或最多 10 张参考图。'
      if (videoMode && ratio) return '编辑和续写会沿用原片比例，请省略 ratio。'
      break
    case 'doubao':
      if (refs && resolution === '1080p') return '参考图模式不支持 1080p。'
      break
    case 'seedance':
    case 'happywan':
    case 'wan3':
      if (
        family === 'wan3' &&
        (documents.length + Number(!!input.referenceLink) > 1 ||
          (frameCount && (documents.length || input.referenceLink)))
      )
        return '万相 3.0 最多接收一个 PDF 或网页，不能与首尾帧混用。'
      if (input.draft && resolution && resolution !== '480p') return 'Seedance 样片只能使用 480p。'
      if (videoMode === 'edit' && duration && duration !== -1)
        return '编辑会沿用视频时长，请省略 duration 或填 -1。'
      if (
        (videoMode || (spec.edit && family === 'seedance' && first)) &&
        ratio &&
        ratio !== 'adaptive'
      )
        return '该模式按输入素材决定比例，请省略 ratio 或使用 adaptive。'
      if (family === 'happywan' && videoMode === 'extend' && (refs || audios.length))
        return 'HappyWan 续写只接收视频。'
      break
    case 'seedanceExt':
      if (
        id === 'seedance-2.5-ext' &&
        duration === 15 &&
        (refs > 10 || videos.length || audios.length)
      )
        return '该参考组合不支持 15 秒。'
      break
    case 'happyhorse':
      if (videos.length && (!videoMode || refs > 5))
        return 'HappyHorse 输入视频时需指定 edit，最多搭配 5 张参考图。'
      if ((first || videos.length) && ratio) return '首帧和编辑模式不接受 ratio。'
      break
    case 'wan26':
      if (first && (videos.length || ratio)) return '首帧不能与参考视频或比例混用。'
      if (id.endsWith('-flash') && !first && !videos.length)
        return 'Wan 2.6 Flash 需要首帧或参考视频。'
      if (videos.length && duration && duration > 10) return '参考视频模式最长 10 秒。'
      if (audios.length && (videos.length || audio === false))
        return '参考音频不能与参考视频或静音同时使用。'
      break
    case 'kling':
    case 'klingOmni':
      if (videos.length && resolution === '4k') return '带视频的可灵 v3 任务不支持 4k。'
      if (id === 'kling-v2-6') {
        if (duration && duration !== 5 && duration !== 10) return '可灵 2.6 仅支持 5 或 10 秒。'
        if ((last || audio) && resolution === '720p') return '尾帧或有声视频需要 1080p。'
      }
      if (id === 'kling-v3') {
        if (refs && !videos.length) return '可灵 v3 普通图生视频请用首帧。'
        if (videos.length && (images.length !== 1 || input.shots || duration))
          return '可灵动作控制需要一张外观图，不能指定分镜或时长。'
      }
      if (family === 'klingOmni') {
        if (videos.length && audio) return '使用参考视频时不能开启 audio。'
        if (videoMode === 'edit' && (frameCount || duration || input.shots))
          return '编辑会沿用原片时长，不能指定首尾帧、时长或分镜。'
        if (images.length > (videos.length ? 4 : 7))
          return '可灵 Omni 最多 7 张图，带视频时最多 4 张。'
      }
      if (input.shots) return shotsProblem(input.shots, duration)
      break
    case 'kling4':
      if ([...input.prompt].length > 8000) return '可灵 4.0 最多支持 8000 个字符。'
      if (videos.length > (videoMode ? 6 : 5) || paths.length > 15)
        return '最多 5 个参考视频和 1 个编辑源视频，素材合计最多 15 个。'
      if (middle > 8 || frameCount > (duration ?? 5) + 1)
        return '最多 8 张中间帧，总帧数不能超过时长秒数加一。'
      if (frameCount && ratio && ratio !== 'adaptive') return '关键帧模式沿用输入画幅，请省略比例。'
      break
    case 'hailuo':
      if (id.endsWith('-Fast') && !first) return '海螺 Fast 需要一张首帧。'
      if (duration && duration !== 6 && duration !== 10) return '海螺只支持 6 或 10 秒。'
      if (duration === 10 && resolution === '1080p') return '海螺 1080p 只支持 6 秒。'
      if (last && resolution === '512p') return '海螺 512p 不支持尾帧。'
      break
    case 'h3':
      if (!paths.length && ratio === 'adaptive') return '文生视频请指定固定宽高比。'
      if (id.endsWith('-Lite') && (refs || videos.length) && (!ratio || ratio === 'adaptive'))
        return 'H3 Lite 参考模式需要指定固定宽高比。'
      break
    case 'vidu':
      if (id === 'viduq3' && !refs && !videos.length) return 'viduq3 需要参考图、主体或参考视频。'
      if (input.subjects) return subjectsProblem(input.subjects, refs)
      break
    case 'viduAli':
      if (id.endsWith('-fast') ? !first : !refs && !videos.length)
        return id + ' 需要图片或视频素材。'
      break
    case 'vidu4':
      if (!images.length) return 'Vidu Q4 需要首帧或参考图。'
      if (audios.some((url) => /\.(wav|m4a|aac)(?:$|[?#])/i.test(url)))
        return 'Vidu Q4 参考音频仅支持 MP3。'
      break
    case 'grok':
      if (images.length > (spec.refs ?? 0)) return 'Grok 首帧和参考图合计超出上限。'
      if (videos.length && (videoMode !== 'extend' || sourceJobId))
        return 'Grok 续写只选一个源任务或源视频。'
      if (!videoMode) break
      if (id === 'grok-imagine-video-official') {
        if (images.length || ratio || resolution || (duration && (duration < 2 || duration > 10)))
          return 'Grok 官方版续写只接受源视频、提示词和 2–10 秒的续写时长。'
      } else {
        if (duration || (videoMode === 'extend' && ratio))
          return 'Grok 1.0 续写不接受比例或时长，编辑不接受时长。'
        if (
          videoMode === 'edit' &&
          (images.length || resolution || (ratio && !['16:9', '9:16'].includes(ratio)))
        )
          return 'Grok 混音只支持源任务、提示词和 16:9 或 9:16 比例。'
      }
      break
    case 'grok15':
      if (id.endsWith('official') && !first) return 'Grok 1.5 官方版需要一张首帧。'
      if (refs && (resolution === '1080p' || ratio === '21:9'))
        return 'Grok 1.5 参考图模式不支持 1080p 或 21:9。'
      break
    case 'magi':
      if (id === 'magi-2.5' && first && ratio === '21:9') return 'MAGI 2.5 首帧模式不支持 21:9。'
      break
    case 'pixverse':
      if (first && ratio) return 'PixVerse 首帧模式不能指定比例。'
      if (!paths.length && ratio === 'adaptive') return 'PixVerse 文生视频需要固定比例。'
  }
  return undefined
}

function shotsProblem(
  shots: NonNullable<GenerateVideoRequest['shots']>,
  duration?: number
): string | undefined {
  if (
    !shots.length ||
    shots.length > 6 ||
    shots.some(
      (shot) =>
        !shot.prompt.trim() ||
        [...shot.prompt].length > 512 ||
        !Number.isInteger(shot.duration) ||
        shot.duration < 1
    )
  )
    return '分镜需有 1–6 个镜头，每个 1 秒以上，提示词 1–512 个字符。'
  const total = shots.reduce((sum, shot) => sum + shot.duration, 0)
  if (total < 3 || total > 15 || (duration !== undefined && duration !== total))
    return '分镜时长之和须为 3–15 秒，并与总时长相同。'
  return undefined
}

function subjectsProblem(
  subjects: NonNullable<GenerateVideoRequest['subjects']>,
  refs: number
): string | undefined {
  const names = new Set<string>()
  const used = new Set<number>()
  if (!subjects.length || subjects.length > 7) return '主体数量应为 1–7。'
  for (const subject of subjects) {
    const name = subject.name.trim()
    if (!name || names.has(name)) return '主体名称不能为空或重复。'
    names.add(name)
    if (!subject.images.length || subject.images.length > 3) return '每个主体需要 1–3 张参考图。'
    for (const index of subject.images) {
      if (!Number.isInteger(index) || index < 1 || index > refs)
        return '主体图片编号从 1 开始，须对应已提供的参考图。'
      used.add(index)
    }
  }
  if (used.size !== refs) return '所有参考图都需要分配给主体。'
  return undefined
}

/** https://docs.toapis.cn/docs/zh/api-reference/videos/kling-4.5-preview/generation */
function klingProblem(input: GenerateVideoRequest, references: number): string | undefined {
  const { prompt, duration, ratio, resolution, images = [] } = input
  if (input.videos?.length || input.audios?.length || input.documents?.length) {
    return '中转接口的可灵 4.5 只支持图片参考，不收视频、音频或 PDF。'
  }
  if (input.videoMode || input.audio !== undefined || input.seed !== undefined) {
    return '中转接口的可灵 4.5 不支持 video_mode、audio 或 seed。'
  }
  if (input.draftId) {
    if (
      prompt.trim() ||
      images.length ||
      duration !== undefined ||
      ratio ||
      (resolution && resolution !== '1080p')
    ) {
      return '可灵样片转正片只收样片编号，分辨率只能是 1080p。请去掉提示词、图片、时长和比例。'
    }
    return undefined
  }
  if (duration !== undefined && (!Number.isInteger(duration) || duration < 3 || duration > 45)) {
    return '可灵 4.5 的时长必须是 3–45 秒的整数。'
  }
  if (resolution && resolution !== '480p' && resolution !== '1080p') {
    return '中转接口的可灵 4.5 只支持 480p 样片和 1080p 正片。'
  }
  if (ratio && EXTRA_RATIOS.includes(ratio)) return '中转接口的可灵 4.5 不支持这个宽高比。'
  if (references && references !== images.length) return '可灵的首尾帧和多图参考不能混用。'
  if (references > 9) return '可灵 4.5 最多支持 9 张参考图。'
  for (const match of prompt.matchAll(/@image_(\d+)/gi)) {
    const index = Number(match[1])
    if (index < 1 || index > references) return `提示词中的 ${match[0]} 没有对应的参考图。`
  }
  // ASCII / 52000 + 非 ASCII / 22000 ≤ 1，通分后按码点计数，避免边界浮点误差。
  let weight = 0
  for (const char of prompt.trim()) {
    weight += char.charCodeAt(0) < 128 ? 11 : 26
    if (weight > 572000)
      return '可灵提示词过长，请缩短到 52000 个英文字符或 22000 个非英文字符以内，混合输入按比例计算。'
  }
  return undefined
}

function museVideoProblem(input: GenerateVideoRequest, references: number): string | undefined {
  const {
    duration,
    ratio,
    videoMode,
    images = [],
    videos = [],
    audios = [],
    documents = []
  } = input
  if (duration !== undefined && (!Number.isInteger(duration) || duration < 4 || duration > 30)) {
    return 'Muse Video 2 的时长必须是 4–30 秒的整数。'
  }
  if (input.resolution && input.resolution !== '720p') return 'Muse Video 2 仅支持 720p。'
  if (input.seed !== undefined) return 'Muse Video 2 不支持随机种子，请去掉 seed。'
  if (videoMode && videoMode !== 'edit' && videoMode !== 'extend') {
    return 'Muse Video 2 仅支持 edit 和 extend。普通生成请省略 video_mode。'
  }
  if (videoMode && !videos.length) return '编辑和续写至少需要一个参考视频。'

  if (references > 20) return 'Muse Video 2 最多支持 20 张参考图。'
  if (videos.length > 5) return 'Muse Video 2 最多支持 5 个参考视频，总时长不超过 30 秒。'
  if (audios.length > 5) return 'Muse Video 2 最多支持 5 条参考音频。'
  if (images.length > references || documents.length) {
    if (ratio === '4:5' || ratio === '5:4') return '带首尾帧或 PDF 时不支持 4:5 和 5:4。'
    if (images.length + videos.length + audios.length + documents.length > 10) {
      return '带首尾帧或 PDF 时，所有参考素材合计不能超过 10 个。'
    }
  }

  // 首尾帧是独立字段，不占 @Image 的序号。
  const counts: Record<string, number> = {
    Image: references,
    Video: videos.length,
    Audio: audios.length,
    File: documents.length
  }
  for (const match of input.prompt.matchAll(/@(Image|Video|Audio|File)(\d+)/g)) {
    const index = Number(match[2])
    if (index < 1 || index > counts[match[1]]) return `提示词中的 ${match[0]} 没有对应的参考素材。`
  }
  return undefined
}

/** 新增参数不得静默落到不支持它们的旧协议。 */
export function relayOnlyOption(input: GenerateVideoRequest): string | undefined {
  if (input.referenceLink !== undefined) return 'reference_link'
  if (input.images?.some(({ role }) => role === 'keyframe')) return 'keyframe'
  if (input.sourceJobId !== undefined) return 'source_job_id'
  if (input.draft !== undefined) return 'draft'
  if (input.shots !== undefined) return 'shots'
  if (input.subjects !== undefined) return 'subjects'
  if (input.keepOriginalSound !== undefined) return 'keep_original_sound'
  if (input.resolution && !['480p', '720p', '1080p', '2k'].includes(input.resolution))
    return input.resolution
  if (input.duration !== undefined && (input.duration < 2 || input.duration > 45)) return 'duration'
  if (input.videoMode) return 'video_mode'
  if (input.documents?.length) return 'PDF 参考文档'
  if (input.ratio && EXTRA_RATIOS.includes(input.ratio)) return `${input.ratio} 宽高比`
  return undefined
}
