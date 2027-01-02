/**
 * AI 生成视频工具。
 *
 * ## 与生图最大的差别：慢、贵、不可取消一半
 *
 * 一次三到十五分钟，按秒计费，失败也扣。所以这个工具与 `generate_image`
 * 有三处刻意的不同：
 *
 * 1. **不返回视频进模型上下文**。生图会把图压一压附回去让模型自己看一眼，
 *    视频没有能塞进上下文的形式，所以这里只给「存到哪了」。
 *    要看画面得再走一步 —— `analyze_video` 把它发给用户勾了「视频」能力的模型，
 *    由那个模型看完讲给它听。**不是「看不到」，是「要多花一次钱去看」。**
 * 2. **进度要往外报**。几分钟里界面上不能什么都没有，`ctx.report` 会把厂商
 *    报的状态词转出去。
 * 3. **描述里把价钱说在最前面**。模型很容易把「生成视频」当成和出图一样随手
 *    的事，一次多调几遍。
 *
 * ## 边界
 *
 * 出的是**模型重新生成的一段视频**，不是引擎渲染。用户要录游戏画面、要序列帧，
 * 那是 Godot 的 Movie Maker 模式，这个工具顶不上 —— 与 generate_image
 * 那条「AI 图 ≠ 引擎渲染」是同一个坑，而视频这边更容易被混淆。
 */

import { promises as fs } from 'fs'
import { extname, isAbsolute } from 'path'
import { z } from 'zod'

import { assertPathAllowed } from '../builtin/pathBoundary'
import { defineTool, failedBeforeSubmit, type UnrealAgentTool } from '../defineTool'
import {
  decodeVideoDraft,
  encodeVideoJob,
  generateVideo,
  resumeVideo,
  supportsReferenceMedia,
  type GeneratedVideo,
  type VideoImageRole
} from '../../../ai/video'
import { readSettings, readSettingsSync } from '../../../ai/store'
import { isPublicVideoUrl, relayOnlyOption, relayVideoProblem } from '../../../ai/relayVideo'
import {
  RELAY_KLING,
  relayImageExtensions,
  relayVideoSpec,
  SEEDANCE_DRAFT
} from '../../../ai/relayVideoModels'
import { getSharp } from '../../../utils/sharpLoader'
import type { VideoApi } from '../../../../shared/aiProvider'
import { isPlanProvider } from '../../../../shared/creatorPlan'
import { downloadAndSaveAIGCAsset } from '../../../services/aigc/assetSaver'
import { describeMissingVideoModel, listVideoModels, pickVideoModel } from './videoModels'
import { loadReferenceAudio, loadReferenceImages, VIDEO_REFERENCE_BUDGET } from './references'
import type { AiProviderSettings } from '../../../ai/types'

/** 素材库文件名的长度上限。再长的提示词截断即可，资产备注里存着全文 */
const NAME_MAX_LENGTH = 40

const GenerateVideoInput = z.object({
  prompt: z
    .string()
    .optional()
    .describe(
      '视频提示词。除续跑和样片转正片外必填。' +
        '写画面和运动：主体在做什么、镜头怎么动、光线氛围、风格。'
    ),
  reference_images: z
    .array(
      z.union([
        z.string(),
        z.object({
          path: z.string().describe('图片。本地绝对路径或公网直链。视频中转接口不收 data URI。'),
          role: z
            .enum(['first_frame', 'last_frame', 'reference', 'keyframe'])
            .describe(
              'first_frame 当首帧（视频从这张图开始动）、last_frame 当尾帧（视频停在这张图）、' +
                'reference 当风格/主体参考，keyframe 是可灵 4.0 的中间帧'
            )
        })
      ])
    )
    .optional()
    .describe(
      '参考图。每一项要么是一个字符串（按首帧处理），要么是 `{ path, role }`。' +
        '路径收**本地绝对路径**（godot_screenshot 存下的截图路径直接可用）、' +
        'http(s) 直链。Muse Video 2 支持 JPG/PNG/WEBP，最多 20 张参考图。中转接口的可灵 4.5 只收 JPG/PNG，最多 9 张参考图。' +
        '**首尾帧**：给一张 first_frame 加一张 last_frame，视频就从前者过渡到后者；' +
        '首帧、尾帧各最多一张，只有部分中转型号允许单独给尾帧。' +
        '**同一张图选不同的 role 出来的东西完全不同**，不确定就问用户。'
    ),
  reference_videos: z
    .array(z.string())
    .optional()
    .describe(
      '运镜、动作、节奏参考，或编辑/续写。Muse Video 2 最多 5 个视频，合计 ≤30 秒，输入时长也计费。' +
        '收本地绝对路径或公网直链。方舟 Seedance 2.x 还收 `asset://` 素材 ID。' +
        '**本地文件会先传到用户配的对象存储换成链接**；没配对象存储时会报错并说明怎么引导用户去配。' +
        '格式 mp4 / mov（H.264 / H.265）；Seedance 2.0 单个 2–15 秒、最多 3 个、合计 ≤15 秒，' +
        '2.5 单个 2–30 秒、最多 10 个、合计 ≤30 秒；单个 ≤200MB。'
    ),
  reference_audios: z
    .array(z.string())
    .optional()
    .describe(
      '参考音频用 WAV/MP3 本地绝对路径或公网直链。Muse Video 2 最多 5 条，每条使用前 30 秒。' +
        '方舟还收 asset:// 或 data URI，单个 ≤15MB。Seedance 2.0 不能只给音频。'
    ),
  reference_documents: z
    .array(z.string())
    .optional()
    .describe(
      'PDF 分镜或脚本的本地绝对路径或公网直链。Muse Video 2 用 @File1 等指代，万相 3.0 只允许一个 PDF 或一条网页链接。'
    ),
  reference_link: z.string().optional().describe('万相 3.0 参考网页的公开 HTTP(S) 地址。'),
  video_mode: z
    .enum(['edit', 'extend'])
    .optional()
    .describe(
      '编辑或混音用 edit，续写用 extend。提供 reference_videos，Grok 可用 source_job_id。可灵 4.0 编辑时第一段为源视频。普通生成不填。'
    ),
  source_job_id: z
    .string()
    .optional()
    .describe('Grok 混音或续写的原视频任务号，优先原样使用 job_id。新任务另付费。'),
  keep_original_sound: z
    .boolean()
    .optional()
    .describe('可灵 Omni、4.0 的视频原声开关。HappyHorse 编辑时 true 保留原声，false 自动生成。'),
  shots: z
    .array(z.object({ prompt: z.string().min(1), duration: z.number().int().min(1) }))
    .min(1)
    .max(6)
    .optional()
    .describe('中转可灵 v3、v3 Omni 自定义分镜。按顺序写每个镜头的提示词和秒数，总时长 3–15 秒。'),
  subjects: z
    .array(
      z.object({ name: z.string().min(1), images: z.array(z.number().int().min(1)).min(1).max(3) })
    )
    .min(1)
    .max(7)
    .optional()
    .describe(
      'viduq3 主体分组。每个主体填写名称和 1–3 个 reference 图片序号，从 1 开始，覆盖所有参考图。'
    ),
  duration: z
    .number()
    .int()
    .min(-1)
    .max(60)
    .optional()
    .describe(
      '时长（整数秒），按型号选择。部分中转型号支持 -1 自动时长，可能按上限预扣费用。编辑跟随源视频时省略。'
    ),
  resolution: z
    .enum(['360p', '480p', '512p', '540p', '720p', '768p', '1080p', '2k', '4k'])
    .optional()
    .describe(
      '分辨率按型号选择，高档可能更贵。可灵 4.5 的 480p 是样片，Seedance 2.5 样片需另填 draft。'
    ),
  ratio: z
    .enum([
      'adaptive',
      '21:9',
      '16:9',
      '4:3',
      '1:1',
      '3:4',
      '9:16',
      '3:2',
      '2:3',
      '5:4',
      '4:5',
      '9:21'
    ])
    .optional()
    .describe('画面比例。adaptive 自动适配。首帧或编辑模式通常跟随输入，省略比例。'),
  audio: z.boolean().optional().describe('在支持声音开关的型号上生成有声视频或静音视频。'),
  seed: z.number().int().optional().describe('随机种子。Muse Video 2 和可灵不支持。'),
  draft: z
    .boolean()
    .optional()
    .describe('仅中转 seedance-2-5。true 生成 480p 样片，正片需用户另行确认。'),
  model: z
    .string()
    .optional()
    .describe('指定模型或“服务商ID:模型ID”。同名时使用已配置的来源 ID，不填使用用户绑定的模型。'),
  name: z.string().optional().describe('存进素材库时的文件名。不填从提示词里取'),
  resume_job_id: z
    .string()
    .optional()
    .describe(
      '**接着取一个已经提交过的任务**，而不是重新生成。上一次失败的报错里带着这个号就用它 ——' +
        '视频按秒计费，提交那一刻钱就扣了，重新提交是再付一次全款。' +
        '给了这个参数时，其余生成参数全部忽略。'
    ),
  draft_id: z
    .string()
    .optional()
    .describe(
      '把可灵 4.5 或中转 Seedance 2.5 样片转成正片。填原样片的 draft_id，可带 name，默认 1080p，Seedance 也可指定 resolution 为 4k。' +
        '正片另付费，用户确认样片并同意付费后才转。'
    )
})

type ReferenceImageArg = string | { path: string; role: VideoImageRole }
interface NormalizedImage {
  path: string
  role: VideoImageRole
}

/** 字符串形式按首帧处理 —— 与厂商文档的缺省一致 */
function normalizeImages(items: ReferenceImageArg[]): NormalizedImage[] {
  return items.map((item) =>
    typeof item === 'string'
      ? { path: item, role: 'first_frame' }
      : { path: item.path, role: item.role }
  )
}

/**
 * 首帧、尾帧各最多一张，尾帧不能单独给。
 * 这三条两家都是硬规则，早一步在这里拦，比等几十秒后厂商报回来强。
 * 返回 undefined 表示没问题，否则是要报给模型的原因。
 */
export function checkImageRoles(items: ReferenceImageArg[]): string | undefined {
  const images = normalizeImages(items)
  const firsts = images.filter((image) => image.role === 'first_frame').length
  const lasts = images.filter((image) => image.role === 'last_frame').length
  if (firsts > 1)
    return `首帧只能给一张，现在给了 ${firsts} 张。多出来的图请改成 reference 或去掉。`
  if (lasts > 1) return `尾帧只能给一张，现在给了 ${lasts} 张。`
  if (lasts === 1 && firsts === 0) {
    return '只给了尾帧没给首帧。首尾帧要成对：再给一张 first_frame，或把这张改成 first_frame。'
  }
  return undefined
}

/** 方舟和 Muse Video 2 参考视频只认这两种容器 */
const REFERENCE_VIDEO_EXTS = ['.mp4', '.mov']

/** 方舟：单个参考视频不超过 200MB */
const REFERENCE_VIDEO_MAX_BYTES = 200 * 1024 * 1024

/** 已经是厂商能直接拉的形式：公网直链或方舟素材库的 asset:// ID */
function isLinkedVideo(value: string): boolean {
  return /^https?:\/\//i.test(value) || /^asset:\/\//i.test(value)
}

/** 只对本地文件限制扩展名，带签名的对象链接可能没有后缀。 */
export function relaySourceProblem(
  paths: string[],
  extensions: string[],
  label: string
): string | undefined {
  for (const path of paths) {
    if (isPublicVideoUrl(path)) continue
    if (!isAbsolute(path)) {
      return `视频中转的${label}只收公网 HTTP(S) 直链或本地绝对路径，不收内网地址、data URI 和 asset://。`
    }
    if (!extensions.includes(extname(path).toLowerCase())) {
      return `视频中转的${label}只支持 ${extensions.join(' / ')}。`
    }
  }
  return undefined
}

/**
 * 本地参考视频要用、但对象存储没配时给模型的话。
 *
 * 写成「转告用户」的口吻而不是一句错误：模型拿到裸错误的第一反应是换个方案
 * 自己凑（截图当参考图），而用户要的恰恰是拿这段视频当参考 —— 缺的只是一个桶。
 */
export function objectStorageGuide(localFiles: string[], relayModel?: string): string {
  const name =
    relayModel === RELAY_KLING
      ? '中转接口的可灵 4.5'
      : relayModel === 'muse-video-2'
        ? 'Muse Video 2'
        : relayModel
  return [
    `参考素材 ${localFiles.map((item) => `「${item}」`).join('、')} 是本地文件，` +
      (relayModel ? `${name} 只收公网链接。` : '参考视频只认链接、不收 base64。') +
      '盒子可以把它传到**用户自己的对象存储**换一个链接，' +
      '但对象存储还没配好。（这一步在提交之前拦下，没有扣费。）',
    '请这样转告用户：',
    '1. 打开「偏好设置 → 对象存储」，打开「启用对象存储」；',
    '2. 选云厂商（阿里云 OSS / 腾讯云 COS / AWS S3 / Cloudflare R2 等），' +
      '填 Endpoint、Region、Bucket、AccessKey ID 和 Secret；',
    '3. 点「测试连接」，通过后保存，回来说一声就接着生成。',
    '桶必须能从公网访问，本机或内网的 MinIO 无法使用。也可以直接给公网直链。',
    ...(relayModel ? [] : ['方舟还可以使用素材库的 asset:// ID。'])
  ].join('\n')
}

/**
 * 要求链接的素材共用一次存储检查。本地文件按路径去重，返回时按原顺序替换。
 *
 * 返回 `{ problem }` 时不提交 —— 这些都是扣费之前就能发现的问题。
 * 对象存储服务动态加载：它连着 electron 和凭据库，静态引入会让工具注册表的每个测试
 * 都去碰它（与 §7 那条 appSettingsManager 的坑同一个道理）。
 */
export async function resolveReferenceLinks(
  sources: string[],
  relayModel: string | undefined,
  report: (text: string) => void,
  signal?: AbortSignal
): Promise<{ urlFor: (source: string) => string } | { problem: string; issue?: string }> {
  const local = [...new Set(sources.filter((source) => !isLinkedVideo(source)))]
  const links = new Map<string, string>()
  const urlFor = (source: string): string => links.get(source) ?? source
  if (local.length === 0) return { urlFor }

  const storage = await import('../../../services/objectStorage/objectStorageService')
  if (!(await storage.isObjectStorageReady()))
    return { problem: objectStorageGuide(local, relayModel), issue: 'storage' }
  // 链接的主机就是公开域名或 endpoint（见 mediaUrlFor），传之前就能判断 ——
  // 传完几百 MB 才说「方舟拉不到」，用户白等好几分钟
  // 套餐存储（uebox）的链接在套餐的公网域名下；配置里留着的是换过去之前那个桶的地址，不作数
  const config = await storage.readObjectStorageConfig()
  if (
    config.preset !== 'uebox' &&
    storage.isPrivateEndpoint(config.publicBaseUrl || config.endpoint)
  ) {
    return {
      issue: 'storagePrivate',
      problem:
        '对象存储是本机或内网地址，视频服务商无法从公网读取参考素材。（没有上传，也没有扣费。）' +
        '请用户在「偏好设置 → 对象存储」换成公网可访问的桶，或填一个公开访问域名。'
    }
  }

  for (const file of local) {
    const stat = await fs.stat(file).catch(() => null)
    if (!stat?.isFile() || !stat.size)
      return { problem: `参考素材读不到或为空：${file}。`, issue: 'missingFile' }
    if (
      relayModel?.toLowerCase() === RELAY_KLING ||
      (relayVideoSpec(relayModel)?.family === 'kling4' && /\.(jpe?g|png)$/i.test(file))
    ) {
      if (stat.size > 30 * 1024 * 1024)
        return { problem: `可灵单张图片不能超过 30 MB：${file}。`, issue: 'imageSize' }
      const sharp = await getSharp()
      const meta = await sharp(file)
        .metadata()
        .catch(() => null)
      if (!meta || !['jpeg', 'png'].includes(meta.format)) {
        return { problem: `无法将参考图读为 JPG 或 PNG：${file}。` }
      }
      const { width, height } = meta
      if (width < 300 || height < 300 || width / height < 0.4 || width / height > 2.5) {
        return {
          issue: 'imageSize',
          problem: `可灵要求图片宽高均至少 300 px，宽高比为 2:5 到 5:2。${file} 实际为 ${width}×${height}。`
        }
      }
    }
    if (!relayModel && stat.size > REFERENCE_VIDEO_MAX_BYTES) {
      return {
        problem:
          `参考视频 ${Math.round(stat.size / 1024 / 1024)}MB，超过方舟单个 200MB 的上限：${file}。` +
          '截短或降码率后再用。'
      }
    }
  }
  for (const file of local) {
    signal?.throwIfAborted()
    try {
      const upload = storage.uploadMediaFile(file, (note) => report(note))
      const { key } = await (signal ? untilAborted(upload, signal) : upload)
      const url = await storage.mediaUrlFor(key)
      if (!url || (relayModel && !isPublicVideoUrl(url))) {
        return {
          issue: 'storagePrivate',
          problem: '素材已上传，但未获得可用的公网链接。请检查对象存储配置。'
        }
      }
      links.set(file, url)
    } catch (error) {
      // 用户按了停止：照实往外抛，不能说成「上传失败，去测连接」
      if (signal?.aborted) throw error
      return {
        issue: 'upload',
        problem:
          `参考素材传到对象存储失败（没有扣费）：${error instanceof Error ? error.message : String(error)}。` +
          '请用户到「偏好设置 → 对象存储」点「测试连接」排查。'
      }
    }
  }
  return { urlFor }
}

/** 提交之后按了停止时补的话。套餐任务不带 `api`：停止时会请服务端取消，直连厂商不会 */
export function submittedVideoNote(token: string, api?: VideoApi): string {
  return api
    ? `视频任务 ${token} 已提交。停止等待不会取消任务，请用 resume_job_id=${token} 取回结果，不要重新提交。`
    : `套餐任务 ${token} 已经提交：停止时会请服务端取消（退不退额度以服务端为准）；` +
        `同样的请求别处还在等的话它会继续跑 —— 要结果用 resume_job_id=${token} 接着取，不要重新提交。`
}

/**
 * 等上传，但用户按停止时立刻放手。
 *
 * 上传本身不掐：同一个文件可能正被另一路（输入框里拖进来的那次）等着，
 * 让它在后台传完，下次再用直接复用。
 */
function untilAborted<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/**
 * 参考视频 / 参考音频的前置检查。返回 undefined 表示没问题。
 *
 * - 本地参考视频先看格式：方舟只收 mp4 / mov，.avi 传上去也是白传。
 *   （要不要、能不能传对象存储是异步的事，在 `resolveReferenceLinks` 里。）
 * - 首帧/首尾帧与全模态参考互斥（方舟硬规则；MiniMax 压根没有视频/音频入参）。
 */
export function checkReferenceMedia(
  images: ReferenceImageArg[],
  videos: string[],
  audios: string[]
): string | undefined {
  for (const raw of videos) {
    const video = raw.trim()
    if (isLinkedVideo(video)) continue
    if (!isAbsolute(video)) {
      return `参考视频「${video}」不是绝对路径。给完整路径、公网直链或 asset:// 素材 ID。`
    }
    if (!REFERENCE_VIDEO_EXTS.includes(extname(video).toLowerCase())) {
      return (
        `参考视频「${video}」是 ${extname(video) || '无扩展名'} 格式，方舟只收 mp4 / mov（H.264 / H.265）。` +
        '先转一下格式，比如 `ffmpeg -i 输入.avi -c:v libx264 -c:a aac 输出.mp4`，' +
        '要替用户转的话先问他。'
      )
    }
  }
  const usesFrames = normalizeImages(images).some((image) => image.role !== 'reference')
  if (usesFrames && videos.length + audios.length > 0) {
    return (
      '首帧/尾帧不能和参考视频、参考音频一起给 —— 厂商把这两种定为互斥用法。' +
      '要么去掉参考视频/音频，要么把图的 role 改成 reference，在提示词里写「以图 1 为首帧」。'
    )
  }
  return undefined
}

/**
 * 按首帧 → 尾帧 → 参考图排，发给各家的顺序固定，提示词里的图片编号也跟着它。
 */
export function orderImages(items: ReferenceImageArg[]): NormalizedImage[] {
  const rank: Record<VideoImageRole, number> = {
    first_frame: 0,
    keyframe: 1,
    last_frame: 2,
    reference: 3
  }
  return normalizeImages(items)
    .map((image, index) => ({ image, index }))
    .sort((a, b) => rank[a.image.role] - rank[b.image.role] || a.index - b.index)
    .map(({ image }) => image)
}

export interface GeneratedVideoDetails extends Record<string, unknown> {
  success: boolean
  model: string
  prompt: string
  /** 存进素材库的绝对路径。对话窗口靠它播放 */
  video_path?: string
  asset_key?: string
  /** 厂商那边的任务号。失败或超时时靠它去厂商控制台对账 */
  job_id: string
  /** 这条是样片时才有：凭它转正片 */
  draft_id?: string
  save_error?: string
}

/** 按绑定的服务商说明费用。换绑后 registry.ts 会重建工具表。 */
function videoBilling(): string {
  try {
    const settings = readSettingsSync()
    const binding = settings.roles.video
    if (binding && isPlanProvider(binding.providerId)) {
      return '**按秒 × 分辨率扣 Box Plan 的额度（参考视频的秒数也算，单价以套餐价目表为准），失败、超时退回；开始生成后取消不退**'
    }
    const provider = settings.providers.find((item) => item.id === binding?.providerId)
    const relays = settings.providers.filter((item) => item.videoApi === 'relay-video')
    if (relays.length) {
      const available = relays
        .map((item) =>
          item.models
            .filter((model) => relayVideoSpec(model.id))
            .map((model) => model.id)
            .join('、')
        )
        .filter(Boolean)
      const selected =
        provider?.videoApi === 'relay-video' ? relayVideoSpec(binding?.modelId) : undefined
      const hint = selected
        ? '。当前中转型号 ' +
          selected.id +
          ' 支持 ' +
          selected.resolutions.join('/') +
          '，时长范围 ' +
          selected.min +
          '–' +
          selected.max +
          ' 秒'
        : ''
      const cost =
        selected?.family === 'muse'
          ? 'Muse Video 2 按输出视频与所有参考视频的总秒数计费'
          : selected?.family === 'kling45' || selected?.id === SEEDANCE_DRAFT
            ? '视频中转按所选型号和分辨率计费，样片与转正片分别收费'
            : '视频中转费用以所选型号为准，输入素材、样片和正片可能分别计费'
      return '**' + cost + '**' + hint + '。已配置的中转型号有 ' + available.join('、')
    }
  } catch {
    // 配置未就绪，仍保留费用提醒。
  }
  return '**按秒 × 分辨率计费，失败也扣**'
}

/** 参考板在板内生成时用的接缝 */
interface VideoToolHooks {
  onSubmitted?: (token: string) => void
  /** 服务商报的状态原文 */
  onProgress?: (note: string) => void
  /**
   * 主进程已经核对过访问范围的文件。只由参考板按板内编号解析后填，
   * 不收工具参数里的路径，也不收界面传来的路径。
   */
  checked?: ReadonlySet<string>
}

export function createGenerateVideoTool({
  onSubmitted,
  onProgress,
  checked
}: VideoToolHooks = {}): UnrealAgentTool<GeneratedVideoDetails> {
  return defineTool<typeof GenerateVideoInput, GeneratedVideoDetails>({
    name: 'generate_video',
    namespace: 'aigc',
    risk: 'mutating',
    description: `用 AI 生成一段视频，存进素材库并在对话窗口里可播放。

【非常贵，而且很慢】一次三到十五分钟，${videoBilling()}。
调用前先确认用户真的要视频；参数拿不准就问，不要靠多试几次去凑。
一次只出一条，看过之后再决定要不要重来。

【它出的不是引擎渲染】出来的是模型重新生成的一段画面，里面没有一样东西
对应工程里的资产。用户说「录一段游戏画面」「渲染序列帧」「Movie Maker」时
要的是引擎渲染 —— 那是 Godot 的 Movie Maker 模式（命令行参数 \`--write-movie\`），
不要拿 AI 视频顶上。说得两边都通就先问一句。

【什么时候用】：概念片、氛围片、分镜演示、给客户看的动态效果参考。

【拿白盒截图当参考图】和生图一样：\`godot_screenshot\` 拍一张场景
→ 把截图路径填进 \`reference_images\`。视频中转需要将本地素材上传到对象存储，
仅在用户同意使用该素材生成视频时传入。

每张图的 \`role\` 决定它是首帧、中间帧、尾帧还是风格参考：
first_frame 是「视频从这一帧开始动」，last_frame 是「视频停在这一帧」，
reference 是「照着这个风格/主体重新画」。不确定就问用户，别替他选。

【首尾帧】用户说「从 A 变到 B」「A 过渡到 B」「镜头从这里推到那里」这类话时，
拍两张（或拿他给的两张）：\`[{ path: A, role: 'first_frame' }, { path: B, role: 'last_frame' }]\`。
首帧、尾帧各只能一张。HappyWan 和可灵 4.0 标准版允许只给尾帧。

【参考视频 / 参考音频】方舟 Seedance 2.x 支持「全模态参考」：参考图（role=reference）
+ \`reference_videos\` + \`reference_audios\` 一起给，用来参考运镜、动作、配乐，或编辑/延长一段视频。
- 方舟的参考视频只认链接（公网直链或 asset:// 素材 ID），不收 base64。用户给的是**本地视频**时
  直接把路径填进 \`reference_videos\`：配了对象存储，工具会自动传上去换成链接；
  **没配时工具会在扣费之前拦下**，并告诉你怎么引导用户到「偏好设置 → 对象存储」去配 ——
  照那段话转告用户，等他配好再调一次。别自作主张退回「截几帧当参考图」，那条路要用户点头。
- 只收 mp4 / mov。用户给的是 .avi / .mkv 等，先让他转格式（或经他同意你用 ffmpeg 转）。
- 方舟的首帧/首尾帧与全模态参考互斥，带参考视频/音频/参考图时不能同时用首尾帧。

【Muse Video 2 视频中转】model 填 muse-video-2，720p、4–30 秒，默认 10 秒有声，输出与输入视频均按秒计费。
首尾帧可与参考图、视频、音频、PDF 混用。带首尾帧或 PDF 时合计最多 10 个附件，不能用 5:4 或 4:5。
按各类数组顺序用 @Image1（只计 role=reference）、@Video1、@Audio1、@File1 指代。
编辑或续写时填 video_mode=edit 或 extend，并用 reference_videos 传入源视频。普通生成省略 video_mode。
只收公网 HTTP(S) 链接，本地素材由工具通过用户配置的对象存储上传，不收 data URI 或 asset://。

【可灵 4.5 视频中转】型号 kling-4.5-preview 与官方直连同名。按用户选择的来源调用，服务商 ID 从当前配置中取。
默认 5 秒 1080p，支持 3–45 秒。可纯文本、用首帧加可选尾帧（比例跟随首帧），或给 1–9 张 role=reference
的图片，按顺序用 @image_1、@image_2 等指代，不能和首尾帧混用。只收公网 JPG/PNG，每张 ≤30 MB，
宽高均 ≥300 px，比例 2:5 到 5:2，本地图片用对象存储。不传视频、音频、PDF、audio、seed 或 video_mode。

【用哪个模型】不填 model 就用用户绑定的那个。手动选择请填写完整型号，同名时用服务商 ID 和型号。
中转型号的参考方式和费用不同。Seedance 2.5/2.6、HappyWan、万相 3.0 可以编辑和续写。万相 3.0 在提示词中写明意图。
可灵 v3 动作控制给一张外观图和一段视频，时长由视频决定。Vidu Q3 主体参考用 subjects。Grok 混音和续写会创建新任务，取回旧结果用 resume_job_id。

【样片模式】可灵 4.5 使用 480p，中转 seedance-2-5 要显式填 draft=true。结果包含 draft_id。
用户看过样片、要求转正片后再填 draft_id，默认 1080p，Seedance 2.5 可选 4k，按所选档位另付费。
**要不要转正片由用户决定**，不要样片一出来就自己去转。

【出完先看一眼】你自己不会自动看到这段视频。想知道它长什么样，
把返回值里的 \`video_path\` 交给 \`analyze_video\` —— 它会让用户配的视频模型看完讲给你听。
用户问「效果怎么样」「有没有问题」时就该走这一步，别拿参数当画面转述。
（没配视频模型时那个工具会明确报错，那时就如实说你没看过。）

【好不好看不是你说了算 —— 也不是你能花钱去改的】
看过一眼也不代表你能替用户判断构图和节奏。**一次调用只生成一条。**

用户说「不太行」但没说怎么改时 → **调 \`ask_user\`** 给选项
（换提示词重来 / 改时长或分辨率 / 换模型 / 就这样），而不是自己猜一个再烧一次钱。
视频按秒计费，一次重做就是一次真实账单。

【出完之后】视频存在素材库的 AIGC/视频 下，返回值里有绝对路径，
用户可以直接在对话窗口里播放。你没看过这段视频之前**不要评价画面内容** ——
要评价就先调 \`analyze_video\`。`,
    input: GenerateVideoInput,
    tracksSubmission: true,
    execute: async (args, ctx) => {
      // 续跑：跳过提交，直接去取那个已经付过钱的任务
      const resumeToken = String(args.resume_job_id ?? '').trim()
      if (resumeToken) {
        ctx.report({ text: `正在取回任务 ${resumeToken} 的结果（不重新提交、不再扣费）…` })
        const resumed = await resumeVideo({
          jobId: resumeToken,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
          onProgress: (note) => {
            onProgress?.(note)
            ctx.report({ text: `任务状态：${note}` })
          }
        }).catch((error: unknown) => {
          throw new Error(describeVideoFailure(error, '续跑'), { cause: error })
        })
        return await saveAndReport(resumed, '续跑（本次未重新扣费）', args)
      }

      // 用户按停止时，外层的中止处理比生成那边的错误先返回：任务号只能靠中止说明带出去
      let accepted = false
      const noteSubmitted = (token: string, api?: VideoApi): void => {
        accepted = true
        onSubmitted?.(token)
        ctx.setAbortNote?.(() => submittedVideoNote(token, api))
      }

      // 样片转正片：不读参考素材，令牌里带着厂商和型号
      const draftToken = String(args.draft_id ?? '').trim()
      if (draftToken) {
        const draft = decodeVideoDraft(draftToken)
        if (!draft) {
          return {
            isError: true,
            text: `draft_id「${draftToken}」格式不对，应该是生成样片时返回的那一串原样。`
          }
        }
        const extras = [
          args.reference_images?.length && 'reference_images',
          args.reference_videos?.length && 'reference_videos',
          args.reference_audios?.length && 'reference_audios',
          args.reference_documents?.length && 'reference_documents',
          args.reference_link !== undefined && 'reference_link',
          args.source_job_id !== undefined && 'source_job_id',
          args.keep_original_sound !== undefined && 'keep_original_sound',
          args.draft !== undefined && 'draft',
          args.shots && 'shots',
          args.subjects && 'subjects',
          args.video_mode && 'video_mode',
          args.model && 'model',
          args.resume_job_id && 'resume_job_id'
        ].filter(Boolean)
        if (extras.length > 0) {
          return {
            isError: true,
            text: `转正片不收 ${extras.join('、')}（没有提交，也没有扣费）。`
          }
        }
        const settings = await readSettings()
        const provider = settings.providers.find((item) => item.id === draft.providerId)
        const label = `${provider?.displayName ?? draft.providerId}:${draft.modelId}`
        const output = args.resolution ?? '1080p'
        ctx.report({ text: `正在用 ${label} 把样片转成 ${output} 正片，通常要几分钟…` })
        ctx.markSubmission?.(true)
        const generated = await generateVideo({
          prompt: String(args.prompt ?? ''),
          draftId: draft.id,
          providerId: draft.providerId,
          modelId: draft.modelId,
          onSubmitted: noteSubmitted,
          ...(args.duration !== undefined ? { duration: args.duration } : {}),
          ...(args.resolution ? { resolution: args.resolution } : {}),
          ...(args.ratio ? { ratio: args.ratio } : {}),
          ...(args.audio !== undefined ? { audio: args.audio } : {}),
          ...(typeof args.seed === 'number' ? { seed: args.seed } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
          onProgress: (note) => ctx.report({ text: `正片生成中：${note}` })
        }).catch((error: unknown) => {
          if (!accepted && failedBeforeSubmit(error)) ctx.markSubmission?.(false)
          throw new Error(describeVideoFailure(error, label), { cause: error })
        })
        return await saveAndReport(generated, label, {
          name: args.name ?? `${output}-${draft.id}`
        })
      }

      /*
       * `prompt` 在 schema 上是 optional，只有这里才真的必填 ——
       * 续跑那条路压根没有提示词，写成 schema 必填会让续跑连参数校验都过不去。
       */
      if (!String(args.prompt ?? '').trim()) {
        return {
          isError: true,
          text: '生成视频必须给一句提示词（prompt）。续跑请用 resume_job_id。'
        }
      }

      const settings = await readSettings()
      const available = listVideoModels(settings)
      const chosen = args.model
        ? pickVideoModel(available, args.model, settings.roles.video?.providerId)
        : undefined
      if (args.model && !chosen) {
        return { isError: true, text: describeMissingVideoModel(available, args.model) }
      }

      const binding = chosen ?? settings.roles.video
      const provider = settings.providers.find((item) => item.id === binding?.providerId)
      const relayModel = provider?.videoApi === 'relay-video' ? binding?.modelId : undefined
      const modelLabel = describeBoundVideoModel(settings, chosen)
      const roleProblem = relayModel ? undefined : checkImageRoles(args.reference_images ?? [])
      if (roleProblem) return { isError: true, text: roleProblem, issue: 'rejected' }
      const orderedImages = orderImages(args.reference_images ?? [])
      const imagePaths = orderedImages.map((item) => item.path.trim())
      const videoPaths = (args.reference_videos ?? []).map((path) => path.trim())
      const audioPaths = (args.reference_audios ?? []).map((path) => path.trim())
      const documents = (args.reference_documents ?? []).map((path) => path.trim())
      const options = {
        prompt: String(args.prompt),
        ...(args.reference_link !== undefined ? { referenceLink: args.reference_link.trim() } : {}),
        ...(args.source_job_id !== undefined ? { sourceJobId: args.source_job_id.trim() } : {}),
        ...(args.keep_original_sound !== undefined
          ? { keepOriginalSound: args.keep_original_sound }
          : {}),
        ...(args.shots ? { shots: args.shots } : {}),
        ...(args.subjects ? { subjects: args.subjects } : {}),
        ...(args.draft !== undefined ? { draft: args.draft } : {}),
        ...(args.video_mode ? { videoMode: args.video_mode } : {}),
        ...(args.duration !== undefined ? { duration: args.duration } : {}),
        ...(args.resolution ? { resolution: args.resolution } : {}),
        ...(args.ratio ? { ratio: args.ratio } : {}),
        ...(args.audio !== undefined ? { audio: args.audio } : {}),
        ...(typeof args.seed === 'number' ? { seed: args.seed } : {})
      }
      if (relayModel) {
        const problem =
          relayVideoProblem({
            ...options,
            providerId: binding?.providerId,
            modelId: relayModel,
            images: orderedImages.map((item) => ({ url: item.path, role: item.role })),
            videos: videoPaths,
            audios: audioPaths,
            documents
          }) ||
          relaySourceProblem(imagePaths, relayImageExtensions(relayModel), '图片') ||
          relaySourceProblem(videoPaths, REFERENCE_VIDEO_EXTS, '视频') ||
          relaySourceProblem(
            audioPaths,
            relayModel.toLowerCase() === 'viduq4-preview' ? ['.mp3'] : ['.mp3', '.wav'],
            '音频'
          ) ||
          relaySourceProblem(documents, ['.pdf'], '文档')
        if (problem) return { isError: true, text: problem, issue: 'rejected' }
      } else {
        const option = relayOnlyOption({
          ...options,
          documents,
          images: orderedImages.map((item) => ({ url: item.path, role: item.role }))
        })
        if (option)
          return {
            isError: true,
            issue: 'rejected',
            text: `当前协议不支持 ${option}，请使用支持该参数的视频中转型号。`
          }
        const problem = checkReferenceMedia(orderedImages, videoPaths, audioPaths)
        if (problem) return { isError: true, text: problem, issue: 'rejected' }
        if (
          (videoPaths.length || audioPaths.length) &&
          provider &&
          !supportsReferenceMedia(provider.videoApi)
        ) {
          return {
            isError: true,
            issue: 'rejected',
            text: `${modelLabel} 只收图片，不收参考视频/参考音频（没有上传，也没有扣费）。请用 Seedance 或 Muse Video 2。`
          }
        }
      }

      // 整批校验后才读取或上传第一份素材。
      for (const file of new Set([...imagePaths, ...videoPaths, ...audioPaths, ...documents])) {
        if (!isAbsolute(file)) continue
        const { assertInAccessScope } = await import('../builtin/accessScope')
        const blocked = assertPathAllowed(file)
        if (blocked) return { isError: true, text: blocked }
        if (checked?.has(file)) continue
        const denied = await assertInAccessScope(file)
        if (!denied) continue
        if (imagePaths.includes(file)) {
          const { isSessionAttachment } = await import('../../core/promptAttachments')
          const { getCurrentSessionId } = await import('../../core/projectTargetContext')
          if (await isSessionAttachment(getCurrentSessionId(), file)) continue
        }
        return { isError: true, text: denied }
      }
      // 其余协议保留原来的内联图片、音频处理。视频中转素材不转 base64。
      const references = relayModel
        ? imagePaths
        : await loadReferenceImages(imagePaths, VIDEO_REFERENCE_BUDGET)
      const audios: string[] = []
      for (const path of audioPaths) audios.push(relayModel ? path : await loadReferenceAudio(path))
      const resolved = await resolveReferenceLinks(
        relayModel ? [...imagePaths, ...videoPaths, ...audioPaths, ...documents] : videoPaths,
        relayModel,
        (text) => ctx.report({ text }),
        ctx.signal
      )
      if ('problem' in resolved)
        return { isError: true, text: resolved.problem, issue: resolved.issue ?? 'rejected' }
      const { urlFor } = resolved
      const specs = [
        args.duration === -1 ? '自动时长' : args.duration ? `${args.duration} 秒` : '',
        args.resolution
      ].filter(Boolean)
      ctx.report({
        text:
          `正在用 ${modelLabel} 生成视频，通常要几分钟…` +
          (specs.length ? `（${specs.join('，')}）` : '')
      })

      const images = references.map((path, index) => ({
        url: urlFor(path),
        role: orderedImages[index].role
      }))
      ctx.markSubmission?.(true)
      const generated = await generateVideo({
        ...options,
        // 上传期间切换默认绑定也不能把素材发给另一家服务商。
        ...(binding ? { providerId: binding.providerId, modelId: binding.modelId } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(videoPaths.length ? { videos: videoPaths.map(urlFor) } : {}),
        ...(audios.length ? { audios: audios.map(urlFor) } : {}),
        ...(documents.length ? { documents: documents.map(urlFor) } : {}),
        ...(ctx.signal ? { signal: ctx.signal } : {}),
        onProgress: (note) => {
          onProgress?.(note)
          ctx.report({ text: `视频生成中：${note}` })
        },
        onSubmitted: noteSubmitted
      }).catch((error: unknown) => {
        if (!accepted && failedBeforeSubmit(error)) ctx.markSubmission?.(false)
        throw new Error(describeVideoFailure(error, modelLabel), { cause: error })
      })

      return await saveAndReport(generated, modelLabel, args)
    }
  })
}

/**
 * 把一次生成的产物落盘并汇报。**正常生成和续跑共用这一段。**
 *
 * 地址有时效，而且短：方舟 24 小时、MiniMax 旧版 9 小时。拿到就立刻落盘 ——
 * 存这一步失败**不算整次失败**，钱已经花了，至少要把那个还能用几小时的地址交出去。
 */
async function saveAndReport(
  generated: GeneratedVideo,
  modelLabel: string,
  args: { name?: string; prompt?: string }
): Promise<{ text: string; details: GeneratedVideoDetails }> {
  const prompt = String(args.prompt ?? '').trim()
  const saved = await downloadAndSaveAIGCAsset(generated.url, 'video', {
    suggestedName: baseNameOf(args.name, prompt),
    defaultExt: '.mp4',
    // 视频文件大，下载给足时间；一段 1080p 十几秒的片子几十兆很常见
    timeout: 300_000,
    prompt
  })

  const token = encodeVideoJob(generated.job)
  const lines = [`用 ${modelLabel} 完成（任务号 ${token}）。`]
  if (saved.success && saved.localPath) {
    lines.push(`已存进素材库 AIGC/视频：${saved.localPath}`)
    lines.push('用户可以直接在对话窗口里播放。')
  } else {
    lines.push(
      `没能存进素材库（${saved.error || '原因未知'}）。` +
        `厂商那边的临时地址是 ${generated.url} —— **几小时后失效**，请用户尽快另存。`
    )
  }
  if (generated.usage !== null) lines.push(`本次用量：${generated.usage}`)
  // 任务号也说给用户听：万一后续存盘/网络又出问题，他手上得有这个号
  lines.push(`任务号 ${token} —— 万一后续出问题，用它可以直接取回结果，不用重新生成。`)
  if (generated.draft) {
    const target =
      decodeVideoDraft(generated.draft.token)?.modelId === SEEDANCE_DRAFT ? '1080p 或 4k' : '1080p'
    const until = generated.draft.expiresAt
      ? `，${new Date(generated.draft.expiresAt).toLocaleString('zh-CN', { hour12: false })} 前有效`
      : ''
    lines.push(
      `这是 480p 样片。用户确认效果后，可以用 draft_id=${generated.draft.token} 转 ${target} 正片` +
        `（按所选档位另付一次${until}）。`
    )
  }
  if (saved.success && saved.localPath) {
    lines.push(
      `你还没看过这段视频。要说画面就先调 analyze_video（video_path=${saved.localPath}）；` +
        '没调之前不要描述里面有什么。'
    )
  }

  return {
    text: lines.join('\n'),
    details: {
      success: true,
      model: modelLabel,
      prompt,
      job_id: token,
      ...(generated.draft ? { draft_id: generated.draft.token } : {}),
      ...(saved.localPath ? { video_path: saved.localPath } : {}),
      ...(saved.assetKey ? { asset_key: saved.assetKey } : {}),
      ...(saved.error ? { save_error: saved.error } : {})
    }
  }
}

/**
 * 这次到底用的是哪个模型。
 *
 * 与生图同理：用户绑的是哪个只有他自己知道，而视频这边模型之间的差距（价格、
 * 时长上限、有没有声音）比生图大得多，「这段片子是谁生成的」是他判断值不值的依据。
 */
function describeBoundVideoModel(settings: AiProviderSettings, chosen?: { label: string }): string {
  if (chosen) return chosen.label
  const binding = settings.roles.video
  if (!binding) return '绑定的视频模型'
  const provider = settings.providers.find((item) => item.id === binding.providerId)
  return provider ? `${provider.displayName}:${binding.modelId}` : binding.modelId
}

/**
 * 失败时补上「够不够排查」。
 *
 * 视频这一类的失败尤其要说清**钱扣没扣** —— 提交成功之后的任何失败（内容审核
 * 不过、超时、存盘失败）额度都已经扣掉了，而模型默认会建议「再试一次」。
 * 不点破这一点，一次失败会变成三次扣费。
 */
function describeVideoFailure(error: unknown, modelLabel: string): string {
  const raw = error instanceof Error ? error.message : String(error)
  const parts = [raw]

  if (/任务失败|超过 \d+ 分钟/.test(raw)) {
    parts.push(
      '注意：任务已经提交出去了，**额度多半已经扣掉**。' +
        '不要直接重试 —— 先把原因告诉用户，由他决定要不要再花一次钱。'
    )
  }
  if (/没有指定视频接口形状|还没有配置|尚未配置/.test(raw)) {
    parts.push(`当前用的是 ${modelLabel}。这是配置问题，不是提示词问题，重试没有意义。`)
  }
  return parts.join('\n')
}

/** 文件名：用户给了就用，否则从提示词头部截一段 */
function baseNameOf(name: string | undefined, prompt: string): string {
  const explicit = String(name ?? '').trim()
  if (explicit) return explicit.slice(0, NAME_MAX_LENGTH)
  return prompt.trim().slice(0, NAME_MAX_LENGTH) || 'video'
}
