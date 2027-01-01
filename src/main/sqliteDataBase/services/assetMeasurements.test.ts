// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { measureFile, type IndexFile } from './assetMeasurements'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'measure-'))
  await mkdir(join(root, 'thumbnails'))
  await sharp({ create: { width: 32, height: 32, channels: 3, background: '#888' } })
    .png()
    .toFile(join(root, 'thumbnails', 'cover.png'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

it.each([
  ['只有动画、没有网格', JSON.stringify({ nodes: [{}], animations: [{}] })],
  ['内容损坏', '{"nodes":']
])('模型%s时量不出尺寸，封面照样能用来搜图', async (_, json) => {
  const file = join(root, 'walk.gltf')
  await writeFile(file, json)
  const row = { filePath: file, imgLocalPath: 'thumbnails/cover.png' } as IndexFile
  const result = await measureFile(root, row, true)
  expect(result.facts).toEqual({})
  expect(result.hash).toMatch(/^[a-f0-9]{64}$/)
})
