// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'

const mock = vi.hoisted(() => ({
  queryVisual: vi.fn(),
  cachedPicture: vi.fn(),
  warm: vi.fn(),
  discover: vi.fn(),
  latest: 0
}))
vi.mock('./visualEncoder', () => ({ queryVisual: mock.queryVisual }))
vi.mock('./assetDiscoveryJobs', () => ({ warmDiscovery: mock.warm }))
vi.mock('../models/assetDiscoveryIndex', () => ({ cachedPicture: mock.cachedPicture }))
vi.mock('../models/assetVectorIndex', () => ({
  isAssetVectorEnabled: () => false,
  getAssetVectorStatus: vi.fn()
}))
vi.mock('./assetSemanticService', () => ({
  embedSearchQuery: vi.fn(),
  startAssetSemanticIndexing: vi.fn()
}))
vi.mock('./assetQueryRunner', () => {
  class QueryCancelledError extends Error {}
  return {
    QueryCancelledError,
    claimQueryGroup: () => ++mock.latest,
    assertLatestQuery: (group?: string, ticket?: number) => {
      if (group && ticket !== mock.latest) throw new QueryCancelledError('superseded')
    },
    discoverOffMainThread: mock.discover
  }
})

import sharp from 'sharp'
import { discoverAssets } from './assetDiscovery'

const db = { open: true } as Database.Database
const vector = Buffer.from('vector')
const input = (): { picture?: Uint8Array } => mock.discover.mock.calls.at(-1)?.[3]

beforeEach(() => {
  vi.clearAllMocks()
  mock.warm.mockResolvedValue({ visual: true, images: 3, pending: 0 })
  mock.discover.mockResolvedValue({ rows: [], total: 0, nearby: 0 })
})
afterEach(() => vi.useRealTimers())

describe('智能搜索', () => {
  it('图像模型还在加载时先出名称和尺寸的结果，翻页保持同一种排序', async () => {
    vi.useFakeTimers()
    let loaded!: (value: Buffer) => void
    mock.queryVisual.mockReturnValue(new Promise((resolve) => (loaded = resolve)))
    const first = discoverAssets(db, null, { keyword: '路灯', offset: 0 }, undefined, 'list')
    await vi.advanceTimersByTimeAsync(1500)
    expect(await first).toMatchObject({ warning: 'modelLoading' })
    expect(input().picture).toBeUndefined()

    loaded(vector)
    mock.queryVisual.mockResolvedValue(vector)
    await discoverAssets(db, null, { keyword: '路灯', offset: 50 }, undefined, 'list')
    expect(input().picture).toBeUndefined()
    await discoverAssets(db, null, { keyword: '路灯', offset: 0 }, undefined, 'list')
    expect(input().picture).toBe(vector)
  })

  it('旧搜索等完模型时已有新搜索，就不再去查', async () => {
    let loaded!: (value: Buffer) => void
    mock.queryVisual.mockReturnValueOnce(new Promise((resolve) => (loaded = resolve)))
    const old = discoverAssets(db, null, { keyword: '路灯' }, undefined, 'list')
    await vi.waitFor(() => expect(mock.queryVisual).toHaveBeenCalledOnce())
    mock.latest++
    loaded(vector)
    await expect(old).rejects.toThrow('superseded')
    expect(mock.discover).not.toHaveBeenCalled()
  })

  it('两千万像素以上的参考图缩小后再交给编码器', async () => {
    const big = await sharp({
      create: { width: 6000, height: 4000, channels: 3, background: '#888' }
    })
      .jpeg()
      .toBuffer()
    mock.queryVisual.mockResolvedValue(vector)
    await discoverAssets(db, null, {}, { image: big.toString('base64') })
    const [{ images }] = mock.queryVisual.mock.calls[0]
    const { width, height } = await sharp(Buffer.from(images[0], 'base64')).metadata()
    expect(Math.max(width!, height!)).toBe(320)
  })
})
