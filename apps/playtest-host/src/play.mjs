/* eslint-disable @typescript-eslint/explicit-function-return-type -- Plain JavaScript executed directly by Workers. */
// 试玩页面：<随机串>.<试玩域名>/ 出当前版本的 index.html，同目录出其余文件。
// 每个试玩一个子域名：游戏的存档（IndexedDB）按来源隔开，作者的脚本也碰不到别的试玩。

import { dayOf, nowSec, sha256Hex } from './common.mjs'
import { contentType, isServedName } from './files.mjs'
import { mirrorMap, mirrorScript } from './mirror.mjs'
import { rulesHtml } from './rules.mjs'

const PAGE_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
}

function page(status, title, lines) {
  const html =
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    `<title>${title}</title><body style="font:16px system-ui;margin:3em auto;max-width:36em;padding:0 1em">` +
    lines.map((line) => `<p>${line}</p>`).join('') +
    '</body>'
  return new Response(html, {
    status,
    headers: {
      ...PAGE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  })
}

const stopped = () =>
  page(410, 'GDBox', ['这个试玩已停止。', 'This playtest is no longer available.'])

function landing(env) {
  const lines = ['这里是 GDBox 用户发布的游戏试玩。', 'Game playtests published by GDBox users.']
  if (env.REPORT_EMAIL) {
    lines.push(`举报 / Report: <a href="mailto:${env.REPORT_EMAIL}">${env.REPORT_EMAIL}</a>`)
  }
  lines.push('<a href="/rules">试玩发布规范</a>')
  return page(200, 'GDBox', lines)
}

/** 同一个对象在边缘缓存一份，按内容哈希做键：换版本自然换键，旧的不会被错拿 */
async function readBlob(env, ctx, blob) {
  const cache = typeof caches !== 'undefined' ? caches.default : null
  const cacheKey = new Request(`https://blob.cache/${blob.sha256}`)
  if (cache) {
    const hit = await cache.match(cacheKey)
    if (hit) return hit.body
  }
  const object = await env.FILES.get(blob.r2_key)
  if (!object) return null
  if (!cache) return object.body
  const [mine, cached] = object.body.tee()
  ctx?.waitUntil?.(
    cache.put(
      cacheKey,
      new Response(cached, {
        headers: {
          'Content-Length': String(blob.bytes),
          'Cache-Control': 'public, max-age=31536000'
        }
      })
    )
  )
  return mine
}

/** 大陆玩家的游戏包从国内镜像下载，不经过这里；网页里的脚本下载完后打这个地址记一次打开 */
const PLAY_PING = '/__play'

export async function handlePlay(request, env, ctx, host) {
  const path = new URL(request.url).pathname
  const ping = path === PLAY_PING
  if (ping ? request.method !== 'POST' : !['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, { status: 405 })
  }
  if (host === env.PLAY_DOMAIN || host === 'www.' + env.PLAY_DOMAIN) {
    if (new URL(request.url).pathname === '/rules') {
      return new Response(rulesHtml(env), {
        headers: {
          ...PAGE_HEADERS,
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'public, max-age=300'
        }
      })
    }
    return landing(env)
  }
  const label = host.slice(0, -(env.PLAY_DOMAIN.length + 1))
  if (!/^[a-z2-7]{26}$/.test(label)) return page(404, 'GDBox', ['Not found'])
  const name = path === '/' ? 'index.html' : path.slice(1)
  if (!ping && !isServedName(name)) return page(404, 'GDBox', ['Not found'])
  const game = await env.DB.prepare(
    'SELECT id, title, live_version, suspended_at, paused_at, takedown_reason FROM games WHERE host = ?'
  )
    .bind(label)
    .first()
  if (!game) return page(404, 'GDBox', ['Not found'])
  if (game.suspended_at || game.paused_at || game.takedown_reason || !game.live_version) {
    return stopped()
  }
  if (ping) {
    countPlay(env, ctx, game.id)
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
  }
  const fileOf = (fileName) =>
    env.DB.prepare(
      'SELECT b.sha256 AS sha256, b.r2_key AS r2_key, b.bytes AS bytes FROM version_files f ' +
        'JOIN blobs b ON b.sha256 = f.sha256 WHERE f.version_id = ? AND f.name = ?'
    )
      .bind(game.live_version, fileName)
      .first()
  const blob = await fileOf(name)
  if (!blob) return page(404, 'GDBox', ['Not found'])
  // 游戏包每被加载一次算一次打开：链接预览只取网页，不会取它
  if (name === 'index.pck' && request.method === 'GET') countPlay(env, ctx, game.id)

  if (name === 'index.html') return gamePage(request, env, ctx, game, blob, await fileOf(COVER))

  const etag = `"${blob.sha256}"`
  const headers = {
    ...PAGE_HEADERS,
    'Content-Type': contentType(name),
    ETag: etag,
    // 文件名不随版本变，每次都回来问一下；没变就是 304，不重新下载
    'Cache-Control': 'no-cache'
  }
  if (matches(request, etag)) return new Response(null, { status: 304, headers })
  if (request.method === 'HEAD') {
    return new Response(null, { headers: { ...headers, 'Content-Length': String(blob.bytes) } })
  }
  const stream = await readBlob(env, ctx, blob)
  if (!stream) return page(404, 'GDBox', ['Not found'])
  return new Response(stream, { headers: { ...headers, 'Content-Length': String(blob.bytes) } })
}

/**
 * 浏览器带来的 If-None-Match 对得上就回 304。Cloudflare 压缩响应时会把 ETag 改成弱的（W/"…"），
 * 浏览器回传的也是弱的；只比强的就永远对不上，9 MB 的引擎每次都重新下载。
 */
function matches(request, etag) {
  const header = request.headers.get('If-None-Match')
  if (!header) return false
  return header
    .split(',')
    .some((tag) => tag.trim().replace(/^W\//, '') === etag || tag.trim() === '*')
}

const COVER = 'index.cover.jpg'

function countPlay(env, ctx, gameId) {
  const write = env.DB.prepare(
    'INSERT INTO plays (game_id, day, n) VALUES (?, ?, 1) ON CONFLICT (game_id, day) DO UPDATE SET n = n + 1'
  )
    .bind(gameId, dayOf(nowSec(env)))
    .run()
    .catch((error) => console.error('count play', error))
  if (ctx?.waitUntil) ctx.waitUntil(write)
  return write
}

const escapeAttr = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

/**
 * 游戏网页：在 Godot 导出的 index.html 里加分享卡片的标签（游戏名、封面），
 * 链接贴到 QQ、Discord、Telegram 这些地方会显示成卡片。微信不读这些标签。
 */
async function gamePage(request, env, ctx, game, blob, cover) {
  // 大陆玩家的网页里多一段脚本，把引擎和游戏包换到国内镜像下载；网页内容因此按地区不同，ETag 也带上
  const mirror = request.cf?.country === 'CN' ? await mirrorMap(env, game.live_version) : {}
  const mirrorKey = Object.values(mirror).sort().join(',')
  const etag = `"${await sha256Hex([blob.sha256, game.title, cover?.sha256 ?? '', mirrorKey].join('|'))}"`
  const headers = {
    ...PAGE_HEADERS,
    'Content-Type': 'text/html; charset=utf-8',
    ETag: etag,
    'Cache-Control': 'no-cache'
  }
  if (matches(request, etag)) return new Response(null, { status: 304, headers })
  if (request.method === 'HEAD') return new Response(null, { headers })
  const stream = await readBlob(env, ctx, blob)
  if (!stream) return page(404, 'GDBox', ['Not found'])
  const origin = new URL(request.url).origin
  const title = escapeAttr(game.title)
  const tags = [
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:url" content="${origin}/">`,
    ...(cover
      ? [
          `<meta property="og:image" content="${origin}/${COVER}">`,
          `<meta name="twitter:card" content="summary_large_image">`
        ]
      : []),
    ...(Object.keys(mirror).length ? [mirrorScript(mirror)] : [])
  ].join('')
  const html = await new Response(stream).text()
  const at = html.search(/<\/head>/i)
  const body = at < 0 ? tags + html : html.slice(0, at) + tags + html.slice(at)
  return new Response(body, { headers })
}
