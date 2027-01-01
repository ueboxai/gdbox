import { relayImageSpec, type RelayImageSpec } from '../../shared/relayImageModels'
import { isPublicMediaUrl } from './relayMediaUrl'

export interface RelayImageOptions {
  transparent?: boolean
  maskUrl?: string
  longImage?: 'webpage' | 'ecommerce'
  midjourneyAction?: 'imagine' | 'blend' | 'edits'
}

interface Input extends RelayImageOptions {
  modelId: string
  prompt: string
  count: number
  references: string[]
  size?: string
  aspectRatio?: string
  quality?: string
  seed?: number
}

// 接受精确像素的型号不再附带比例和档位。其余型号按相同的宽高比和大小档位提交。
const pixelLimits: Partial<Record<RelayImageSpec['family'], [number, number, number]>> = {
  h3: [655360, 20000000, 3],
  gptNewOfficial: [655360, 8294400, 3],
  qwen: [512 ** 2, 2048 ** 2, 8],
  seedream: [3686400, 10404496, 16],
  seedreamPro: [921600, 4624220, 16],
  seedream55: [921600, 8294400, 16]
}

function asRatio(value: string): number {
  if (!/^\d{1,6}:\d{1,6}$/.test(value)) return NaN
  const [width, height] = value.split(':').map(Number)
  return width && height ? width / height : NaN
}

function dimensions(
  input: Input,
  spec: RelayImageSpec
): { ratio?: string; tier?: string; pixels?: string } {
  const size = input.size?.trim().toUpperCase()
  let tier = size && size !== 'AUTO' ? size : undefined
  let ratio = input.aspectRatio?.trim()
  if (ratio?.toLowerCase() === 'auto') ratio = undefined
  const pixels = tier?.match(/^(\d{1,6})X(\d{1,6})$/)
  if (pixels) {
    const w = Number(pixels[1])
    const h = Number(pixels[2])
    const matches = (r: string): boolean => Math.abs((asRatio(r) * h) / w - 1) < 0.006
    if (!w || !h || (ratio && !matches(ratio))) throw new Error('图片尺寸无效或与指定比例不匹配。')
    const limits = pixelLimits[spec.family]
    if (limits) {
      const [min, max, stretch] = limits
      if (w * h < min || w * h > max || Math.max(w / h, h / w) > stretch)
        throw new Error(
          `${input.modelId} 的总像素须在 ${min}–${max} 之间，长短边比不能超过 ${stretch}。`
        )
      if (spec.family === 'gptNewOfficial' && (w % 16 || h % 16 || Math.max(w, h) > 3840))
        throw new Error('图片宽高须为 16 的倍数，最长边不超过 3840 像素。')
    }
    if (limits || spec.family === 'muse2' || spec.family === 'vidu') return { pixels: `${w}x${h}` }
    ratio ??= spec.ratios.find(matches)
    if (!ratio || !spec.tiers.length)
      throw new Error(`${input.modelId} 不支持这个像素尺寸，请直接设置宽高比。`)
    const edge = Math.max(w, h)
    tier =
      edge <= 512 && spec.tiers.includes('512')
        ? '512'
        : edge <= 1536
          ? '1K'
          : edge <= 2816
            ? '2K'
            : edge <= 4096
              ? '4K'
              : edge <= 8192
                ? '8K'
                : tier
  }
  if (tier && !spec.tiers.includes(tier))
    throw new Error(
      `${input.modelId} ${spec.tiers.length ? '支持的分辨率为 ' + spec.tiers.join('、') : '不支持指定分辨率'}。`
    )
  if (spec.family === 'klingLong' && ratio === '1:1') ratio = undefined // 创作面板的空比例占位值
  if (ratio && !spec.ratios.some((r) => r === ratio)) {
    const value = asRatio(ratio)
    const custom =
      spec.family === 'h3' ||
      spec.family === 'midjourney' ||
      (spec.family === 'gpt' && spec.id !== 'gpt-image-2')
    const tooLarge = spec.family === 'h3' && ratio.split(':').some((side) => Number(side) > 300)
    if (!custom || tooLarge || !(value >= 1 / 3 && value <= 3))
      throw new Error(`${input.modelId} 不支持宽高比 ${ratio}。`)
  }
  return { ratio, tier }
}

const tierPixels = (tier: string): number =>
  /k$/i.test(tier) ? parseFloat(tier) * 1024 : Number(tier)

/** 调用方不知道会用哪个型号时：没有的大小档位换成最近的，不收种子就去掉 */
export function adaptRelayImage(input: Input, spec: RelayImageSpec): void {
  const size = input.size?.trim().toUpperCase()
  if (size && /^\d+K?$/.test(size) && !spec.tiers.includes(size)) {
    const distance = (tier: string): number =>
      Math.abs(Math.log(tierPixels(tier) / tierPixels(size)))
    input.size = spec.tiers.length
      ? spec.tiers.reduce((best, tier) => (distance(tier) < distance(best) ? tier : best))
      : undefined
  }
  if (spec.family !== 'midjourney' && spec.family !== 'seedream') input.seed = undefined
}

/** 在上传本地素材之前先校验一次，避免无效请求产生上传或生成费用。 */
export function validateRelayImage(
  input: Input
): { spec: RelayImageSpec } & ReturnType<typeof dimensions> {
  const spec = relayImageSpec(input.modelId)
  if (!spec) throw new Error('图片中转协议不支持这个型号，请检查模型 ID。')
  const { family, id } = spec
  const {
    references,
    quality,
    seed,
    midjourneyAction: action,
    longImage,
    maskUrl,
    transparent
  } = input
  const count = references.length
  if (!input.prompt.trim() && action !== 'blend') throw new Error('请填写生图提示词。')
  if (
    references.some(
      (ref) =>
        !ref?.trim() ||
        (/^[a-z][\w+.-]*:/i.test(ref) &&
          !/^data:image\/[\w.+-]+;base64,/i.test(ref) &&
          !isPublicMediaUrl(ref))
    )
  )
    throw new Error('请使用有效的图片数据或公开可访问的 HTTP(S) 参考图链接。')
  const max = spec.maxReferences - (maskUrl && family === 'bananaOfficial' ? 1 : 0)
  if (count > max) throw new Error(`${id} 最多支持 ${max} 张参考图，本次提供了 ${count} 张。`)
  if (maskUrl !== undefined && (!spec.mask || !count || !isPublicMediaUrl(maskUrl)))
    throw new Error('遮罩编辑需要支持该功能的型号、原图和公开可访问的 PNG 遮罩链接。')
  if (transparent && !spec.transparent) throw new Error(`${id} 不支持指定透明背景。`)
  if (
    quality &&
    quality !== 'auto' &&
    !spec.qualities?.some((q) => q === quality) &&
    !(id.startsWith('gpt-image-2.6-') && quality === 'high')
  )
    throw new Error(`${id} 不支持指定这个质量档位。`)
  if (seed !== undefined) {
    const mj = family === 'midjourney'
    if (
      !Number.isInteger(seed) ||
      (!mj && family !== 'seedream') ||
      seed < (mj ? 0 : -1) ||
      seed > (mj ? 0xffffffff : 0x7fffffff) ||
      action === 'blend'
    )
      throw new Error(`${id} 不支持此次指定的种子。`)
  }
  if (
    longImage !== undefined &&
    (family !== 'klingLong' || !['webpage', 'ecommerce'].includes(longImage))
  )
    throw new Error('长图模式仅适用于可灵长图模型。')
  if (longImage === 'ecommerce' && !count) throw new Error('商品长图需要 1 到 3 张商品参考图。')
  if (longImage === 'webpage' && count > 2) throw new Error('网页长图仅支持风格图和主体图各一张。')
  if (family === 'kling' || family === 'klingLong' || family === 'muse2') {
    const tags = family === 'muse2' ? /@Image(\d+)/g : /@image_(\d+)/g
    for (const match of input.prompt.matchAll(tags)) {
      if (Number(match[1]) < 1 || Number(match[1]) > count)
        throw new Error(`找不到提示词中引用的参考图 ${match[0]}。`)
    }
  }
  if (
    action !== undefined &&
    (family !== 'midjourney' || !['imagine', 'blend', 'edits'].includes(action))
  )
    throw new Error('指定的 Midjourney 操作或模型不匹配。')
  if (action === 'blend' && count < 2) throw new Error('Midjourney 混图需要 2 到 4 张参考图。')
  if (
    action === 'edits' &&
    (!count || references.some((ref) => /^data:/i.test(ref) && !/^data:image\/png;/i.test(ref)))
  )
    throw new Error('Midjourney 局部编辑需要包含透明区域的 PNG 参考图。')
  return { spec, ...dimensions(input, spec) }
}

export function relayImageRequest(input: Input): {
  path: string
  body: string
  contentType: string
} {
  const { spec, ratio, tier, pixels } = validateRelayImage(input)
  const { family, id } = spec
  if (!input.references.every(isPublicMediaUrl))
    throw new Error('图片中转需要公开可访问的参考图链接。')
  if (!Number.isInteger(input.count) || input.count < 1 || input.count > (spec.maxOutputs ?? 1))
    throw new Error(`${id} 单次最多生成 ${spec.maxOutputs ?? 1} 张图片。`)
  const urls = input.references.length ? input.references : undefined
  const background = input.transparent ? 'transparent' : undefined
  const body: Record<string, unknown> = {
    model: input.modelId,
    prompt: input.prompt,
    n: input.count,
    image_urls: urls,
    seed: input.seed,
    quality: input.quality === 'auto' ? undefined : input.quality,
    background,
    mask_url: input.maskUrl
  }
  let path = '/images/generations'
  switch (family) {
    case 'gemini':
    case 'seedream':
    case 'seedreamPro':
    case 'flux2':
      body.size = pixels ?? ratio
      if (tier && id !== 'gemini-2.5-flash-image-official') body.metadata = { resolution: tier }
      if (family === 'flux2') delete body.n
      break
    case 'bananaOfficial':
      body.size = ratio
      body.quality = tier
      break
    case 'gpt':
    case 'gptNew':
    case 'gptNewOfficial':
      body.size = pixels ?? ratio
      body.resolution = family === 'gptNew' ? tier : tier?.toLowerCase()
      if (family === 'gptNew' || (family === 'gpt' && !id.endsWith('-official'))) {
        delete body.image_urls
        body.reference_images = urls
      }
      break
    case 'qwen':
    case 'vidu':
    case 'muse2':
      body.size = pixels ?? ratio
      body.resolution = tier
      break
    case 'h3':
    case 'kling':
    case 'seedream55':
    case 'grok':
      body.aspect_ratio = ratio
      body.resolution = family === 'grok' ? tier?.toLowerCase() : tier
      if (pixels) body.size = pixels
      if (family === 'seedream55' && background) {
        delete body.background
        body.metadata = { background }
      }
      break
    case 'klingLong':
      body.skill = input.longImage ?? (urls ? 'ecommerce' : 'webpage')
      body.resolution = tier
      if (body.skill === 'webpage') {
        delete body.image_urls
        body.style_reference_image_url = urls?.[0]
        body.subject_reference_image_url = urls?.[1]
      }
      break
    case 'kontext':
    case 'muse':
      body.size = ratio
      if (family === 'kontext') delete body.n
      break
    case 'midjourney': {
      const action = input.midjourneyAction ?? 'imagine'
      path = '/midjourney/generations/' + action
      delete body.n
      if (action === 'blend') delete body.prompt
      if (action === 'blend' || !/(?:^|\s)--(?:ar|aspect)\s/.test(input.prompt)) body.size = ratio
      break
    }
  }
  return { path, body: JSON.stringify(body), contentType: 'application/json' }
}
