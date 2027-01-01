import type { AssetFacts } from '../../../shared/assetDiscovery'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { open, stat, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { gltfInfo, readGlbJson, type Gltf } from '../../godot/aigc/glb'
import { thumbnailFilenameOf } from './vaultThumbnailRefs'
import sharp from 'sharp'

export interface IndexFile {
  id: number
  assetKey: string
  filePath: string | null
  originPath: string | null
  imgLocalPath: string | null
  customPoster: string | null
  assetName: string
  version: number
  priority: number
}
export interface FileEvidence {
  facts: AssetFacts
  image?: Uint8Array
  hash?: string
}
/** glTF 的单位是米、Y 轴朝上；索引里按厘米记，`zCm` 一律是高度 */
export function measureModel(gltf: Gltf): AssetFacts {
  const info = gltfInfo(gltf)
  const cm = (meters: number): number | undefined => Math.round(meters * 1000) / 10 || undefined
  return {
    xCm: cm(info.size[0]),
    yCm: cm(info.size[2]),
    zCm: cm(info.size[1]),
    triangles: info.triangles,
    vertices: info.vertices,
    materials: info.materials
  }
}

/** 只读描述部分，不把贴图和顶点数据也读进来。模型常有几百兆 */
async function readModel(path: string): Promise<Gltf> {
  if (/\.gltf$/i.test(path)) return JSON.parse(await readFile(path, 'utf8')) as Gltf
  const file = await open(path)
  try {
    const head = Buffer.alloc(20)
    await file.read(head, 0, 20, 0)
    const length = head.toString('ascii', 0, 4) === 'glTF' ? head.readUInt32LE(12) : 0
    const { size } = await file.stat()
    const json = Buffer.alloc(Math.max(0, Math.min(length, size - 20)))
    await file.read(json, 0, json.length, 20)
    return readGlbJson(Buffer.concat([head, json]))
  } finally {
    await file.close()
  }
}
const raster = /\.(png|jpe?g|webp|bmp|gif|tiff?|avif)$/i
async function resolveFile(root: string, row: IndexFile): Promise<string | undefined> {
  for (const file of [row.filePath, row.originPath]) {
    if (!file || /^(?:[\\/]{2}|[a-z]+:\/\/)/i.test(file) || file.split(/[\\/]/).includes('..'))
      continue
    for (const path of isAbsolute(file)
      ? [file]
      : [resolve(root, file), resolve(root, 'assetData', file)]) {
      if ((await stat(path).catch(() => null))?.isFile()) return path
    }
  }
  return undefined
}
async function preview(input: Uint8Array | string): Promise<Buffer | undefined> {
  try {
    if (typeof input === 'string' && !raster.test(input)) return
    return await sharp(input, { limitInputPixels: 64000000 })
      .rotate()
      .resize(320, 320, { fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer()
  } catch {
    return undefined
  }
}
export async function measureFile(
  root: string,
  row: IndexFile,
  visual: boolean
): Promise<FileEvidence> {
  let facts: AssetFacts = {}
  let image: Buffer | undefined
  const path = await resolveFile(root, row)
  if (visual) {
    for (const field of [row.customPoster, row.imgLocalPath]) {
      const file = thumbnailFilenameOf(field)
      if (!file || basename(file) !== file || file.includes(':')) continue
      image = await preview(join(root, 'thumbnails', file))
      if (image) break
    }
  }
  if (path && /\.(?:glb|gltf)$/i.test(path)) {
    // 只有骨骼动画、没有网格的文件量不出尺寸；封面照样要留，不然以图搜图找不到它
    facts = await readModel(path)
      .then(measureModel)
      .catch(() => ({}))
  } else if (path && raster.test(path)) {
    const meta = await sharp(path)
      .metadata()
      .catch(() => null)
    if (meta?.width && meta.height) facts.pixels = Math.max(meta.width, meta.height)
    if (visual && !image) image = await preview(path)
  }
  return {
    facts,
    image,
    hash: image ? createHash('sha256').update(image).digest('hex') : undefined
  }
}
/** 参考图先缩到和索引预览图一样大。编码器不收 2000 万像素以上的图，手机照片常常超过 */
export async function shrinkPicture(data: string): Promise<string> {
  const small = await preview(Buffer.from(data, 'base64'))
  if (!small) throw new Error('invalidImage')
  return small.toString('base64')
}
export async function localPicture(path: string): Promise<string> {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || !raster.test(path))
    throw new Error('invalidImage')
  const info = await stat(path)
  if (!info.isFile() || info.size > 12 * 1024 * 1024) throw new Error('invalidImage')
  return shrinkPicture((await readFile(path)).toString('base64'))
}
