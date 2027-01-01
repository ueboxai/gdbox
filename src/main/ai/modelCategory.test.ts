import { describe, expect, it } from 'vitest'

import { listedModelCategory } from './modelCategory'

describe('listedModelCategory', () => {
  it('中转站标了端点类型就照它分', () => {
    expect(listedModelCategory('gpt-6-sol', ['openai', 'openai-response'])).toBe('chat')
    expect(listedModelCategory('claude-opus-5-5', ['anthropic'])).toBe('chat')
    expect(listedModelCategory('gpt-image-2', ['image-generation'])).toBe('image')
    expect(listedModelCategory('text-embedding-3-large', ['embeddings'])).toBe('embedding')
    expect(listedModelCategory('jina-reranker-v2', ['jina-rerank'])).toBe('rerank')
    expect(listedModelCategory('sora-2', ['openai-video'])).toBe('video')
    // 端点类型说能对话，名字再像生图也算对话
    expect(listedModelCategory('gemini-image-preview', ['openai', 'image-generation'])).toBe('chat')
  })

  it('没标端点类型时按名字认', () => {
    expect(listedModelCategory('Qwen/Qwen-Image')).toBe('image')
    expect(listedModelCategory('MusePublic/489_ckpt_FLUX_1')).toBe('image')
    expect(listedModelCategory('Kwai-Kolors/Kolors')).toBe('image')
    expect(listedModelCategory('doubao-seedream-4-0')).toBe('image')
    expect(listedModelCategory('BAAI/bge-reranker-v2-m3')).toBe('rerank')
    expect(listedModelCategory('BAAI/bge-m3')).toBe('embedding')
    expect(listedModelCategory('doubao-seedance-1-0-pro')).toBe('video')
    expect(listedModelCategory('muse-video-2')).toBe('video')
    expect(listedModelCategory('gpt-4o-mini-tts')).toBe('audio')
  })

  it('认不出的当对话模型', () => {
    for (const id of [
      'qwen3-max',
      'deepseek-v3.2',
      'Qwen/Qwen3-VL-235B',
      'glm-4.6',
      'gpt-5-mini'
    ]) {
      expect(listedModelCategory(id), id).toBe('chat')
    }
  })
})
