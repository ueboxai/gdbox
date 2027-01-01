/**
 * `/models` 里的一项是哪一类模型。
 *
 * 多数厂商和中转站的 `/models` 把对话、生图、向量、重排混在一张表里。一键导入不分的话，
 * 对话来源里会混进生图模型，选它当智能体就是一句看不懂的 400（#15）。
 *
 * 先看中转站（new-api 系）标的 `supported_endpoint_types`；没标就按名字认。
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
  'openai-video': 'video'
}

/** 顺序有讲究：bge-reranker、jina-reranker 既像向量又像重排，先认重排 */
const NAME_CATEGORY: Array<[RegExp, ListedModelCategory]> = [
  [/rerank/i, 'rerank'],
  [EMBEDDING_MODEL_HINT, 'embedding'],
  [
    /image|dall-e|flux|seedream|imagen|midjourney|stable-diffusion|\bsdxl\b|kolors|cogview/i,
    'image'
  ],
  [/sora|\bveo-?\d|seedance|kling|hailuo|cogvideo|\bmuse-video-2\b/i, 'video'],
  [/tts|whisper|transcribe|\bspeech/i, 'audio']
]

export function listedModelCategory(id: string, endpoints?: unknown): ListedModelCategory {
  if (relayImageSpec(id)) return 'image'
  if (relayVideoSpec(id)) return 'video'
  const types = Array.isArray(endpoints) ? endpoints.map(String) : []
  if (types.length > 0) {
    // 只要有一个端点不是生图/向量/重排/视频，它就能对话
    if (types.some((type) => !Object.hasOwn(ENDPOINT_CATEGORY, type))) return 'chat'
    return ENDPOINT_CATEGORY[types[0]]
  }
  for (const [pattern, category] of NAME_CATEGORY) {
    if (pattern.test(id)) return category
  }
  return 'chat'
}
