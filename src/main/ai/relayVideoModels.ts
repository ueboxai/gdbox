import type { VideoRatio, VideoResolution } from './video'

// 只用来识别用户中转站返回的型号。不向内置目录添加来源或推断账户权限。
// 参数来源 https://docs.toapis.cn/docs/zh/api-reference/videos 各型号的生成页。
type Family =
  | 'muse'
  | 'kling45'
  | 'veo'
  | 'veoOfficial'
  | 'omni'
  | 'omniVip'
  | 'omniOfficial'
  | 'doubao'
  | 'seedance'
  | 'seedanceExt'
  | 'happywan'
  | 'happyhorse'
  | 'wan3'
  | 'wan26'
  | 'kling'
  | 'klingTurbo'
  | 'klingOmni'
  | 'kling4'
  | 'hailuo'
  | 'h3'
  | 'vidu'
  | 'viduAli'
  | 'vidu4'
  | 'grok'
  | 'grok15'
  | 'magi'
  | 'pixverse'

interface Inputs {
  frames?: 'first' | 'pair' | 'either' | 'keyframes'
  refs?: number
  videos?: number
  audios?: number
  audio?: boolean
  seed?: boolean
  edit?: boolean
  extend?: boolean
  ratios?: readonly VideoRatio[]
}

export interface RelayVideoModel extends Inputs {
  id: string
  family: Family
  min: number
  max: number
  resolutions: readonly VideoResolution[]
}

function models(
  ids: string,
  family: Family,
  min: number,
  max: number,
  resolutions: readonly VideoResolution[],
  inputs: Inputs
): RelayVideoModel[] {
  return ids.split(' ').map((id) => ({ id, family, min, max, resolutions, ...inputs }))
}

const wide = ['16:9', '9:16'] as const
const square = [...wide, '1:1'] as const
const standard = [...square, '4:3', '3:4'] as const
const cinema = [...standard, '21:9'] as const
const adaptive = [...cinema, 'adaptive'] as const
const portrait = [...standard, '3:2', '2:3'] as const
const hd = ['720p', '1080p'] as const
const sd = ['480p', '720p'] as const
const full = ['480p', ...hd] as const
const ultra = [...hd, '4k'] as const
const seed = {
  frames: 'pair',
  refs: 9,
  videos: 3,
  audios: 3,
  audio: true,
  seed: true,
  ratios: adaptive
} as const
const seedPro = { ...seed, refs: 30, videos: 10, audios: 10, edit: true, extend: true }
const seedFlash = { ...seedPro, refs: 10, videos: 5, audios: 5 }
const seedExtFlash = { refs: 10, videos: 5, audios: 5, ratios: cinema } as const
const wan = {
  frames: 'either',
  refs: 50,
  videos: 10,
  audios: 10,
  audio: true,
  edit: true,
  extend: true,
  ratios: adaptive
} as const
const wan26 = {
  frames: 'first',
  videos: 3,
  audios: 1,
  audio: true,
  seed: true,
  ratios: standard
} as const
const kling = { frames: 'pair', ratios: square, audio: true } as const
const kling4 = { refs: 10, videos: 6, edit: true, ratios: [...square, '21:9', 'adaptive'] } as const
const h3 = { frames: 'pair', refs: 9, videos: 3, audios: 3, ratios: adaptive } as const
const vidu = { audio: true, seed: true, ratios: standard } as const
const viduAli = { refs: 7, videos: 1, audios: 1, seed: true, audio: true }
const omni = { frames: 'pair', refs: 5, ratios: wide } as const
const omniOfficial = {
  frames: 'first',
  refs: 10,
  videos: 3,
  edit: true,
  extend: true,
  ratios: wide
} as const
const veo = { frames: 'pair', refs: 3, ratios: wide } as const

export const RELAY_KLING = 'kling-4.5-preview'
export const SEEDANCE_DRAFT = 'seedance-2-5'

// 上下界只表达范围。离散时长、素材互斥和档位限制由 relayVideoProblem 检查。
export const RELAY_VIDEO_MODELS: readonly RelayVideoModel[] = [
  ...models('muse-video-2', 'muse', 4, 30, ['720p'], {
    ...seedPro,
    refs: 20,
    videos: 5,
    audios: 5,
    seed: false,
    ratios: [...adaptive, '3:2', '2:3', '5:4', '4:5']
  }),
  ...models(RELAY_KLING, 'kling45', 3, 45, ['480p', '1080p'], {
    frames: 'pair',
    refs: 9,
    ratios: adaptive
  }),
  ...models('veo3.1-fast', 'veo', 8, 8, ['720p'], veo),
  ...models('veo3.1-lite', 'veo', 8, 8, hd, veo),
  ...models('Veo3.1-quality-official Veo3.1-fast-official', 'veoOfficial', 4, 8, ultra, {
    ...veo,
    seed: true,
    audio: true
  }),
  ...models('Veo3.1-lite-official', 'veoOfficial', 4, 8, hd, { ...veo, seed: true, audio: true }),
  ...models('gemini-omni-1.1-flash-preview', 'omni', 10, 10, hd, omni),
  ...models('gemini-omni-1.2-flash-preview', 'omni', 4, 15, ['720p'], omni),
  ...models('gemini-omni-1.1-flash-preview-vip', 'omniVip', 4, 10, ['360p', ...ultra], {
    frames: 'first',
    refs: 3,
    videos: 1,
    ratios: wide
  }),
  ...models('gemini-omni-flash-preview-official', 'omniOfficial', 3, 10, ['720p'], omniOfficial),
  ...models(
    'gemini-omni-1.1-flash-preview-official',
    'omniOfficial',
    3,
    10,
    ['360p', ...ultra],
    omniOfficial
  ),
  ...models('doubao-seedance-1-0-pro-quality', 'doubao', 2, 12, full, {
    frames: 'pair',
    refs: 1,
    ratios: cinema,
    seed: true
  }),
  ...models('doubao-seedance-1-5-pro', 'doubao', 4, 12, full, {
    frames: 'pair',
    ratios: cinema,
    seed: true,
    audio: true
  }),
  ...models('seedance-2', 'seedance', 4, 15, [...full, '4k'], seed),
  ...models('seedance-2-fast seedance-2-mini', 'seedance', 4, 15, sd, seed),
  ...models(SEEDANCE_DRAFT, 'seedance', 4, 30, [...full, '4k'], seedPro),
  ...models('seedance-2-5-flash', 'seedance', 4, 30, sd, seedFlash),
  ...models('seedance-2-6', 'seedance', 4, 30, ultra, seedPro),
  ...models('seedance-2-6-flash', 'seedance', 4, 30, full, seedFlash),
  ...models('seedance-2-ext', 'seedanceExt', 4, 15, ['720p'], { refs: 9, ratios: cinema }),
  ...models('seedance-2.5-ext', 'seedanceExt', 4, 30, ['720p'], {
    refs: 30,
    videos: 10,
    audios: 10,
    ratios: standard
  }),
  // 这三个没有单独的文档页：分辨率、时长、比例取自站点 /api/pricing 的 param_schema，
  // 素材数量按同系列非 ext 型号，字段写法按 seedance-2.5-ext 的文档。
  // 2.6-ext 标了首尾帧，但没写怎么传，先不开放。
  ...models('seedance-2.5-flash-ext', 'seedanceExt', 4, 30, sd, seedExtFlash),
  ...models('seedance-2.6-ext', 'seedanceExt', 4, 30, ultra, {
    refs: 30,
    videos: 10,
    audios: 10,
    ratios: cinema
  }),
  ...models('seedance-2.6-flash-ext', 'seedanceExt', 4, 30, full, seedExtFlash),
  ...models('happywan', 'happywan', 2, 45, full, wan),
  ...models('happywan-prime', 'happywan', 2, 45, [...full, '4k'], wan),
  ...models('happyhorse-1.1 happyhorse-1.0', 'happyhorse', 3, 15, hd, {
    frames: 'first',
    refs: 9,
    videos: 1,
    edit: true,
    seed: true,
    ratios: [...cinema, '4:5', '5:4', '9:21']
  }),
  ...models('wan3.0-video wan3.0-video-prime', 'wan3', 2, 30, full, {
    ...wan,
    frames: 'pair',
    refs: 10,
    videos: 5,
    audios: 5,
    seed: true
  }),
  ...models('wan2.6 wan2.6-flash', 'wan26', 2, 15, hd, wan26),
  ...models('kling-v2-6', 'kling', 5, 10, hd, kling),
  ...models('kling-v3', 'kling', 3, 15, ultra, { ...kling, videos: 1, refs: 1 }),
  ...models('kling-3.0-turbo', 'klingTurbo', 3, 15, hd, { frames: 'first', ratios: square }),
  ...models('kling-v3-omni', 'klingOmni', 3, 15, ultra, {
    ...kling,
    refs: 7,
    videos: 1,
    edit: true
  }),
  ...models('kling-video-o1', 'klingOmni', 3, 10, hd, {
    ...kling,
    refs: 7,
    videos: 1,
    edit: true,
    audio: false
  }),
  ...models('kling-4.0', 'kling4', 3, 30, ultra, { ...kling4, frames: 'keyframes' }),
  ...models('kling-4.0-flash', 'kling4', 3, 20, ['720p'], { ...kling4, frames: 'first' }),
  ...models('MiniMax-Hailuo-02', 'hailuo', 6, 10, ['512p', '768p', '1080p'], { frames: 'pair' }),
  ...models('MiniMax-Hailuo-2.3 MiniMax-Hailuo-2.3-Fast', 'hailuo', 6, 10, ['768p', '1080p'], {
    frames: 'first'
  }),
  ...models('MiniMax-H3', 'h3', 4, 15, ['768p', '2k'], { ...h3, seed: true }),
  ...models('MiniMax-H3-Highspeed MiniMax-H3-Lite', 'h3', 4, 15, ['480p', '768p'], {
    ...h3,
    seed: true
  }),
  ...models('MiniMax-H3-Max', 'h3', 5, 15, ['480p', '768p', '1080p'], h3),
  ...models('MiniMax-H3-Max-Turbo', 'h3', 5, 15, ['480p', '768p'], {
    frames: 'pair',
    ratios: adaptive
  }),
  ...models('viduq3-pro viduq3-turbo', 'vidu', 1, 16, ['540p', ...hd], { ...vidu, frames: 'pair' }),
  ...models('viduq3', 'vidu', 3, 16, hd, { ...vidu, refs: 7, videos: 1 }),
  ...models('viduq3-pro-fast', 'viduAli', 1, 16, hd, { frames: 'first', audio: true, seed: true }),
  ...models('viduq3-ad', 'viduAli', 3, 15, hd, viduAli),
  ...models('viduq3-drama', 'viduAli', 2, 15, ['1080p'], viduAli),
  ...models('viduq3-mix', 'viduAli', 1, 16, hd, viduAli),
  ...models('viduq4-preview', 'vidu4', 3, 16, ['540p', ...hd, '2k', '4k'], {
    ...vidu,
    frames: 'first',
    refs: 15,
    audios: 3
  }),
  ...models('grok-video-1.0', 'grok', 1, 15, sd, {
    frames: 'first',
    refs: 8,
    edit: true,
    extend: true,
    ratios: portrait
  }),
  ...models('grok-imagine-video-official', 'grok', 1, 15, sd, {
    frames: 'first',
    refs: 7,
    videos: 1,
    extend: true,
    ratios: portrait
  }),
  ...models('grok-video-1.5', 'grok15', 1, 15, full, {
    frames: 'pair',
    refs: 7,
    ratios: [...portrait, '21:9']
  }),
  ...models('grok-imagine-video-1.5-official', 'grok15', 1, 15, full, {
    frames: 'first',
    ratios: portrait
  }),
  ...models('magi-2', 'magi', 4, 30, ['1080p'], {
    frames: 'pair',
    refs: 10,
    videos: 5,
    audios: 5,
    audio: true,
    seed: true,
    ratios: cinema
  }),
  ...models('magi-2.5', 'magi', 4, 30, ['1080p'], {
    frames: 'pair',
    refs: 50,
    videos: 10,
    audios: 10,
    audio: true,
    seed: true,
    ratios: cinema
  }),
  ...models('pixverse-v7', 'pixverse', 3, 60, [...full, '2k'], {
    frames: 'first',
    refs: 30,
    videos: 5,
    audios: 5,
    audio: true,
    ratios: [...portrait, '21:9', 'adaptive']
  })
]

const byId = new Map(RELAY_VIDEO_MODELS.map((spec) => [spec.id.toLowerCase(), spec]))

export function relayVideoSpec(id: string | undefined): RelayVideoModel | undefined {
  return byId.get(id?.trim().toLowerCase() ?? '')
}

/** 这个型号收的图片格式。可灵 4.0 和 4.5 不收 WebP */
export function relayImageExtensions(id: string | undefined): string[] {
  const family = relayVideoSpec(id)?.family
  const common = ['.png', '.jpg', '.jpeg']
  return family === 'kling45' || family === 'kling4' ? common : [...common, '.webp']
}
