/* eslint-disable @typescript-eslint/explicit-function-return-type -- Plain JavaScript executed directly by Workers. */
// 只收 Godot 网页导出该有的文件：index.html、index.js、index.wasm、index.pck，
// 外加导出时一起生成的图标、音频 worklet、GDBox 自检时截的封面（index.cover.jpg），名字都以 index. 开头。

import { ApiError, SHA256 } from './common.mjs'

const NAME = /^index(?:\.[a-z0-9_-]+)*\.(?:html|js|wasm|pck|png|jpg)$/
const REQUIRED = ['index.html', 'index.js', 'index.wasm', 'index.pck']
const MAX_FILES = 32

export const isServedName = (name) =>
  typeof name === 'string' && name.length <= 64 && NAME.test(name)

const TYPES = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  wasm: 'application/wasm',
  pck: 'application/octet-stream',
  png: 'image/png',
  jpg: 'image/jpeg'
}

export const contentType = (name) =>
  TYPES[name.slice(name.lastIndexOf('.') + 1)] ?? 'application/octet-stream'

/** 校验 GDBox 交来的文件清单，返回 { files, bytes } */
export function parseFiles(input) {
  if (!Array.isArray(input) || !input.length || input.length > MAX_FILES) {
    throw new ApiError(400, 'invalid_files')
  }
  const seen = new Set()
  let bytes = 0
  const files = input.map((file) => {
    const name = file?.name
    const size = file?.size
    const sha256 = file?.sha256
    if (!isServedName(name) || seen.has(name)) throw new ApiError(400, 'invalid_files', { name })
    if (!Number.isSafeInteger(size) || size < 1) throw new ApiError(400, 'invalid_files', { name })
    if (typeof sha256 !== 'string' || !SHA256.test(sha256)) {
      throw new ApiError(400, 'invalid_files', { name })
    }
    seen.add(name)
    bytes += size
    return { name, size, sha256 }
  })
  const missing = REQUIRED.filter((name) => !seen.has(name))
  if (missing.length) throw new ApiError(400, 'invalid_files', { missing })
  return { files, bytes }
}
