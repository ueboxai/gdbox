/* eslint-disable @typescript-eslint/explicit-function-return-type -- Plain JavaScript executed directly by Workers. */
// 单线程网页导出模板的镜像。
//
// Godot 只发整包的导出模板（.tpz，近 1 GB，所有平台都在里面）。GDBox 只要其中的
// templates/web_nothreads_release.zip 一个文件。这里按 zip 结构用 Range 请求只读目录和这一项，
// 第一次取到后存进 R2，以后直接给；国内用户也不用直连 GitHub。

import { ApiError } from './common.mjs'

const ENTRY = 'templates/web_nothreads_release.zip'
const TAIL_BYTES = 128 * 1024

/** "4.6.1.stable" / "4.7.beta2" → GitHub 上的标签 "4.6.1-stable" / "4.7-beta2"；4.3 以前没有单线程模板 */
export function releaseTag(version) {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?\.(stable|dev\d+|alpha\d+|beta\d+|rc\d+)$/.exec(version)
  if (!m) return null
  const major = Number(m[1])
  const minor = Number(m[2])
  if (major < 4 || (major === 4 && minor < 3)) return null
  return `${m[1]}.${m[2]}${m[3] && m[3] !== '0' ? '.' + m[3] : ''}-${m[4]}`
}

const tpzUrl = (tag) =>
  `https://github.com/godotengine/godot-builds/releases/download/${tag}/Godot_v${tag}_export_templates.tpz`

async function range(env, url, start, end) {
  const response = await (env.fetch ?? fetch)(url, { headers: { Range: `bytes=${start}-${end}` } })
  if (response.status === 404) throw new ApiError(404, 'template_unavailable')
  if (response.status !== 206) throw new ApiError(502, 'template_fetch_failed')
  const total = Number(/\/(\d+)$/.exec(response.headers.get('Content-Range') || '')?.[1])
  return { bytes: new Uint8Array(await response.arrayBuffer()), total }
}

/** 文件尾部。GitHub 的下载地址不认「最后 N 字节」（bytes=-N 回 501），先取 1 字节拿到总长 */
async function tailOf(env, url) {
  const { total } = await range(env, url, 0, 0)
  if (!Number.isSafeInteger(total) || total < 22) throw new ApiError(502, 'template_fetch_failed')
  return range(env, url, Math.max(0, total - TAIL_BYTES), total - 1)
}

const u16 = (b, o) => b[o] | (b[o + 1] << 8)
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0
const u64 = (b, o) => u32(b, o) + u32(b, o + 4) * 2 ** 32

function findBack(bytes, signature) {
  for (let i = bytes.length - 22; i >= 0; i--) if (u32(bytes, i) === signature) return i
  return -1
}

/** 读 zip 尾部，返回中央目录的 { offset, size } */
function centralDirectory(tail, total) {
  const eocd = findBack(tail, 0x06054b50)
  if (eocd < 0) throw new ApiError(502, 'template_fetch_failed')
  let size = u32(tail, eocd + 12)
  let offset = u32(tail, eocd + 16)
  if (offset === 0xffffffff || size === 0xffffffff) {
    const locator = eocd - 20
    if (locator < 0 || u32(tail, locator) !== 0x07064b50)
      throw new ApiError(502, 'template_fetch_failed')
    const zip64At = u64(tail, locator + 8) - (total - tail.length)
    if (zip64At < 0 || u32(tail, zip64At) !== 0x06064b50)
      throw new ApiError(502, 'template_fetch_failed')
    size = u64(tail, zip64At + 40)
    offset = u64(tail, zip64At + 48)
  }
  return { offset, size }
}

/** 在中央目录里找那一项：{ method, compressedSize, localOffset } */
export function findEntry(directory, name) {
  const want = new TextEncoder().encode(name)
  let p = 0
  while (p + 46 <= directory.length && u32(directory, p) === 0x02014b50) {
    const method = u16(directory, p + 10)
    let compressedSize = u32(directory, p + 20)
    let uncompressedSize = u32(directory, p + 24)
    const nameLength = u16(directory, p + 28)
    const extraLength = u16(directory, p + 30)
    const commentLength = u16(directory, p + 32)
    let localOffset = u32(directory, p + 42)
    const entryName = directory.subarray(p + 46, p + 46 + nameLength)
    if (entryName.length === want.length && entryName.every((b, i) => b === want[i])) {
      // zip64 扩展字段：只有标成 0xffffffff 的那几项才出现在里面，顺序固定
      let q = p + 46 + nameLength
      const extraEnd = q + extraLength
      while (q + 4 <= extraEnd) {
        const id = u16(directory, q)
        const len = u16(directory, q + 2)
        if (id === 0x0001) {
          let r = q + 4
          if (uncompressedSize === 0xffffffff) {
            uncompressedSize = u64(directory, r)
            r += 8
          }
          if (compressedSize === 0xffffffff) {
            compressedSize = u64(directory, r)
            r += 8
          }
          if (localOffset === 0xffffffff) localOffset = u64(directory, r)
        }
        q += 4 + len
      }
      return { method, compressedSize, uncompressedSize, localOffset }
    }
    p += 46 + nameLength + extraLength + commentLength
  }
  return null
}

export async function extractTemplate(env, tag) {
  const url = tpzUrl(tag)
  const tail = await tailOf(env, url)
  const cd = centralDirectory(tail.bytes, tail.total)
  const tailStart = tail.total - tail.bytes.length
  const directory =
    cd.offset >= tailStart
      ? tail.bytes.subarray(cd.offset - tailStart, cd.offset - tailStart + cd.size)
      : (await range(env, url, cd.offset, cd.offset + cd.size - 1)).bytes
  const entry = findEntry(directory, ENTRY)
  if (!entry) throw new ApiError(404, 'template_unavailable')
  const header = (await range(env, url, entry.localOffset, entry.localOffset + 29)).bytes
  if (u32(header, 0) !== 0x04034b50) throw new ApiError(502, 'template_fetch_failed')
  const dataStart = entry.localOffset + 30 + u16(header, 26) + u16(header, 28)
  const data = (await range(env, url, dataStart, dataStart + entry.compressedSize - 1)).bytes
  if (entry.method === 0) return data
  if (entry.method !== 8) throw new ApiError(502, 'template_fetch_failed')
  const inflated = new Response(
    new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  )
  const out = new Uint8Array(await inflated.arrayBuffer())
  if (out.length !== entry.uncompressedSize) throw new ApiError(502, 'template_fetch_failed')
  return out
}

export async function serveTemplate(env, version) {
  const tag = releaseTag(version)
  if (!tag) throw new ApiError(404, 'template_unavailable')
  const key = `templates/${tag}/web_nothreads_release.zip`
  let object = await env.FILES.get(key)
  if (!object) {
    await env.FILES.put(key, await extractTemplate(env, tag))
    object = await env.FILES.get(key)
  }
  return new Response(object.body, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Length': String(object.size),
      'Cache-Control': 'public, max-age=86400'
    }
  })
}
