import { authorizedPublisher, manageAccess, protect, readPolicy } from './playtest_access.mjs'
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const asset = 'index(?:[.][a-z0-9_-]+)*[.](?:html|js|wasm|pck|png)'
const filePath = new RegExp('^/v/(' + uuid + ')/(' + asset + ')$')
const uploadPath = new RegExp('^/upload/(' + uuid + ')/(live|v/' + uuid + '/' + asset + ')$')
const sharePath = new RegExp('^/(' + uuid + ')/?$')
const types = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript',
  pck: 'application/octet-stream',
  png: 'image/png',
  wasm: 'application/wasm'
}
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- Native Worker module.
const fail = (status) => new Response(null, { status })
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- Native Worker module.
const redirect = (path) =>
  new Response(null, { status: 302, headers: { Location: path, 'Cache-Control': 'no-store' } })

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- Native Worker module.
async function upload(request, env, path) {
  if (request.method !== 'PUT') return fail(405)
  const match = uploadPath.exec(path)
  if (!match) return fail(404)
  const [, bot, target] = match
  if (!(await authorizedPublisher(request, env, bot))) return fail(403)
  const size = Number(request.headers.get('Content-Length'))
  if (!Number.isInteger(size) || size < 1 || size > 96 * 1024 * 1024) return fail(413)
  if (target === 'live') {
    if (size !== 36) return fail(400)
    const version = await request.text()
    if (!new RegExp('^' + uuid + '$').test(version)) return fail(400)
    for (const name of ['index.html', 'index.js', 'index.pck', 'index.wasm']) {
      if (!(await env.GAMES.head(bot + '/v/' + version + '/' + name))) return fail(409)
    }
    await env.GAMES.put(bot + '/live', version)
  } else {
    const digest = request.headers.get('X-Content-SHA256')
    if (!/^[0-9a-f]{64}$/.test(digest || '')) return fail(400)
    const key = bot + '/' + target
    const written = await env.GAMES.put(key, request.body, {
      sha256: digest,
      onlyIf: { etagDoesNotMatch: '*' },
      customMetadata: { digest }
    })
    if (!written && (await env.GAMES.head(key))?.customMetadata?.digest !== digest) return fail(409)
  }
  return fail(204)
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const zone = env.ZONE
    if (url.hostname === 'publish-play.' + zone) {
      const access = new RegExp('^/access/(' + uuid + ')(/preview)?$').exec(url.pathname)
      return access
        ? manageAccess(request, env, access[1], !!access[2])
        : upload(request, env, url.pathname)
    }
    if (!['GET', 'HEAD', 'POST'].includes(request.method)) return fail(405)
    if (url.hostname === 'play.' + zone) {
      const target = sharePath.exec(url.pathname)
      return target ? redirect('https://play-' + target[1] + '.' + zone + '/') : fail(404)
    }
    const bot = url.hostname.split('.')[0].slice(5)
    if (!new RegExp('^' + uuid + '$').test(bot) || url.hostname !== 'play-' + bot + '.' + zone)
      return fail(404)
    const match = filePath.exec(url.pathname)
    if (url.pathname !== '/' && !match) return fail(404)
    const policy = await readPolicy(env, bot)
    const denied = await protect(
      request,
      env,
      bot,
      policy,
      url.pathname,
      url.pathname === '/' || match?.[2] === 'index.html'
    )
    if (denied) return denied
    if (url.pathname === '/') {
      const current = await env.GAMES.get(bot + '/live')
      return current ? redirect('/v/' + (await current.text()) + '/index.html') : fail(404)
    }

    const cacheKey = new Request(url.origin + url.pathname)
    const cached = await caches.default.match(cacheKey)
    if (cached) {
      const response = new Response(request.method === 'GET' ? cached.body : null, {
        headers: cached.headers
      })
      response.headers.set('Cache-Control', 'private, no-store')
      return response
    }
    const key = bot + url.pathname
    const obj = request.method === 'HEAD' ? await env.GAMES.head(key) : await env.GAMES.get(key)
    if (!obj) return fail(404)
    const response = new Response(obj.body || null, {
      headers: {
        'Content-Type': types[match[2].split('.').pop()],
        'Content-Length': String(obj.size),
        'Cache-Control': 'public, max-age=31536000, immutable',
        ETag: obj.httpEtag,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer'
      }
    })
    if (request.method === 'GET') ctx.waitUntil(caches.default.put(cacheKey, response.clone()))
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  }
}
