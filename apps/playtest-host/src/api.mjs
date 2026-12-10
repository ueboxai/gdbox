/* eslint-disable @typescript-eslint/explicit-function-return-type -- Plain JavaScript executed directly by Workers. */
// 管理接口：GDBox 用用户的 Box Plan Key 调。协议见 ../README.md。

import { authenticate, isPaid } from './account.mjs'
import {
  ApiError,
  KEEP_VERSIONS,
  dayOf,
  PART_BYTES,
  SHA256,
  json,
  limitsFor,
  nowSec,
  randomLabel
} from './common.mjs'
import { parseFiles } from './files.mjs'
import { MIRRORED, completeMirror, mirrorEnabled, startMirror } from './mirror.mjs'
import { RULES_VERSION } from './rules.mjs'
import { serveTemplate } from './templates.mjs'

const ID = '[0-9a-f-]{36}'

async function body(request) {
  try {
    return await request.json()
  } catch {
    throw new ApiError(400, 'invalid_request')
  }
}

/** 本机联调时用 PLAY_SCHEME=http、PLAY_PORT 拼出 http://<子域名>.localhost:端口/ */
const playUrl = (env, host) =>
  `${env.PLAY_SCHEME || 'https'}://${host}.${env.PLAY_DOMAIN}${env.PLAY_PORT ? ':' + env.PLAY_PORT : ''}/`

function gameStatus(game) {
  if (game.takedown_reason) return 'taken_down'
  if (game.suspended_at) return 'suspended'
  if (game.paused_at) return 'paused'
  return game.live_version ? 'live' : 'empty'
}

async function playCounts(env, gameId) {
  const since = dayOf(nowSec(env) - 6 * 24 * 60 * 60)
  const row = await env.DB.prepare(
    'SELECT COALESCE(SUM(n), 0) AS total, COALESCE(SUM(CASE WHEN day >= ? THEN n ELSE 0 END), 0) AS recent ' +
      'FROM plays WHERE game_id = ?'
  )
    .bind(since, gameId)
    .first()
  return { total: row?.total ?? 0, last_7_days: row?.recent ?? 0 }
}

/** 当前版本的引擎和游戏包都进了国内镜像：'on'；还没有：'off'；没配镜像：null */
async function mirrorState(env, versionId) {
  if (!mirrorEnabled(env) || !versionId) return null
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS files, COUNT(m.sha256) AS mirrored FROM version_files f ' +
      'LEFT JOIN mirrors m ON m.sha256 = f.sha256 WHERE f.version_id = ? AND f.name IN (?, ?)'
  )
    .bind(versionId, ...MIRRORED)
    .first()
  return row && row.files > 0 && row.files === row.mirrored ? 'on' : 'off'
}

async function gameView(env, game) {
  const { results } = await env.DB.prepare(
    'SELECT id, published_at, bytes, label, note FROM versions WHERE game_id = ? AND published_at IS NOT NULL ' +
      'ORDER BY published_at DESC'
  )
    .bind(game.id)
    .all()
  return {
    id: game.id,
    project_key: game.project_key,
    title: game.title,
    url: playUrl(env, game.host),
    status: gameStatus(game),
    live_version: game.live_version,
    published_at: game.published_at || null,
    delete_after: game.delete_after,
    takedown_reason: game.takedown_reason,
    plays: await playCounts(env, game.id),
    mirror: await mirrorState(env, game.live_version),
    versions: results.map((v) => ({
      id: v.id,
      published_at: v.published_at,
      bytes: v.bytes,
      label: v.label ?? null,
      note: v.note ?? null,
      live: v.id === game.live_version
    }))
  }
}

async function ownGame(env, account, id) {
  const game = await env.DB.prepare('SELECT * FROM games WHERE id = ? AND user_id = ?')
    .bind(id, account.userId)
    .first()
  if (!game) throw new ApiError(404, 'not_found')
  return game
}

function assertWritable(game) {
  if (game.takedown_reason) throw new ApiError(403, 'taken_down', { reason: game.takedown_reason })
  if (game.suspended_at) throw new ApiError(403, 'suspended', { delete_after: game.delete_after })
}

const rulesUrl = (env) =>
  `${env.PLAY_SCHEME || 'https'}://${env.PLAY_DOMAIN}${env.PLAY_PORT ? ':' + env.PLAY_PORT : ''}/rules`

async function rulesAccepted(env, account) {
  const row = await env.DB.prepare('SELECT version FROM rules_accepted WHERE user_id = ?')
    .bind(account.userId)
    .first()
  return row?.version === RULES_VERSION
}

/** 没同意当前版本的发布规范不能发布：GDBox 的发布弹窗里勾一次 */
async function assertRules(env, account) {
  if (!(await rulesAccepted(env, account))) {
    throw new ApiError(403, 'rules_required', { version: RULES_VERSION, url: rulesUrl(env) })
  }
}

async function acceptRules(request, env, account) {
  const version = (await body(request)).version
  if (version !== RULES_VERSION) {
    throw new ApiError(409, 'rules_outdated', { version: RULES_VERSION, url: rulesUrl(env) })
  }
  await env.DB.prepare(
    'INSERT INTO rules_accepted (user_id, version, accepted_at) VALUES (?, ?, ?) ' +
      'ON CONFLICT (user_id) DO UPDATE SET version = excluded.version, accepted_at = excluded.accepted_at'
  )
    .bind(account.userId, RULES_VERSION, nowSec(env))
    .run()
  return json({ version: RULES_VERSION, accepted: true, url: rulesUrl(env) })
}

async function listGames(env, account) {
  const paid = isPaid(env, account)
  const { results } = await env.DB.prepare(
    'SELECT * FROM games WHERE user_id = ? ORDER BY published_at DESC, created_at DESC'
  )
    .bind(account.userId)
    .all()
  return json({
    tier: paid ? 'paid' : 'free',
    paid_until: account.paidUntil || null,
    limits: limitsFor(env, paid),
    rules: {
      version: RULES_VERSION,
      url: rulesUrl(env),
      accepted: await rulesAccepted(env, account)
    },
    games: await Promise.all(results.map((game) => gameView(env, game)))
  })
}

async function createGame(request, env, account) {
  const input = await body(request)
  const projectKey = typeof input.project_key === 'string' ? input.project_key.trim() : ''
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 100) : ''
  if (!projectKey || projectKey.length > 128 || !title) throw new ApiError(400, 'invalid_request')
  await assertRules(env, account)
  const existing = await env.DB.prepare('SELECT * FROM games WHERE user_id = ? AND project_key = ?')
    .bind(account.userId, projectKey)
    .first()
  if (existing) return json(await gameView(env, existing))
  const limit = limitsFor(env, isPaid(env, account)).games
  const active = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM games WHERE user_id = ? AND suspended_at IS NULL'
  )
    .bind(account.userId)
    .first()
  if (active.n >= limit) throw new ApiError(403, 'games_limit', { limit })
  const game = {
    id: crypto.randomUUID(),
    user_id: account.userId,
    project_key: projectKey,
    title,
    host: randomLabel(),
    live_version: null,
    created_at: nowSec(env),
    published_at: 0,
    suspended_at: null,
    delete_after: null,
    takedown_reason: null
  }
  await env.DB.prepare(
    'INSERT INTO games (id, user_id, project_key, title, host, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  )
    .bind(game.id, game.user_id, game.project_key, game.title, game.host, game.created_at)
    .run()
  return json(await gameView(env, game), 201)
}

/** 每个账号每小时最多建几个版本（每次发布一个）。防的是脚本刷接口，正常改改发发碰不到 */
const publishesPerHour = (env) => {
  const n = Number(env.PUBLISHES_PER_HOUR)
  return Number.isFinite(n) && n > 0 ? n : 30
}

async function assertPublishRate(env, account) {
  const hourAgo = nowSec(env) - 60 * 60
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS n, MIN(v.created_at) AS oldest FROM versions v JOIN games g ON g.id = v.game_id ' +
      'WHERE g.user_id = ? AND v.created_at > ?'
  )
    .bind(account.userId, hourAgo)
    .first()
  const limit = publishesPerHour(env)
  if (row.n >= limit) {
    throw new ApiError(429, 'rate_limited', {
      limit,
      retry_after: Math.max(1, row.oldest + 60 * 60 - nowSec(env))
    })
  }
}

async function createVersion(request, env, account, gameId) {
  const game = await ownGame(env, account, gameId)
  assertWritable(game)
  await assertRules(env, account)
  await assertPublishRate(env, account)
  const input = await body(request)
  const { files, bytes } = parseFiles(input.files)
  const text = (value, max) =>
    typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null
  const label = text(input.label, 32)
  const note = text(input.note, 500)
  const limit = limitsFor(env, isPaid(env, account)).bytes
  if (bytes > limit) throw new ApiError(413, 'too_large', { limit, bytes })
  const id = crypto.randomUUID()
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO versions (id, game_id, created_at, published_at, bytes, label, note) VALUES (?, ?, ?, NULL, ?, ?, ?)'
    ).bind(id, game.id, nowSec(env), bytes, label, note),
    ...files.map((file) =>
      env.DB.prepare(
        'INSERT INTO version_files (version_id, name, sha256, bytes) VALUES (?, ?, ?, ?)'
      ).bind(id, file.name, file.sha256, file.size)
    )
  ])
  const missing = []
  for (const sha of new Set(files.map((file) => file.sha256))) {
    const found = await env.DB.prepare('SELECT 1 AS ok FROM blobs WHERE sha256 = ?')
      .bind(sha)
      .first()
    if (!found) missing.push(sha)
  }
  return json({ version: { id, bytes }, missing, part_bytes: PART_BYTES }, 201)
}

/** 只许传自己草稿里登记过的文件，大小按登记的算：不让人拿这里当免费网盘 */
async function expectedBlob(env, account, sha) {
  if (!SHA256.test(sha)) throw new ApiError(404, 'not_found')
  const row = await env.DB.prepare(
    'SELECT f.bytes AS bytes FROM version_files f JOIN versions v ON v.id = f.version_id ' +
      'JOIN games g ON g.id = v.game_id ' +
      'WHERE f.sha256 = ? AND g.user_id = ? AND v.published_at IS NULL LIMIT 1'
  )
    .bind(sha, account.userId)
    .first()
  if (!row) throw new ApiError(404, 'not_found')
  return row.bytes
}

const blobExists = async (env, sha) =>
  !!(await env.DB.prepare('SELECT 1 AS ok FROM blobs WHERE sha256 = ?').bind(sha).first())

/** 校验过的对象登记进 blobs；同一内容别人刚登记过，就删掉自己这份 */
async function registerBlob(env, sha, key, bytes) {
  const result = await env.DB.prepare(
    'INSERT INTO blobs (sha256, r2_key, bytes, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (sha256) DO NOTHING'
  )
    .bind(sha, key, bytes, nowSec(env))
    .run()
  if (!result.meta?.changes) await env.FILES.delete(key)
}

function contentLength(request, max) {
  const size = Number(request.headers.get('Content-Length'))
  if (!Number.isSafeInteger(size) || size < 1) throw new ApiError(411, 'length_required')
  if (size > max) throw new ApiError(413, 'too_large', { limit: max, bytes: size })
  return size
}

async function putBlob(request, env, account, sha) {
  const bytes = await expectedBlob(env, account, sha)
  if (await blobExists(env, sha)) return new Response(null, { status: 204 })
  if (contentLength(request, PART_BYTES) !== bytes) throw new ApiError(400, 'size_mismatch')
  const key = 'up/' + crypto.randomUUID()
  try {
    // R2 按 sha256 校验，内容对不上会拒收
    await env.FILES.put(key, request.body, { sha256: sha })
  } catch {
    await env.FILES.delete(key)
    throw new ApiError(422, 'blob_mismatch')
  }
  await registerBlob(env, sha, key, bytes)
  return new Response(null, { status: 204 })
}

async function startUpload(env, account, sha) {
  const bytes = await expectedBlob(env, account, sha)
  if (await blobExists(env, sha)) return json({ exists: true })
  const key = 'up/' + crypto.randomUUID()
  const upload = await env.FILES.createMultipartUpload(key)
  await env.DB.prepare(
    'INSERT INTO pending_uploads (upload_id, r2_key, sha256, user_id, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  )
    .bind(upload.uploadId, key, sha, account.userId, bytes, nowSec(env))
    .run()
  return json({ upload_id: upload.uploadId, part_bytes: PART_BYTES }, 201)
}

async function pendingUpload(env, account, sha, uploadId) {
  const row = await env.DB.prepare(
    'SELECT * FROM pending_uploads WHERE upload_id = ? AND sha256 = ? AND user_id = ?'
  )
    .bind(uploadId, sha, account.userId)
    .first()
  if (!row) throw new ApiError(404, 'not_found')
  return row
}

async function uploadPart(request, env, account, sha, uploadId, part) {
  const pending = await pendingUpload(env, account, sha, uploadId)
  const number = Number(part)
  if (!Number.isInteger(number) || number < 1 || number > 10000)
    throw new ApiError(400, 'invalid_part')
  contentLength(request, PART_BYTES)
  const upload = env.FILES.resumeMultipartUpload(pending.r2_key, uploadId)
  const uploaded = await upload.uploadPart(number, request.body)
  return json({ part_number: uploaded.partNumber, etag: uploaded.etag })
}

async function completeUpload(request, env, account, sha, uploadId, hash) {
  const pending = await pendingUpload(env, account, sha, uploadId)
  const parts = (await body(request)).parts
  if (!Array.isArray(parts) || !parts.length) throw new ApiError(400, 'invalid_request')
  const upload = env.FILES.resumeMultipartUpload(pending.r2_key, uploadId)
  const done = () =>
    env.DB.prepare('DELETE FROM pending_uploads WHERE upload_id = ?').bind(uploadId).run()
  const reject = async (code) => {
    await env.FILES.delete(pending.r2_key)
    await done()
    throw new ApiError(422, code)
  }
  let object
  try {
    object = await upload.complete(
      parts.map((p) => ({ partNumber: Number(p.part_number), etag: String(p.etag) }))
    )
  } catch {
    return reject('upload_incomplete')
  }
  if (object.size !== pending.bytes) return reject('size_mismatch')
  // 分片上传没有整文件校验，读回来算一遍：内容按哈希跨用户共用，错一份就是错给所有人
  const stored = await env.FILES.get(pending.r2_key)
  if (!stored || (await hash(stored.body)) !== sha) return reject('blob_mismatch')
  await registerBlob(env, sha, pending.r2_key, pending.bytes)
  await done()
  return new Response(null, { status: 204 })
}

async function pruneVersions(env, game) {
  const { results } = await env.DB.prepare(
    'SELECT id FROM versions WHERE game_id = ? AND published_at IS NOT NULL AND id != ? ' +
      'ORDER BY published_at DESC LIMIT -1 OFFSET ?'
  )
    .bind(game.id, game.live_version, KEEP_VERSIONS - 1)
    .all()
  if (!results.length) return
  await env.DB.batch(
    results.flatMap((row) => [
      env.DB.prepare('DELETE FROM version_files WHERE version_id = ?').bind(row.id),
      env.DB.prepare('DELETE FROM versions WHERE id = ?').bind(row.id)
    ])
  )
}

async function publishVersion(env, account, gameId, versionId) {
  const game = await ownGame(env, account, gameId)
  assertWritable(game)
  const version = await env.DB.prepare('SELECT * FROM versions WHERE id = ? AND game_id = ?')
    .bind(versionId, game.id)
    .first()
  if (!version) throw new ApiError(404, 'not_found')
  const { results: missing } = await env.DB.prepare(
    'SELECT f.name AS name FROM version_files f LEFT JOIN blobs b ON b.sha256 = f.sha256 ' +
      'WHERE f.version_id = ? AND b.sha256 IS NULL'
  )
    .bind(version.id)
    .all()
  if (missing.length)
    throw new ApiError(409, 'missing_files', { names: missing.map((r) => r.name) })
  const now = nowSec(env)
  // 发新版本就是要它上线：下架着的一并重新上架
  await env.DB.batch([
    env.DB.prepare(
      'UPDATE versions SET published_at = COALESCE(published_at, ?) WHERE id = ?'
    ).bind(now, version.id),
    env.DB.prepare(
      'UPDATE games SET live_version = ?, published_at = ?, paused_at = NULL WHERE id = ?'
    ).bind(version.id, now, game.id)
  ])
  const updated = { ...game, live_version: version.id, published_at: now, paused_at: null }
  await pruneVersions(env, updated)
  return json(await gameView(env, updated))
}

async function rollback(request, env, account, gameId) {
  const game = await ownGame(env, account, gameId)
  assertWritable(game)
  const versionId = (await body(request)).version
  const version = await env.DB.prepare(
    'SELECT id FROM versions WHERE id = ? AND game_id = ? AND published_at IS NOT NULL'
  )
    .bind(versionId, game.id)
    .first()
  if (!version) throw new ApiError(404, 'not_found')
  const now = nowSec(env)
  await env.DB.prepare('UPDATE games SET live_version = ?, published_at = ? WHERE id = ?')
    .bind(version.id, now, game.id)
    .run()
  return json(await gameView(env, { ...game, live_version: version.id, published_at: now }))
}

async function rotate(env, account, gameId) {
  const game = await ownGame(env, account, gameId)
  if (game.takedown_reason) throw new ApiError(403, 'taken_down', { reason: game.takedown_reason })
  const host = randomLabel()
  await env.DB.prepare('UPDATE games SET host = ? WHERE id = ?').bind(host, game.id).run()
  return json(await gameView(env, { ...game, host }))
}

/** 下架 / 重新上架：只动链接能不能打开，版本都留着 */
async function setPaused(env, account, gameId, paused) {
  const game = await ownGame(env, account, gameId)
  assertWritable(game)
  if (!paused && !game.live_version) throw new ApiError(409, 'empty')
  const pausedAt = paused ? (game.paused_at ?? nowSec(env)) : null
  await env.DB.prepare('UPDATE games SET paused_at = ? WHERE id = ?').bind(pausedAt, game.id).run()
  return json(await gameView(env, { ...game, paused_at: pausedAt }))
}

/** 删试玩：表里的记录马上删，文件由定时任务按引用回收 */
export async function deleteGameRows(env, gameId) {
  await env.DB.batch([
    env.DB.prepare(
      'DELETE FROM version_files WHERE version_id IN (SELECT id FROM versions WHERE game_id = ?)'
    ).bind(gameId),
    env.DB.prepare('DELETE FROM versions WHERE game_id = ?').bind(gameId),
    env.DB.prepare('DELETE FROM plays WHERE game_id = ?').bind(gameId),
    env.DB.prepare('DELETE FROM games WHERE id = ?').bind(gameId)
  ])
}

async function stopGame(env, account, gameId) {
  const game = await ownGame(env, account, gameId)
  await deleteGameRows(env, game.id)
  return new Response(null, { status: 204 })
}

/** 返回 null 表示不是 API 路径 */
export async function handleApi(request, env, path, hash) {
  const method = request.method
  let m
  if (
    method === 'GET' &&
    (m = /^\/v1\/templates\/([^/]+)\/web_nothreads_release\.zip$/.exec(path))
  ) {
    return serveTemplate(env, decodeURIComponent(m[1]))
  }
  if (!path.startsWith('/v1/')) return null
  const account = await authenticate(request, env)
  if (path === '/v1/rules' && method === 'POST') return acceptRules(request, env, account)
  if (path === '/v1/playtests') {
    if (method === 'GET') return listGames(env, account)
    if (method === 'POST') return createGame(request, env, account)
  }
  if ((m = new RegExp(`^/v1/playtests/(${ID})$`).exec(path)) && method === 'DELETE') {
    return stopGame(env, account, m[1])
  }
  if ((m = new RegExp(`^/v1/playtests/(${ID})/versions$`).exec(path)) && method === 'POST') {
    return createVersion(request, env, account, m[1])
  }
  if (
    (m = new RegExp(`^/v1/playtests/(${ID})/versions/(${ID})/publish$`).exec(path)) &&
    method === 'POST'
  ) {
    return publishVersion(env, account, m[1], m[2])
  }
  if ((m = new RegExp(`^/v1/playtests/(${ID})/rollback$`).exec(path)) && method === 'POST') {
    return rollback(request, env, account, m[1])
  }
  if ((m = new RegExp(`^/v1/playtests/(${ID})/rotate$`).exec(path)) && method === 'POST') {
    return rotate(env, account, m[1])
  }
  if ((m = new RegExp(`^/v1/playtests/(${ID})/(pause|resume)$`).exec(path)) && method === 'POST') {
    return setPaused(env, account, m[1], m[2] === 'pause')
  }
  if ((m = /^\/v1\/mirror\/([0-9a-f]{64})$/.exec(path)) && method === 'POST') {
    // 没带大小也先回 exists / enabled，到真要上传时才要大小
    const input = await request.json().catch(() => ({}))
    const bytes = input?.bytes === undefined ? undefined : Number(input.bytes)
    return json(await startMirror(env, account, m[1], bytes))
  }
  if (
    (m = /^\/v1\/mirror\/([0-9a-f]{64})\/([0-9a-f-]{36})\/complete$/.exec(path)) &&
    method === 'POST'
  ) {
    return json(await completeMirror(env, account, m[1], m[2]))
  }
  if ((m = /^\/v1\/blobs\/([0-9a-f]{64})$/.exec(path)) && method === 'PUT') {
    return putBlob(request, env, account, m[1])
  }
  if ((m = /^\/v1\/blobs\/([0-9a-f]{64})\/uploads$/.exec(path)) && method === 'POST') {
    return startUpload(env, account, m[1])
  }
  if (
    (m = /^\/v1\/blobs\/([0-9a-f]{64})\/uploads\/([^/]+)\/(\d+)$/.exec(path)) &&
    method === 'PUT'
  ) {
    return uploadPart(request, env, account, m[1], decodeURIComponent(m[2]), m[3])
  }
  if (
    (m = /^\/v1\/blobs\/([0-9a-f]{64})\/uploads\/([^/]+)\/complete$/.exec(path)) &&
    method === 'POST'
  ) {
    return completeUpload(request, env, account, m[1], decodeURIComponent(m[2]), hash)
  }
  throw new ApiError(404, 'not_found')
}
