import { describe, expect, it } from 'vitest'
import {
  declaredImageCapability,
  normalizeImageResolutionForModel
} from '../../shared/imageGenerationModels'
import { RELAY_IMAGE_MODELS, relayImageModel, relayImageSpec } from '../../shared/relayImageModels'
import { adaptRelayImage, relayImageRequest } from './relayImageRequest'

const url = 'https://cdn.example.org/input.png'
const maskUrl = 'https://cdn.example.org/mask.png'
type Options = Partial<Parameters<typeof relayImageRequest>[0]>
function build(
  modelId: string,
  options: Options = {}
): { path: string; body: Record<string, unknown> } {
  const req = relayImageRequest({ modelId, count: 1, prompt: 'a', references: [], ...options })
  expect(req.contentType).toBe('application/json')
  return { path: req.path, body: JSON.parse(req.body) }
}

describe('通用图片中转', () => {
  it('全目录的面板档位均可提交，文生图与参考图分别按协议发送', () => {
    expect(new Set(RELAY_IMAGE_MODELS.map((s) => s.id)).size).toBe(43)
    for (const spec of RELAY_IMAGE_MODELS) {
      const option = declaredImageCapability(relayImageModel(spec.id))!
      expect(option.ratios).toEqual(spec.ratios)
      expect(option.usesResolution).toBe(!!spec.tiers.length)
      for (const size of option.resolutions) {
        const plain = build(spec.id, { size, aspectRatio: option.defaultRatio })
        expect(plain.path).toBe(
          spec.family === 'midjourney' ? '/midjourney/generations/imagine' : '/images/generations'
        )
        expect(plain.body).toMatchObject({ model: spec.id, prompt: 'a' })
        expect(plain.body).not.toHaveProperty('image_urls')
        expect(plain.body).not.toHaveProperty('reference_images')
        expect(plain.body).not.toHaveProperty('response_format')
      }
      const { body } = build(spec.id, { references: [url] })
      expect(body.reference_images ?? body.image_urls).toEqual([url])
      if (spec.family === 'klingLong') expect(body.skill).toBe('ecommerce')
      expect(() => build(spec.id, { references: Array(spec.maxReferences + 1).fill(url) })).toThrow(
        /参考图/
      )
    }
    expect(relayImageModel('unknown')).toBeUndefined()
    expect(declaredImageCapability({ id: 'gpt-image-2', imageApi: 'gpt-images' })).toBeUndefined()
    expect(
      normalizeImageResolutionForModel(
        declaredImageCapability(relayImageModel('gpt-image-2'))!,
        '2048x2048'
      )
    ).toBe('1K')
  })

  it.each([
    ['gemini-nano-banana-3', '8K', { size: '16:9', metadata: { resolution: '8K' } }],
    ['gemini-nano-banana-3-official', '8K', { size: '16:9', quality: '8K' }],
    ['gemini-3.1-flash-image-official', '512', { size: '16:9', metadata: { resolution: '512' } }],
    ['gemini-2.5-flash-image-official', '1K', { size: '16:9' }],
    ['doubao-seedream-5-0', '3K', { size: '16:9', metadata: { resolution: '3K' } }],
    ['doubao-seedream-5-0-pro-global', '2K', { size: '16:9', metadata: { resolution: '2K' } }],
    ['doubao-seedream-5-5', '1.5K', { aspect_ratio: '16:9', resolution: '1.5K' }],
    ['minimax-h3-image', '4K', { aspect_ratio: '16:9', resolution: '4K' }],
    ['kling-image-4.0', '8K', { aspect_ratio: '16:9', resolution: '8K' }],
    ['grok-image-2.0', '1K', { aspect_ratio: '16:9', resolution: '1k' }],
    ['gpt-image-2.6-flare-official', '2K', { size: '16:9', resolution: '2k' }],
    ['qwen-image-3.0-pro', '2K', { size: '16:9', resolution: '2K' }],
    ['viduq3-fast', '4K', { size: '16:9', resolution: '4K' }],
    ['muse-image-2', '2K', { size: '16:9', resolution: '2K' }],
    ['muse-image', 'auto', { size: '16:9' }]
  ] as const)('%s 区分比例、清晰度与档位字段', (model, size, expected) => {
    expect(build(model, { size, aspectRatio: '16:9', references: [url] }).body).toEqual({
      model,
      prompt: 'a',
      n: 1,
      image_urls: [url],
      ...expected
    })
  })

  it('普通版、VIP 和官方版分别编码参考图、质量、遮罩与背景', () => {
    const opts = { references: [url], transparent: true, size: '3840x2160' }
    expect(build('gpt-image-2', opts).body).toMatchObject({
      reference_images: [url],
      resolution: '4k',
      size: '16:9',
      background: 'transparent'
    })
    expect(build('gpt-image-2-vip', { ...opts, maskUrl, quality: 'medium' }).body).toMatchObject({
      reference_images: [url],
      resolution: '4k',
      mask_url: maskUrl,
      quality: 'medium'
    })
    expect(build('gpt-image-2.5-flare', opts).body).toMatchObject({
      reference_images: [url],
      resolution: '4K'
    })
    expect(build('gpt-image-2.5-sunburst-official', { ...opts, maskUrl }).body).toEqual({
      model: 'gpt-image-2.5-sunburst-official',
      prompt: 'a',
      n: 1,
      size: '3840x2160',
      background: 'transparent',
      mask_url: maskUrl,
      image_urls: [url]
    })
    expect(build('doubao-seedream-5-5', { transparent: true }).body.metadata).toEqual({
      background: 'transparent'
    })
  })

  it('精确尺寸不与档位或比例同时提交，单图 FLUX 不带 n', () => {
    expect(build('minimax-h3-image', { size: '1024x1024', aspectRatio: '1:1' }).body).toEqual({
      model: 'minimax-h3-image',
      size: '1024x1024',
      prompt: 'a',
      n: 1
    })
    expect(build('muse-image-2', { size: '759x645' }).body.size).toBe('759x645')
    expect(build('flux-kontext-max', { aspectRatio: '9:21' }).body).toEqual({
      model: 'flux-kontext-max',
      prompt: 'a',
      size: '9:21'
    })
    expect(build('flux-2-flex', { size: '2K' }).body).toEqual({
      model: 'flux-2-flex',
      prompt: 'a',
      metadata: { resolution: '2K' }
    })
  })

  it('可灵网页与商品长图的参考图字段互斥', () => {
    const model = 'kling-image-4.0-long'
    expect(build(model, { aspectRatio: '1:1', size: '2K' }).body).toEqual({
      model,
      skill: 'webpage',
      resolution: '2K',
      prompt: 'a',
      n: 1
    })
    expect(build(model, { references: [url, maskUrl], longImage: 'webpage' }).body).toEqual({
      model,
      prompt: 'a',
      n: 1,
      skill: 'webpage',
      style_reference_image_url: url,
      subject_reference_image_url: maskUrl
    })
    expect(build(model, { references: [url], prompt: '@image_1' }).body).toEqual({
      model,
      skill: 'ecommerce',
      prompt: '@image_1',
      n: 1,
      image_urls: [url]
    })
  })

  it('Midjourney 使用专属端点，混图省略提示词，编辑保留参考图和随机种子', () => {
    const model = 'midjourney'
    expect(build(model, { midjourneyAction: 'blend', references: [url, maskUrl] })).toEqual({
      path: '/midjourney/generations/blend',
      body: { model, image_urls: [url, maskUrl] }
    })
    expect(build(model, { midjourneyAction: 'edits', references: [url], seed: 3 })).toEqual({
      path: '/midjourney/generations/edits',
      body: { model, prompt: 'a', image_urls: [url], seed: 3 }
    })
    expect(build(model, { prompt: 'scene --ar 2:1', aspectRatio: '1:1' }).body).not.toHaveProperty(
      'size'
    )
  })

  it('不知道会用哪个型号的入口：没有的档位换最近的，不收的种子去掉，43 个型号都能提交', () => {
    const adapt = (modelId: string, size: string): Parameters<typeof adaptRelayImage>[0] => {
      const input = { modelId, prompt: 'a', count: 1, references: [], size, seed: 42 }
      adaptRelayImage(input, relayImageSpec(modelId)!)
      return input
    }
    for (const { id, tiers } of RELAY_IMAGE_MODELS) {
      for (const size of ['1K', '2K', '4K']) {
        const input = adapt(id, size)
        expect(() => relayImageRequest(input)).not.toThrow()
        if (tiers.includes(size)) expect(input.size).toBe(size)
        else if (!tiers.length) expect(input.size).toBeUndefined()
      }
    }
    expect(adapt('flux-2-pro', '1K').seed).toBeUndefined()
    expect(adapt('midjourney', '1K').seed).toBe(42)
  })

  it.each([
    ['muse-image', { size: '2K' }],
    ['minimax-h3-image', { size: '2x2' }],
    ['minimax-h3-image', { aspectRatio: '301:301' }],
    ['midjourney', { midjourneyAction: 'edits', references: ['data:image/jpeg;base64,AAAA'] }],
    ['gpt-image-2.6-sunburst-official', { size: '1537x1024' }],
    ['gpt-image-2.6-sunburst', { quality: 'low' }],
    ['gpt-image-2', { size: '1024x1024', aspectRatio: '4:3' }],
    ['grok-image-2.0', { quality: 'high' }],
    ['kling-image-4.0', { size: '1K' }],
    ['kling-image-4.0', { prompt: '@image_2', references: [url] }],
    ['kling-image-4.0-long', { longImage: 'webpage', references: [url, url, url] }],
    ['kling-image-4.0-long', { longImage: 'ecommerce' }],
    ['gemini-nano-banana-3-official', { maskUrl }],
    ['gemini-nano-banana-3-official', { maskUrl, references: Array(14).fill(url) }],
    ['gpt-image-2', { references: ['http://localhost/input.png'] }],
    ['gpt-image-2', { references: ['https://user:pass@cdn.example.org/test.png'] }],
    ['midjourney', { midjourneyAction: 'blend', references: [url] }],
    ['midjourney', { midjourneyAction: 'edits' }],
    ['flux-2-pro', { seed: 42 }],
    ['unknown', {}]
  ] as [string, Options][])('阻止 %s 不支持的请求', (id, opts) => {
    expect(() => build(id, opts)).toThrow()
  })
})
