/* eslint-disable @typescript-eslint/explicit-function-return-type -- Plain JavaScript executed directly by Workers. */
// 各模块共用的小工具：时间、出错、额度、随机串、哈希。

const MB = 1024 * 1024

/** 单次请求体的上限。Worker 按区域套餐限 100 MB，留出余量；更大的文件走分片 */
export const PART_BYTES = 90 * MB

/** 每个试玩保留几个已发布版本可回滚 */
export const KEEP_VERSIONS = 5

/** 套餐到期后，多出来的试玩保留几天 */
export const GRACE_SECONDS = 7 * 24 * 60 * 60

export class ApiError extends Error {
  constructor(status, code, detail = {}) {
    super(code)
    this.status = status
    this.code = code
    this.detail = detail
  }
}

/** 秒。测试里用 env.NOW 固定时间 */
export const nowSec = (env) =>
  env.NOW !== undefined ? Number(env.NOW) : Math.floor(Date.now() / 1000)

/** UTC 日期。打开次数按它分天 */
export const dayOf = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10)

const num = (value, fallback) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** 额度只在服务端判：GDBox 从列表接口读，不写死数字 */
export function limitsFor(env, paid) {
  return paid
    ? { games: num(env.PAID_GAMES, 10), bytes: num(env.PAID_BYTES, 500 * MB) }
    : { games: num(env.FREE_GAMES, 1), bytes: num(env.FREE_BYTES, 100 * MB) }
}

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  })

export const errorResponse = (error) =>
  json({ error: { code: error.code, ...error.detail } }, error.status)

const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('')

export async function sha256Hex(text) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
}

/** 整个流的 SHA-256。Workers 有流式的 DigestStream；没有时（测试）整段读进内存再算 */
export async function hashStream(stream) {
  if (typeof crypto.DigestStream === 'function') {
    const digest = new crypto.DigestStream('SHA-256')
    await stream.pipeTo(digest)
    return hex(await digest.digest)
  }
  return hex(await crypto.subtle.digest('SHA-256', await new Response(stream).arrayBuffer()))
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

/** 16 字节随机数的 base32：26 个字符、128 位，猜不到，能当子域名 */
export function randomLabel() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31]
  return out
}

export const SHA256 = /^[0-9a-f]{64}$/
