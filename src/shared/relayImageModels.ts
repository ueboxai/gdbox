import type { ModelConfig } from './aiProvider'
import type { ImageAspectRatio, ImageQuality } from './imageGenerationModels'

/** 仅用于用户连接的图片中转协议。来源、密钥和账号实际可用的型号由设置提供。 */
type Family =
  | 'h3'
  | 'gemini'
  | 'bananaOfficial'
  | 'gpt'
  | 'gptNew'
  | 'gptNewOfficial'
  | 'qwen'
  | 'seedream'
  | 'seedreamPro'
  | 'seedream55'
  | 'kling'
  | 'klingLong'
  | 'kontext'
  | 'flux2'
  | 'grok'
  | 'vidu'
  | 'muse'
  | 'muse2'
  | 'midjourney'

interface Options {
  maxOutputs?: number
  qualities?: readonly ImageQuality[]
  transparent?: boolean
  mask?: boolean
}

export interface RelayImageSpec extends Options {
  id: string
  family: Family
  tiers: readonly string[]
  ratios: readonly ImageAspectRatio[]
  maxReferences: number
}

function models(
  ids: string,
  family: Family,
  tiers: readonly string[],
  ratios: readonly ImageAspectRatio[],
  maxReferences: number,
  options: Options = {}
): RelayImageSpec[] {
  return ids.split(' ').map((id) => ({ id, family, tiers, ratios, maxReferences, ...options }))
}

const basic = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3'] as const
const wide = [...basic, '21:9'] as const
const cinema = [...wide, '9:21'] as const
const regular = [...wide, '4:5', '5:4'] as const
const panorama = [...regular, '1:4', '4:1', '1:8', '8:1'] as const
const gpt = [...regular, '2:1', '1:2', '9:21'] as const
const custom = [...gpt, '3:1', '1:3'] as const
const small = ['1K', '2K'] as const
const large = [...small, '4K'] as const
const ultra = [...large, '8K'] as const
const qualities = ['auto', 'low', 'medium', 'high'] as const
const gptOfficial = { transparent: true, mask: true, qualities } as const

// 依据各系列的生成文档 https://docs.toapis.cn/docs/zh/api-reference/images
// 没有分辨率参数的型号只展示宽高比。maxOutputs 为一次 HTTP 请求的上限。
export const RELAY_IMAGE_MODELS: readonly RelayImageSpec[] = [
  ...models('minimax-h3-image', 'h3', large, custom, 16, { maxOutputs: 10 }),
  ...models('gemini-nano-banana-3', 'gemini', ultra, panorama, 14, { transparent: true }),
  ...models('gemini-nano-banana-3-official', 'bananaOfficial', ultra, panorama, 14, {
    transparent: true,
    mask: true
  }),
  ...models('gemini-nano-banana-2.1', 'gemini', large, panorama, 14),
  ...models('gemini-nano-banana-2.1-official', 'gemini', large, [...panorama, '9:21'], 14),
  ...models('gemini-3.1-flash-image-preview', 'gemini', large, panorama, 14),
  ...models('gemini-3.1-flash-image-official', 'gemini', ['512', ...large], panorama, 14),
  ...models('gemini-3-pro-image-preview gemini-3-pro-image-official', 'gemini', large, regular, 14),
  ...models(
    'gemini-2.5-flash-image-preview gemini-2.5-flash-image-official',
    'gemini',
    ['1K'],
    regular,
    3
  ),
  ...models('gpt-image-2', 'gpt', large, gpt, 16, { transparent: true }),
  ...models('gpt-image-2-official gpt-image-2-vip', 'gpt', large, custom, 16, {
    ...gptOfficial,
    maxOutputs: 10
  }),
  ...models('gpt-image-2.5-flare gpt-image-2.5-sunburst', 'gptNew', large, regular, 10, {
    transparent: true,
    qualities
  }),
  ...models('gpt-image-2.6-flare gpt-image-2.6-sunburst', 'gptNew', large, regular, 10, {
    transparent: true
  }),
  ...models(
    'gpt-image-2.5-flare-official gpt-image-2.5-sunburst-official',
    'gptNewOfficial',
    large,
    custom,
    16,
    gptOfficial
  ),
  ...models(
    'gpt-image-2.6-flare-official gpt-image-2.6-sunburst-official',
    'gptNewOfficial',
    large,
    custom,
    16,
    { ...gptOfficial, maxOutputs: 4 }
  ),
  ...models('qwen-image-3.0 qwen-image-3.0-pro', 'qwen', small, basic, 3),
  ...models('doubao-seedream-5-0', 'seedream', ['2K', '3K'], cinema, 14),
  ...models(
    'doubao-seedream-5-0-pro doubao-seedream-5-0-pro-global',
    'seedreamPro',
    small,
    cinema,
    10
  ),
  ...models('doubao-seedream-5-5', 'seedream55', ['1K', '1.5K', '2K', '3K'], wide, 10, {
    transparent: true
  }),
  ...models('kling-image-4.0', 'kling', ['2K', '4K', '8K'], wide, 10, { maxOutputs: 9 }),
  ...models('kling-image-4.0-long', 'klingLong', small, [], 3),
  ...models('flux-kontext-pro flux-kontext-max', 'kontext', [], cinema, 1),
  ...models('flux-2-pro flux-2-flex', 'flux2', small, basic, 8),
  ...models('grok-image', 'grok', ['1K'], basic, 5),
  ...models('grok-image-2.0', 'grok', ['1K'], basic, 5, { qualities: ['auto', 'low', 'medium'] }),
  ...models('vidu-image viduq3-fast viduq2-pro', 'vidu', large, basic, 14),
  ...models('viduq2-fast', 'vidu', ['1K'], basic, 14),
  ...models('muse-image', 'muse', [], regular, 10),
  ...models('muse-image-2', 'muse2', small, regular, 20),
  ...models('midjourney', 'midjourney', [], custom, 4)
]

const byId = new Map(RELAY_IMAGE_MODELS.map((spec) => [spec.id, spec]))

export function relayImageSpec(id?: string): RelayImageSpec | undefined {
  return byId.get(id?.trim().toLowerCase() ?? '')
}

export function relayImageModel(id: string): ModelConfig | undefined {
  const spec = relayImageSpec(id)
  if (!spec) return undefined
  return {
    id,
    imageApi: 'relay-images',
    imageSizes: spec.tiers.length ? [...spec.tiers] : undefined,
    imageAspectRatios: spec.ratios.length ? [...spec.ratios] : undefined
  }
}
