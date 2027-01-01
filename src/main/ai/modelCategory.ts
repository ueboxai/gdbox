/**
 * `/models` 里的一项是哪一类模型。
 *
 * 多数厂商和中转站的 `/models` 把对话、生图、向量、重排混在一张表里。一键导入不分的话，
 * 对话来源里会混进生图模型，选它当智能体就是一句看不懂的 400（#15）。
 *
 * 先看中转站（new-api 系）标的 `supported_endpoint_types`，标了生图、向量这类专用端点就照它分。
 * `openai` 不能当成「能对话」的证据：new-api 给生图模型标的是 `['image-generation', 'openai']`，
 * 不少站给 nano-banana、qwen-image 只标 `['openai']`。只有这种通用标记、或者没标的，按名字认。
 * 名字认不出的一律当对话模型：漏判只是多一行，误判会把能用的对话模型藏掉。
 */

import { EMBEDDING_MODEL_HINT } from '../../shared/aiProvider'
import { relayImageSpec } from '../../shared/relayImageModels'
import { relayVideoSpec } from './relayVideoModels'

export type ListedModelCategory = 'chat' | 'image' | 'embedding' | 'rerank' | 'video' | 'audio'

const ENDPOINT_CATEGORY: Record<string, ListedModelCategory> = {
  'image-generation': 'image',
  embeddings: 'embedding',
  'jina-rerank': 'rerank',
  'openai-video': 'video',
  'audio-speech': 'audio',
  'audio-generation': 'audio',
  'music-generation': 'audio'
}

/** 顺序有讲究：bge-reranker、jina-reranker 既像向量又像重排，先认重排 */
const NAME_CATEGORY: Array<[RegExp, ListedModelCategory]> = [
  [/rerank/i, 'rerank'],
  [EMBEDDING_MODEL_HINT, 'embedding'],
  [
    /image|nano-banana|ideogram|nai-diffusion|dall-e|flux|seedream|imagen|midjourney|stable-diffusion|\bsdxl\b|kolors|cogview/i,
    'image'
  ],
  [/sora|\bveo-?\d|seedance|kling|hailuo|cogvideo|\bmuse-video-2\b/i, 'video'],
  [/tts|whisper|transcribe|\bspeech/i, 'audio']
]

export function listedModelCategory(id: string, endpoints?: unknown): ListedModelCategory {
  if (relayImageSpec(id)) return 'image'
  if (relayVideoSpec(id)) return 'video'
  const types = Array.isArray(endpoints) ? endpoints.map(String) : []
  const dedicated = types.find((type) => Object.hasOwn(ENDPOINT_CATEGORY, type))
  if (dedicated) return ENDPOINT_CATEGORY[dedicated]
  for (const [pattern, category] of NAME_CATEGORY) {
    if (pattern.test(id)) return category
  }
  return 'chat'
}
