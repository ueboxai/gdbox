/* eslint-disable @typescript-eslint/explicit-function-return-type -- Plain JavaScript executed directly by Workers. */
// Project access is checked before every game response, including edge-cache hits.
const encoder = new TextEncoder()
const sessionName = '__Host-gdbox_play'
const noStore = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' }
const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('')
const random = () => hex(crypto.getRandomValues(new Uint8Array(16)))
const digest = async (text) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
const json = (data, status = 200) => Response.json(data, { status, headers: noStore })

export async function readPolicy(env, bot) {
  const object = await env.GAMES.get(bot + '/access')
  if (!object) return { revision: 'new', hash: null }
  const policy = await object.json()
  if (policy.hash !== null && !/^[a-f0-9]{64}$/.test(policy.hash))
    throw Error('Invalid project access policy')
  return { revision: object.etag, hash: policy.hash }
}

async function mac(env) {
  if (!env.SESSION_SIGNING_KEY) throw Error('Missing session signing key')
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(env.SESSION_SIGNING_KEY),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  )
}

async function ticket(env, bot, policy, ttl) {
  const exp = Math.floor(Date.now() / 1000) + ttl
  const sig = await crypto.subtle.sign(
    'HMAC',
    await mac(env),
    encoder.encode([bot, policy.revision, exp].join('/'))
  )
  return exp + '.' + hex(sig)
}

export async function authorizedPublisher(request, env, bot) {
  const match = /^Bearer (p1_[a-f0-9]{64})$/.exec(request.headers.get('Authorization') || '')
  if (!match) return false
  const record = await env.GAMES.get('publishers/' + bot)
  return !!record && (await record.text()) === (await digest(match[1]))
}

export async function manageAccess(request, env, bot, preview) {
  if (!(await authorizedPublisher(request, env, bot))) return json({ error: '发布凭据无效' }, 403)
  const policy = await readPolicy(env, bot)
  const state = { locked: !!policy.hash, revision: policy.revision }
  if (request.method === 'GET') {
    if (preview && policy.hash) return json({ ticket: await ticket(env, bot, policy, 180) })
    return json(preview ? { ticket: null } : state)
  }
  if (request.method !== 'PUT' || preview) return json({ error: '请求方式无效' }, 405)
  if (request.headers.get('If-Match') !== policy.revision)
    return json({ error: '访问设置已变更，请重新打开设置。' }, 409)
  if (
    !(
      Number(request.headers.get('Content-Length')) > 0 &&
      Number(request.headers.get('Content-Length')) <= 64
    )
  )
    return json({ error: '访问设置无效' }, 400)
  const action = await request.text()
  if (!['generate', 'public'].includes(action)) return json({ error: '访问设置无效' }, 400)
  const passcode = action === 'generate' ? random() : null
  const written = await env.GAMES.put(
    bot + '/access',
    JSON.stringify({ hash: passcode ? await digest(passcode) : null }),
    {
      onlyIf:
        policy.revision === 'new' ? { etagDoesNotMatch: '*' } : { etagMatches: policy.revision }
    }
  )
  if (!written) return json({ error: '访问设置已变更，请重新打开设置。' }, 409)
  return json({ locked: !!passcode, revision: written.etag, passcode })
}

async function sessionValid(request, env, bot, policy) {
  const value = (request.headers.get('Cookie') || '')
    .split(';')
    .map((v) => v.trim())
    .find((v) => v.startsWith(sessionName + '='))
    ?.slice(sessionName.length + 1)
  const match = /^(\d{10})\.([0-9a-f]{64})$/.exec(value || '')
  if (!match || Number(match[1]) <= Date.now() / 1000) return false
  const sig = Uint8Array.from(match[2].match(/../g), (s) => parseInt(s, 16))
  return crypto.subtle.verify(
    'HMAC',
    await mac(env),
    sig,
    encoder.encode([bot, policy.revision, match[1]].join('/'))
  )
}

function gate(path, wrong = false, head = false) {
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>GDBox · 内测试玩</title>
  <style>:root{color-scheme:dark;font:16px/1.5 system-ui;background:#151817;color:#eef1ed}main{max-width:24rem;margin:17vh auto;padding:1.5rem}h1{font-size:1.7rem}label,input,button{display:block}input,button{box-sizing:border-box;width:100%;margin-top:.6rem;padding:.75rem;border-radius:.5rem;font:inherit}input{background:#242a26;border:1px solid #708077;color:inherit}button{background:#a3ebbb;color:#122218;border:0;font-weight:650}p{color:#ffad9a}</style>
  <main><small>GDBox</small><h1>进入内测试玩</h1><form method="post" action="${path}"><label>试玩口令<input name="code" type="password" required autofocus autocomplete="off" maxlength="32"></label>${wrong ? '<p role="alert">口令不正确，请使用开发者最新分享的口令。</p>' : ''}<button>进入游戏</button></form></main></html>`
  return new Response(head ? null : html, {
    status: 401,
    headers: {
      ...noStore,
      'Content-Type': 'text/html; charset=utf-8',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
    }
  })
}

export async function protect(request, env, bot, policy, path, isPage) {
  if (request.method === 'POST') {
    const size = Number(request.headers.get('Content-Length'))
    if (
      !isPage ||
      request.headers.get('Origin') !== new URL(request.url).origin ||
      size <= 0 ||
      size > 256 ||
      !request.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')
    )
      return new Response(null, { status: 403, headers: noStore })
    if (!policy.hash)
      return new Response(null, { status: 303, headers: { ...noStore, Location: path } })
    const code = new URLSearchParams(await request.text()).get('code') || ''
    if (!/^[0-9a-f]{32}$/.test(code) || (await digest(code)) !== policy.hash)
      return gate(path, true)
    const lifetime = 86400
    return new Response(null, {
      status: 303,
      headers: {
        ...noStore,
        Location: path,
        'Set-Cookie':
          sessionName +
          '=' +
          (await ticket(env, bot, policy, lifetime)) +
          '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' +
          lifetime
      }
    })
  }
  if (!policy.hash || (await sessionValid(request, env, bot, policy))) return null
  return isPage
    ? gate(path, false, request.method === 'HEAD')
    : new Response(null, { status: 401, headers: noStore })
}
