import { relayImageSpec } from './relayImageModels'

export const GPT_IMAGE_PROVIDER = 'sora'
export const GPT_IMAGE_MODEL = 'gpt-image-2'

export type ImageProvider = typeof GPT_IMAGE_PROVIDER
export type ImageResolution =
  | '1K'
  | '2K'
  | '4K'
  | '8K'
  | '1024x1024'
  | '1536x1024'
  | '1024x1536'
  | '2048x2048'
  | '2048x1152'
  | '3840x2160'
  | '2160x3840'
  | 'auto'
  | (string & {})
export type ImageQuality = 'low' | 'medium' | 'high' | 'auto'
export type ImageAspectRatio =
  | '1:2'
  | '2:1'
  | '1:3'
  | '3:1'
  | '9:21'
  | '1:1'
  | '1:4'
  | '1:8'
  | '2:3'
  | '3:2'
  | '3:4'
  | '4:1'
  | '4:3'
  | '4:5'
  | '5:4'
  | '8:1'
  | '9:16'
  | '16:9'
  | '21:9'

export interface ImageModelCapability {
  /** 稳定标识。下拉框选中值、localStorage、任务历史里存的就是它，见文件头 */
  key: string
  provider: ImageProvider
  /** 模型服务使用的模型 id，与本地历史记录的稳定标识分离 */
  model: string
  /**
   * 这个模型用过的旧标识。
   *
   * 历史任务里存的是当时那个字符串，靠它继续认得出来 —— 否则换一次模型 id，
   * 用户之前生成的图会在历史面板里显示成另一个模型画的（`getImageModelOption`
   * 认不出就回落到列表第一项，不报错，只是说了件假的事）。
   */
  aliases?: readonly string[]
  label: string
  ratios: readonly ImageAspectRatio[]
  resolutions: readonly ImageResolution[]
  qualities: readonly ImageQuality[]
  defaultRatio: ImageAspectRatio
  defaultResolution: ImageResolution
  defaultQuality: ImageQuality
  usesResolution: boolean
  usesQuality: boolean
}

export const GPT_IMAGE_RATIOS = [
  '1:1',
  '3:2',
  '2:3',
  '16:9',
  '9:16'
] as const satisfies readonly ImageAspectRatio[]
export const GPT_IMAGE_RESOLUTIONS = [
  '1024x1024',
  '1536x1024',
  '1024x1536',
  '2048x2048',
  '2048x1152',
  '3840x2160',
  '2160x3840',
  'auto'
] as const satisfies readonly ImageResolution[]
export const GPT_IMAGE_QUALITIES = [
  'low',
  'medium',
  'high'
] as const satisfies readonly ImageQuality[]
export const GPT_IMAGE_QUALITY_OPTIONS = [
  'auto',
  ...GPT_IMAGE_QUALITIES
] as const satisfies readonly ImageQuality[]

export const GPT_IMAGE_SIZE_BY_RATIO: Partial<Record<ImageAspectRatio, string>> = {
  '1:1': '1024x1024',
  '2:3': '1024x1536',
  '3:2': '1536x1024',
  '9:16': '2160x3840',
  '16:9': '2048x1152'
}

export const GPT_IMAGE_RATIO_BY_SIZE: Partial<Record<string, ImageAspectRatio>> = {
  '1024x1024': '1:1',
  '1536x1024': '3:2',
  '1024x1536': '2:3',
  '2048x2048': '1:1',
  '2048x1152': '16:9',
  '3840x2160': '16:9',
  '2160x3840': '9:16'
}

const GPT_IMAGE_MIN_PIXELS = 655360
const GPT_IMAGE_MAX_PIXELS = 8294400
const GPT_IMAGE_MAX_EDGE = 3840

function normalizePixelSize(size: string): string | null {
  const match = size.match(/^(\d+)x(\d+)$/i)
  if (!match) return null
  return `${Number(match[1])}x${Number(match[2])}`
}

function isValidGptImageSize(size: string): boolean {
  const match = size.match(/^(\d+)x(\d+)$/)
  if (!match) return false

  const width = Number(match[1])
  const height = Number(match[2])
  const longEdge = Math.max(width, height)
  const shortEdge = Math.min(width, height)
  const pixels = width * height

  return (
    longEdge <= GPT_IMAGE_MAX_EDGE &&
    width % 16 === 0 &&
    height % 16 === 0 &&
    longEdge / shortEdge <= 3 &&
    pixels >= GPT_IMAGE_MIN_PIXELS &&
    pixels <= GPT_IMAGE_MAX_PIXELS
  )
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a)
  let y = Math.abs(b)
  while (y) {
    const next = x % y
    x = y
    y = next
  }
  return x || 1
}

function getRatioFromPixelSize(size: string): ImageAspectRatio | null {
  const match = size.match(/^(\d+)x(\d+)$/)
  if (!match) return null
  const width = Number(match[1])
  const height = Number(match[2])
  const divisor = gcd(width, height)
  return `${width / divisor}:${height / divisor}` as ImageAspectRatio
}

export const IMAGE_MODEL_OPTIONS: readonly ImageModelCapability[] = [
  {
    key: GPT_IMAGE_MODEL,
    provider: GPT_IMAGE_PROVIDER,
    model: GPT_IMAGE_MODEL,
    label: 'GPT Image 2',
    ratios: GPT_IMAGE_RATIOS,
    resolutions: GPT_IMAGE_RESOLUTIONS,
    qualities: GPT_IMAGE_QUALITY_OPTIONS,
    defaultRatio: '1:1',
    defaultResolution: 'auto',
    defaultQuality: 'auto',
    usesResolution: true,
    usesQuality: true
  }
]

/** 界面认识的全部比例。模型自己声明的比例只留这里面有的 */
export const IMAGE_ASPECT_RATIOS = [
  '1:1',
  '1:2',
  '2:1',
  '1:3',
  '3:1',
  '9:21',
  '1:4',
  '1:8',
  '2:3',
  '3:2',
  '3:4',
  '4:1',
  '4:3',
  '4:5',
  '5:4',
  '8:1',
  '9:16',
  '16:9',
  '21:9'
] as const satisfies readonly ImageAspectRatio[]

/** 界面认识的全部大小档位，从小到大 */
export const IMAGE_SIZE_TIERS = ['1K', '2K', '4K', '8K'] as const
export type ImageSizeTierKey = (typeof IMAGE_SIZE_TIERS)[number]

/**
 * 模型声明的大小档位（`ModelConfig.imageSizes`）。只留认识的，按从小到大排，大小写不论；
 * 一个都不剩就是没声明。落盘归一化和清单导入用同一个，刷新清单时才不会因为顺序、大小写白写盘
 */
export function normalizeImageSizeTiers(value: unknown): ImageSizeTierKey[] | undefined {
  if (!Array.isArray(value)) return undefined
  const given = new Set(
    value.map((item) => (typeof item === 'string' ? item.trim().toUpperCase() : ''))
  )
  const tiers = IMAGE_SIZE_TIERS.filter((tier) => given.has(tier))
  return tiers.length > 0 ? tiers : undefined
}

/** 模型声明的比例（`ModelConfig.imageAspectRatios`）。规则同上 */
export function normalizeImageAspectRatios(value: unknown): ImageAspectRatio[] | undefined {
  if (!Array.isArray(value)) return undefined
  const given = new Set(value.map((item) => (typeof item === 'string' ? item.trim() : '')))
  const ratios = IMAGE_ASPECT_RATIOS.filter((ratio) => given.has(ratio))
  return ratios.length > 0 ? ratios : undefined
}

/**
 * 模型自己声明了大小档位时，它的能力表：档位和比例都按它声明的来，不套 GPT Image 2 那张像素表。
 *
 * 没有 Auto：这类接口不给档位时由服务端取默认档，界面上写「自动」等于没说实际出多大。
 * 没声明档位回 undefined，调用方照旧按模型 id 查表。
 */
export function declaredImageCapability(
  model:
    | {
        id: string
        displayName?: string
        imageApi?: string
        imageSizes?: unknown
        imageAspectRatios?: unknown
      }
    | null
    | undefined
): ImageModelCapability | undefined {
  if (!model) return undefined
  const relay = model.imageApi === 'relay-images' ? relayImageSpec(model.id) : undefined
  const sizes = relay?.tiers ?? normalizeImageSizeTiers(model.imageSizes)
  if (!sizes) return undefined
  const ratios =
    relay?.ratios ?? normalizeImageAspectRatios(model.imageAspectRatios) ?? GPT_IMAGE_RATIOS
  return {
    ...IMAGE_MODEL_OPTIONS[0],
    key: model.id,
    model: model.id,
    aliases: undefined,
    label: model.displayName?.trim() || model.id,
    ratios,
    resolutions: sizes.length ? sizes : ['auto'],
    defaultRatio: ratios.includes('1:1') ? '1:1' : (ratios[0] ?? '1:1'),
    defaultResolution: sizes[0] ?? 'auto',
    usesResolution: sizes.length > 0,
    qualities: relay ? (relay.qualities ?? ['auto']) : GPT_IMAGE_QUALITY_OPTIONS,
    usesQuality: relay ? !!relay.qualities : supportsImageQuality(model.id)
  }
}

/**
 * 只有 gpt-image 系列收 `quality`（auto/low/medium/high）。dall-e-3 叫 standard/hd，
 * 其余家不认这个字段。按模型 id 判断，不按能力表：认不出的模型能力表会回落成 GPT Image 2 那张
 */
export function supportsImageQuality(modelId?: string | null): boolean {
  return /(^|\/)gpt-image/i.test(String(modelId ?? '').trim())
}

/** 模型 id，或者已经拿到手的能力表（模型自己声明了档位的，见 declaredImageCapability） */
export type ImageModelRef = string | ImageModelCapability | null | undefined

/**
 * 按任意一种标识找模型，找不到返回 undefined。
 *
 * 三种标识都认：线上 id、稳定 key、以及用过的旧标识。历史任务里存的可能是
 * 其中任何一种 —— 只认一种的话，换过一次 id 之后旧记录就查不到了。
 *
 * 与 `getImageModelOption` 的分工：这个如实回答「认不认识」，那个负责
 * 「认不出就给个能用的默认值」。需要准确识别模型身份的地方要用这个。
 */
export function findImageModelOption(model?: ImageModelRef): ImageModelCapability | undefined {
  if (!model) return undefined
  if (typeof model !== 'string') return model
  return IMAGE_MODEL_OPTIONS.find(
    (option) =>
      option.model === model || option.key === model || option.aliases?.includes(model) === true
  )
}

export function getImageModelOption(model?: ImageModelRef): ImageModelCapability {
  return findImageModelOption(model) || IMAGE_MODEL_OPTIONS[0]
}

/**
 * 界面上「现在是谁在画」这句话。
 *
 * 认不出来时回落到**模型 id 本身**，而不是像别的 getter 那样回落到第一个选项 ——
 * 社区版用户绑的是自己配的模型（doubao-seedream / flux / 本机推理），
 * 一律回落的话，进度条上会写着「正在使用 Nano Banana 生成图片」，
 * 而那个模型压根没参与这次生成。界面陈述一件不存在的事，比难看严重得多。
 */
export function getImageModelLabel(model?: string | null): string {
  const known = findImageModelOption(model)
  if (known) return known.label
  return String(model || '').trim() || IMAGE_MODEL_OPTIONS[0].label
}

export function getImageProviderForModel(model?: string | null): ImageProvider {
  return getImageModelOption(model).provider
}

export function normalizeImageRatioForModel(
  model: ImageModelRef,
  ratio: string | null | undefined
): ImageAspectRatio {
  const option = getImageModelOption(model)
  const normalized = String(ratio || option.defaultRatio).trim() as ImageAspectRatio
  return option.ratios.includes(normalized) ? normalized : option.defaultRatio
}

export function normalizeImageQuality(quality?: string | null): ImageQuality {
  const normalized = String(quality || 'auto')
    .trim()
    .toLowerCase() as ImageQuality
  return GPT_IMAGE_QUALITY_OPTIONS.includes(normalized) ? normalized : 'auto'
}

export function normalizeImageResolutionForModel(
  model: ImageModelRef,
  resolution: string | null | undefined
): ImageResolution {
  const option = getImageModelOption(model)
  const raw = String(resolution || option.defaultResolution).trim()
  const normalized =
    raw.toLowerCase() === 'auto'
      ? 'auto'
      : raw.match(/^\d+x\d+$/i)
        ? normalizePixelSize(raw) || raw.toLowerCase()
        : raw.toUpperCase()
  if (
    option.model === GPT_IMAGE_MODEL &&
    option.resolutions.includes('auto') &&
    typeof normalized === 'string' &&
    isValidGptImageSize(normalized)
  ) {
    return normalized as ImageResolution
  }
  return option.resolutions.includes(normalized as ImageResolution)
    ? (normalized as ImageResolution)
    : option.defaultResolution
}

export function getGptImageSizeForRatio(ratio?: string | null): string {
  const normalized = normalizeImageRatioForModel(GPT_IMAGE_MODEL, ratio)
  return GPT_IMAGE_SIZE_BY_RATIO[normalized as keyof typeof GPT_IMAGE_SIZE_BY_RATIO] || '1024x1024'
}

export function getGptImageRatioForSize(size?: string | null): ImageAspectRatio {
  const normalized = normalizeImageResolutionForModel(GPT_IMAGE_MODEL, size)
  if (GPT_IMAGE_RATIO_BY_SIZE[normalized]) {
    return GPT_IMAGE_RATIO_BY_SIZE[normalized]!
  }
  const derivedRatio = getRatioFromPixelSize(normalized)
  if (derivedRatio && getImageModelOption(GPT_IMAGE_MODEL).ratios.includes(derivedRatio)) {
    return derivedRatio
  }
  return getImageModelOption(GPT_IMAGE_MODEL).defaultRatio
}

export function getGptImageSizeTier(resolution?: string | null): '1K' | '2K' | '4K' {
  const normalized = normalizeImageResolutionForModel(GPT_IMAGE_MODEL, resolution)
  const upper = String(normalized || 'auto')
    .trim()
    .toUpperCase()

  if (upper === '1K' || upper === '2K' || upper === '4K') {
    return upper
  }
  if (!upper || upper === 'AUTO') {
    return '1K'
  }

  const match = upper.match(/^(\d+)X(\d+)$/)
  if (!match) {
    return '1K'
  }

  const width = Number(match[1])
  const height = Number(match[2])
  const longEdge = Math.max(width, height)
  if (longEdge > 2048) return '4K'
  if (longEdge > 1536) return '2K'
  return '1K'
}
