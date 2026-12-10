/* eslint-disable @typescript-eslint/explicit-function-return-type -- Plain JavaScript executed directly by Workers. */
// 国内镜像：大陆玩家从国内对象存储（S3 兼容，MIRROR_*）下载引擎和游戏包，Cloudflare 到大陆太慢
// （2026-12-10 小米真机实测 9 MB 引擎 133 秒）。
//
// - 谁上传：作者的 GDBox 发布完后直接传到国内桶（Cloudflare 往国内上传 10 MB 要 80 秒，作者在国内直传快）。
// - 防掉包：GDBox 只能传到一次性的临时位置（up/<随机>），服务端从国内桶下载回来解压、核对 SHA-256，
//   对上了才在桶内复制到正式位置（b/<sha256>）。正式位置只有服务端写，所以按内容共用（比如同一版引擎）也安全。
// - 存的是 gzip 压缩过的内容，带 Content-Encoding: gzip，浏览器自己解压；正式位置的内容不再变，长缓存。
// - 没配 MIRROR_* 就整个不启用。

import { ApiError, SHA256, nowSec } from './common.mjs'

/** 哪些文件值得走国内镜像：大的这两个。网页、js 小，从 Cloudflare 取就行 */
export const MIRRORED = ['index.wasm', 'index.pck']
const TYPES = { 'index.wasm': 'application/wasm', 'index.pck': 'application/octet-stream' }
/** 临时位置的预签名地址多久有效 */
const UPLOAD_SECONDS = 30 * 60

export const mirrorEnabled = (env) =>
  !!(
    env.MIRROR_S3_ENDPOINT &&
    env.MIRROR_S3_BUCKET &&
    env.MIRROR_S3_ACCESS_KEY_ID &&
    env.MIRROR_S3_SECRET_ACCESS_KEY &&
    env.MIRROR_PUBLIC_BASE
  )

const prefix = (env) => (env.MIRROR_PREFIX || 'gdbox/play').replace(/\/+$/, '')
const host = (env) => env.MIRROR_S3_ENDPOINT.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
const region = (env) => env.MIRROR_S3_REGION || 'us-east-1'
const mirrorFetch = (env) => env.MIRROR_FETCH ?? fetch

export const finalKey = (env, sha) => `${prefix(env)}/b/${sha}`
export const publicUrl = (env, key) => `${env.MIRROR_PUBLIC_BASE.replace(/\/+$/, '')}/${key}`

// ── SigV4（WebCrypto）───────────────────────────────────────────────────────

const encoder = new TextEncoder()
const hex = (buf) =>
  Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
const sha256hex = async (text) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
async function hmac(key, data) {
  const k = await crypto.subtle.importKey(
    'raw',
    typeof key === 'string' ? encoder.encode(key) : key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  return crypto.subtle.sign('HMAC', k, encoder.encode(data))
}
async function signingKey(env, day) {
  let k = await hmac('AWS4' + env.MIRROR_S3_SECRET_ACCESS_KEY, day)
  k = await hmac(k, region(env))
  k = await hmac(k, 's3')
  return hmac(k, 'aws4_request')
}
const stamp = (env) => {
  const iso = new Date(nowSec(env) * 1000).toISOString().replace(/[:-]|\.\d{3}/g, '')
  return { amzDate: iso, day: iso.slice(0, 8) }
}
const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/')

/**
 * 预签名 PUT。签上 host 和内容长度：只能传申报的那么大，不能拿临时位置当网盘传任意大的文件。
 * 内容不签，靠服务端下载回来核对。
 */
export async function presignPut(env, key, bytes) {
  const { amzDate, day } = stamp(env)
  const scope = `${day}/${region(env)}/s3/aws4_request`
  const path = `/${env.MIRROR_S3_BUCKET}/${encodePath(key)}`
  const query = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${env.MIRROR_S3_ACCESS_KEY_ID}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(UPLOAD_SECONDS),
    'X-Amz-SignedHeaders': 'content-length;host'
  })
  query.sort()
  const qs = query.toString().replace(/\+/g, '%20')
  const canonical = [
    'PUT',
    path,
    qs,
    `content-length:${bytes}\nhost:${host(env)}\n`,
    'content-length;host',
    'UNSIGNED-PAYLOAD'
  ].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256hex(canonical)].join('\n')
  const signature = hex(await hmac(await signingKey(env, day), toSign))
  return `https://${host(env)}${path}?${qs}&X-Amz-Signature=${signature}`
}

/** 服务端自己发的带签名请求（复制、删除） */
async function signedRequest(env, method, key, headers = {}) {
  const { amzDate, day } = stamp(env)
  const scope = `${day}/${region(env)}/s3/aws4_request`
  const path = `/${env.MIRROR_S3_BUCKET}/${encodePath(key)}`
  const payloadHash = await sha256hex('')
  const all = {
    ...headers,
    host: host(env),
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate
  }
  const names = Object.keys(all)
    .map((n) => n.toLowerCase())
    .sort()
  const value = (n) => String(all[Object.keys(all).find((k) => k.toLowerCase() === n)]).trim()
  const canonical = [
    method,
    path,
    '',
    names.map((n) => `${n}:${value(n)}\n`).join(''),
    names.join(';'),
    payloadHash
  ].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256hex(canonical)].join('\n')
  const signature = hex(await hmac(await signingKey(env, day), toSign))
  const requestHeaders = { ...all }
  delete requestHeaders.host
  requestHeaders.Authorization = `AWS4-HMAC-SHA256 Credential=${env.MIRROR_S3_ACCESS_KEY_ID}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`
  return mirrorFetch(env)(`https://${host(env)}${path}`, { method, headers: requestHeaders })
}

export const deleteObject = (env, key) => signedRequest(env, 'DELETE', key)

// ── 接口 ────────────────────────────────────────────────────────────────────

/** 这个文件是不是当前账号某个试玩里登记过的大文件：只给自己的文件开上传 */
async function ownFile(env, account, sha) {
  if (!SHA256.test(sha)) throw new ApiError(404, 'not_found')
  // 被下架的试玩不再给它上镜像
  const row = await env.DB.prepare(
    'SELECT f.name AS name, f.bytes AS bytes FROM version_files f JOIN versions v ON v.id = f.version_id ' +
      'JOIN games g ON g.id = v.game_id WHERE f.sha256 = ? AND g.user_id = ? AND f.name IN (?, ?) ' +
      'AND g.takedown_reason IS NULL LIMIT 1'
  )
    .bind(sha, account.userId, ...MIRRORED)
    .first()
  if (!row) throw new ApiError(404, 'not_found')
  return row
}

/** gzip 偶尔会比原文件大一点（已经压过的内容），留 1% 加 64 KB 的余量 */
const maxCompressed = (bytes) => Math.ceil(bytes * 1.01) + 64 * 1024

const mirrored = async (env, sha) =>
  !!(await env.DB.prepare('SELECT 1 AS ok FROM mirrors WHERE sha256 = ?').bind(sha).first())

/**
 * POST /v1/mirror/{sha} `{bytes}`：已经有了回 {exists:true}；没有就给一个临时位置的上传地址，
 * 只能传 `bytes` 那么大（gzip 后的大小，不能比原文件大多少）
 */
export async function startMirror(env, account, sha, bytes) {
  if (!mirrorEnabled(env)) return { enabled: false }
  const file = await ownFile(env, account, sha)
  if (await mirrored(env, sha)) return { exists: true }
  // 只问有没有（GDBox 压缩之前先问一次，有了就不用压）
  if (bytes === undefined) return { exists: false }
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxCompressed(file.bytes)) {
    throw new ApiError(413, 'too_large', { limit: maxCompressed(file.bytes), bytes })
  }
  const id = crypto.randomUUID()
  const key = `${prefix(env)}/up/${id}`
  await env.DB.prepare(
    'INSERT INTO mirror_uploads (id, sha256, staging_key, user_id, created_at) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(id, sha, key, account.userId, nowSec(env))
    .run()
  return { upload_id: id, url: await presignPut(env, key, bytes), encoding: 'gzip' }
}

/** 下载回来解压，算 SHA-256 */
async function gunzipHash(response) {
  const plain = response.body.pipeThrough(new DecompressionStream('gzip'))
  if (typeof crypto.DigestStream === 'function') {
    const digest = new crypto.DigestStream('SHA-256')
    await plain.pipeTo(digest)
    return hex(await digest.digest)
  }
  return hex(await crypto.subtle.digest('SHA-256', await new Response(plain).arrayBuffer()))
}

/**
 * POST /v1/mirror/{sha}/{upload_id}/complete：核对临时位置的内容，对上了复制到正式位置。
 * 对不上、没传上都删掉临时文件，回错误码；GDBox 不重试也没关系，玩家照样从 Cloudflare 下载。
 */
export async function completeMirror(env, account, sha, uploadId) {
  if (!mirrorEnabled(env)) return { enabled: false }
  const upload = await env.DB.prepare(
    'SELECT * FROM mirror_uploads WHERE id = ? AND sha256 = ? AND user_id = ?'
  )
    .bind(uploadId, sha, account.userId)
    .first()
  if (!upload) throw new ApiError(404, 'not_found')
  const { name } = await ownFile(env, account, sha)
  const cleanup = async () => {
    await deleteObject(env, upload.staging_key).catch(() => {})
    await env.DB.prepare('DELETE FROM mirror_uploads WHERE id = ?').bind(uploadId).run()
  }
  if (await mirrored(env, sha)) {
    await cleanup()
    return { exists: true }
  }
  const got = await mirrorFetch(env)(publicUrl(env, upload.staging_key), {
    headers: { 'Accept-Encoding': 'identity' }
  })
  if (!got.ok || !got.body) {
    await cleanup()
    throw new ApiError(409, 'mirror_missing')
  }
  const bytes = Number(got.headers.get('Content-Length')) || 0
  let actual
  try {
    actual = await gunzipHash(got)
  } catch {
    actual = null
  }
  if (actual !== sha) {
    await cleanup()
    throw new ApiError(422, 'mirror_mismatch')
  }
  const key = finalKey(env, sha)
  const copied = await signedRequest(env, 'PUT', key, {
    'x-amz-copy-source': `/${env.MIRROR_S3_BUCKET}/${encodePath(upload.staging_key)}`,
    'x-amz-metadata-directive': 'REPLACE',
    'content-type': TYPES[name] ?? 'application/octet-stream',
    'content-encoding': 'gzip',
    'cache-control': 'public, max-age=31536000, immutable'
  })
  if (!copied.ok) {
    await cleanup()
    throw new ApiError(502, 'mirror_copy_failed', { status: copied.status })
  }
  await env.DB.prepare(
    'INSERT INTO mirrors (sha256, object_key, bytes, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (sha256) DO NOTHING'
  )
    .bind(sha, key, bytes, nowSec(env))
    .run()
  await cleanup()
  return { mirrored: true }
}

/**
 * 给大陆玩家的网页：把 index.wasm / index.pck 的下载换到国内桶。国内桶 8 秒内没回应或出错，
 * 退回原来的地址，所以镜像出问题最多是慢，不会打不开。
 */
export function mirrorScript(map) {
  return (
    '<script>(function () {' +
    `var m = ${JSON.stringify(map)}; var f = window.fetch;` +
    'window.fetch = function (input, init) {' +
    'try { var u = new URL(typeof input === "string" ? input : input.url, location.href);' +
    'var alt = u.origin === location.origin && m[u.pathname.split("/").pop()];' +
    'if (alt) { var c = new AbortController(); var t = setTimeout(function () { c.abort() }, 8000);' +
    'return f(alt, { signal: c.signal }).then(function (r) { clearTimeout(t); if (!r.ok) throw 0;' +
    'if (alt === m["index.pck"] && navigator.sendBeacon) navigator.sendBeacon("/__play"); return r })' +
    '.catch(function () { clearTimeout(t); return f(input, init) }) } } catch (e) {}' +
    'return f(input, init) } })();</script>'
  )
}

/** 这个版本里已经上了国内镜像的文件 → 网页里换的地址 */
export async function mirrorMap(env, versionId) {
  if (!mirrorEnabled(env)) return {}
  const { results } = await env.DB.prepare(
    'SELECT f.name AS name, m.object_key AS key FROM version_files f JOIN mirrors m ON m.sha256 = f.sha256 ' +
      'WHERE f.version_id = ? AND f.name IN (?, ?)'
  )
    .bind(versionId, ...MIRRORED)
    .all()
  return Object.fromEntries(results.map((r) => [r.name, publicUrl(env, r.key)]))
}

/**
 * 定时任务：没人引用的镜像删掉；只被已下架试玩引用的镜像马上删（不等一天）；
 * 一小时还没核对完的临时上传删掉。
 */
export async function collectMirrors(env, now) {
  if (!mirrorEnabled(env)) return
  const { results: takenDown } = await env.DB.prepare(
    'SELECT m.sha256 AS sha256, m.object_key AS object_key FROM mirrors m WHERE ' +
      'EXISTS (SELECT 1 FROM version_files f JOIN versions v ON v.id = f.version_id JOIN games g ON g.id = v.game_id ' +
      'WHERE f.sha256 = m.sha256 AND g.takedown_reason IS NOT NULL) AND NOT EXISTS ' +
      '(SELECT 1 FROM version_files f JOIN versions v ON v.id = f.version_id JOIN games g ON g.id = v.game_id ' +
      'WHERE f.sha256 = m.sha256 AND g.takedown_reason IS NULL) LIMIT 100'
  ).all()
  for (const row of takenDown) {
    const res = await deleteObject(env, row.object_key).catch(() => null)
    if (res && (res.ok || res.status === 404)) {
      await env.DB.prepare('DELETE FROM mirrors WHERE sha256 = ?').bind(row.sha256).run()
    }
  }
  const { results: stale } = await env.DB.prepare(
    'SELECT id, staging_key FROM mirror_uploads WHERE created_at < ? LIMIT 100'
  )
    .bind(now - 60 * 60)
    .all()
  for (const row of stale) {
    await deleteObject(env, row.staging_key).catch(() => {})
    await env.DB.prepare('DELETE FROM mirror_uploads WHERE id = ?').bind(row.id).run()
  }
  const { results: unused } = await env.DB.prepare(
    'SELECT sha256, object_key FROM mirrors WHERE created_at < ? AND NOT EXISTS ' +
      '(SELECT 1 FROM version_files f WHERE f.sha256 = mirrors.sha256) LIMIT 100'
  )
    .bind(now - 24 * 60 * 60)
    .all()
  for (const row of unused) {
    const res = await deleteObject(env, row.object_key).catch(() => null)
    if (res && (res.ok || res.status === 404)) {
      await env.DB.prepare('DELETE FROM mirrors WHERE sha256 = ?').bind(row.sha256).run()
    }
  }
}
