// @vitest-environment node
/* eslint-disable @typescript-eslint/explicit-function-return-type -- Plain JavaScript tests for the Worker. */
import { deflateRawSync } from 'node:zlib'
import { beforeEach, describe, expect, it } from 'vitest'
import { runScheduled } from '../src/cron.mjs'
import { handle } from '../src/index.mjs'
import { RULES_VERSION } from '../src/rules.mjs'
import { findEntry, releaseTag, serveTemplate } from '../src/templates.mjs'
import { fakeD1, fakePlan, fakeR2, sha256 } from './fakes.mjs'

const API = 'https://playtest.example'
const PLAY = 'play.example'
const DAY = 86400
const T0 = 1_800_000_000

let env
let accounts

function setup() {
  accounts = new Map([
    ['free-key', { userId: 1, paidUntil: 0 }],
    ['paid-key', { userId: 2, paidUntil: T0 + 30 * DAY }],
    ['new-key', { userId: 3, paidUntil: 0 }]
  ])
  const plan = fakePlan(accounts)
  env = {
    DB: fakeD1(),
    FILES: fakeR2(),
    API_HOST: 'playtest.example',
    PLAY_DOMAIN: PLAY,
    PLAN_ORIGIN: 'https://plan.example',
    PLAN_SERVICE_SECRET: 'service-secret',
    NOW: T0,
    PART: undefined,
    fetch: plan.fetch
  }
  // 用户 1、2 已经同意过发布规范；3 是没同意过的新用户
  for (const user of [1, 2]) {
    env.DB.raw
      .prepare('INSERT INTO rules_accepted (user_id, version, accepted_at) VALUES (?, ?, ?)')
      .run(user, RULES_VERSION, T0)
  }
}

const call = (key, method, path, body, headers = {}) =>
  handle(
    new Request(API + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + key,
        ...(body !== undefined && !(body instanceof Uint8Array)
          ? { 'Content-Type': 'application/json' }
          : {}),
        ...(body instanceof Uint8Array ? { 'Content-Length': String(body.length) } : {}),
        ...headers
      },
      body:
        body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body)
    }),
    env,
    {}
  )

const play = (url, headers = {}) => handle(new Request(url, { headers }), env, {})

const text = (s) => new TextEncoder().encode(s)

function build(tag = 'v1', extra = {}) {
  const files = {
    'index.html': text('<html>' + tag),
    'index.js': text('engine js'),
    'index.wasm': text('engine wasm'),
    'index.pck': text('pck ' + tag),
    ...extra
  }
  return Object.entries(files).map(([name, bytes]) => ({
    name,
    bytes,
    size: bytes.length,
    sha256: sha256(bytes)
  }))
}

async function publish(key, projectKey, files) {
  let res = await call(key, 'POST', '/v1/playtests', {
    project_key: projectKey,
    title: 'Game ' + projectKey
  })
  if (res.status >= 400) return { res }
  const game = await res.json()
  res = await call(key, 'POST', `/v1/playtests/${game.id}/versions`, {
    files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 }))
  })
  if (res.status >= 400) return { res, game }
  const draft = await res.json()
  for (const sha of draft.missing) {
    const file = files.find((f) => f.sha256 === sha)
    const put = await call(key, 'PUT', `/v1/blobs/${sha}`, file.bytes)
    expect(put.status).toBe(204)
  }
  res = await call(key, 'POST', `/v1/playtests/${game.id}/versions/${draft.version.id}/publish`)
  return { res, game: await res.json(), draft }
}

beforeEach(setup)

describe('发布', () => {
  it('发布后能按随机子域名打开，第二版只传变了的文件', async () => {
    const first = await publish('free-key', 'p1', build('v1'))
    expect(first.res.status).toBe(200)
    expect(first.draft.missing).toHaveLength(4)
    expect(first.game.status).toBe('live')
    expect(first.game.url).toMatch(/^https:\/\/[a-z2-7]{26}\.play\.example\/$/)

    const page = await play(first.game.url)
    expect(page.status).toBe(200)
    expect(await page.text()).toMatch(/<html>v1$/)
    expect(page.headers.get('X-Robots-Tag')).toContain('noindex')
    const wasm = await play(first.game.url + 'index.wasm')
    expect(wasm.headers.get('Content-Type')).toBe('application/wasm')
    const again = await play(first.game.url + 'index.wasm', {
      'If-None-Match': wasm.headers.get('ETag')
    })
    expect(again.status).toBe(304)

    const second = await publish('free-key', 'p1', build('v2'))
    expect(second.draft.missing).toHaveLength(2)
    expect(second.game.versions).toHaveLength(2)
    expect(await (await play(first.game.url)).text()).toMatch(/<html>v2$/)
  })

  it('内容和登记的哈希对不上就拒收', async () => {
    const files = build()
    const game = await (
      await call('free-key', 'POST', '/v1/playtests', { project_key: 'p', title: 't' })
    ).json()
    await call('free-key', 'POST', `/v1/playtests/${game.id}/versions`, {
      files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 }))
    })
    const html = files[0]
    const forged = new Uint8Array(html.bytes.length).fill(65)
    const res = await call('free-key', 'PUT', `/v1/blobs/${html.sha256}`, forged)
    expect(res.status).toBe(422)
    expect((await res.json()).error.code).toBe('blob_mismatch')
  })

  it('不许传自己草稿里没登记的文件', async () => {
    const bytes = text('random data')
    const res = await call('free-key', 'PUT', `/v1/blobs/${sha256(bytes)}`, bytes)
    expect(res.status).toBe(404)
  })

  it('缺文件不许发布', async () => {
    const files = build()
    const game = await (
      await call('free-key', 'POST', '/v1/playtests', { project_key: 'p', title: 't' })
    ).json()
    const draft = await (
      await call('free-key', 'POST', `/v1/playtests/${game.id}/versions`, {
        files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 }))
      })
    ).json()
    const res = await call(
      'free-key',
      'POST',
      `/v1/playtests/${game.id}/versions/${draft.version.id}/publish`
    )
    expect(res.status).toBe(409)
    expect((await res.json()).error.names).toContain('index.html')
  })

  it('只收网页导出的文件名，四个必需文件缺一不可', async () => {
    const game = await (
      await call('free-key', 'POST', '/v1/playtests', { project_key: 'p', title: 't' })
    ).json()
    const bad = await call('free-key', 'POST', `/v1/playtests/${game.id}/versions`, {
      files: [...build(), { name: 'evil.exe', size: 1, sha256: 'a'.repeat(64) }].map(
        ({ name, size, sha256 }) => ({ name, size, sha256 })
      )
    })
    expect(bad.status).toBe(400)
    const missing = await call('free-key', 'POST', `/v1/playtests/${game.id}/versions`, {
      files: build()
        .slice(1)
        .map(({ name, size, sha256 }) => ({ name, size, sha256 }))
    })
    expect((await missing.json()).error.missing).toEqual(['index.html'])
  })

  it('大文件分片上传，传完读回来校验', async () => {
    const big = new Uint8Array(1000).map((_, i) => i % 251)
    const files = build('v1', { 'index.pck': big })
    const pck = files.find((f) => f.name === 'index.pck')
    const game = await (
      await call('free-key', 'POST', '/v1/playtests', { project_key: 'p', title: 't' })
    ).json()
    await call('free-key', 'POST', `/v1/playtests/${game.id}/versions`, {
      files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 }))
    })
    const start = await (await call('free-key', 'POST', `/v1/blobs/${pck.sha256}/uploads`)).json()
    const parts = []
    for (const [i, chunk] of [big.slice(0, 600), big.slice(600)].entries()) {
      const res = await call(
        'free-key',
        'PUT',
        `/v1/blobs/${pck.sha256}/uploads/${start.upload_id}/${i + 1}`,
        chunk
      )
      parts.push(await res.json())
    }
    const done = await call(
      'free-key',
      'POST',
      `/v1/blobs/${pck.sha256}/uploads/${start.upload_id}/complete`,
      { parts }
    )
    expect(done.status).toBe(204)
    expect(
      env.DB.raw.prepare('SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?').get(pck.sha256).n
    ).toBe(1)
    expect(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM pending_uploads').get().n).toBe(0)
  })

  it('分片拼出来的内容不对就删掉，不登记', async () => {
    const big = new Uint8Array(1000).fill(7)
    const files = build('v1', { 'index.pck': big })
    const pck = files.find((f) => f.name === 'index.pck')
    const game = await (
      await call('free-key', 'POST', '/v1/playtests', { project_key: 'p', title: 't' })
    ).json()
    await call('free-key', 'POST', `/v1/playtests/${game.id}/versions`, {
      files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 }))
    })
    const start = await (await call('free-key', 'POST', `/v1/blobs/${pck.sha256}/uploads`)).json()
    const part = await (
      await call(
        'free-key',
        'PUT',
        `/v1/blobs/${pck.sha256}/uploads/${start.upload_id}/1`,
        new Uint8Array(1000).fill(8)
      )
    ).json()
    const done = await call(
      'free-key',
      'POST',
      `/v1/blobs/${pck.sha256}/uploads/${start.upload_id}/complete`,
      { parts: [part] }
    )
    expect(done.status).toBe(422)
    expect(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM blobs').get().n).toBe(0)
    expect([...env.FILES.objects.keys()]).toEqual([])
  })

  it('每个试玩只留最近 5 个版本，可以回滚', async () => {
    let last
    for (let i = 1; i <= 7; i++) {
      env.NOW = T0 + i
      last = await publish('free-key', 'p', build('v' + i))
    }
    expect(last.game.versions).toHaveLength(5)
    const oldest = last.game.versions.at(-1)
    const res = await call('free-key', 'POST', `/v1/playtests/${last.game.id}/rollback`, {
      version: oldest.id
    })
    expect((await res.json()).live_version).toBe(oldest.id)
    expect(await (await play(last.game.url)).text()).toMatch(/<html>v3$/)
  })

  it('换链接后旧链接打不开；停止发布后新链接也打不开', async () => {
    const { game } = await publish('free-key', 'p', build())
    const rotated = await (await call('free-key', 'POST', `/v1/playtests/${game.id}/rotate`)).json()
    expect(rotated.url).not.toBe(game.url)
    expect((await play(game.url)).status).toBe(404)
    expect((await play(rotated.url)).status).toBe(200)
    expect((await call('free-key', 'DELETE', `/v1/playtests/${game.id}`)).status).toBe(204)
    expect((await play(rotated.url)).status).toBe(404)
  })

  it('别人的试玩改不了', async () => {
    const { game } = await publish('free-key', 'p', build())
    expect((await call('paid-key', 'POST', `/v1/playtests/${game.id}/rotate`)).status).toBe(404)
    expect((await call('paid-key', 'DELETE', `/v1/playtests/${game.id}`)).status).toBe(404)
  })

  it('Key 无效回 401', async () => {
    const res = await call('nope', 'GET', '/v1/playtests')
    expect(res.status).toBe(401)
  })
})

describe('额度', () => {
  it('免费用户 1 个、100 MB；有套餐 10 个、500 MB', async () => {
    const free = await (await call('free-key', 'GET', '/v1/playtests')).json()
    expect(free.tier).toBe('free')
    expect(free.limits).toEqual({ games: 1, bytes: 100 * 1024 * 1024 })
    const paid = await (await call('paid-key', 'GET', '/v1/playtests')).json()
    expect(paid.tier).toBe('paid')
    expect(paid.limits).toEqual({ games: 10, bytes: 500 * 1024 * 1024 })

    await publish('free-key', 'a', build())
    const second = await call('free-key', 'POST', '/v1/playtests', { project_key: 'b', title: 'b' })
    expect(second.status).toBe(403)
    expect((await second.json()).error).toEqual({ code: 'games_limit', limit: 1 })
    // 同一个项目再发是新版本，不算新试玩
    expect((await publish('free-key', 'a', build('v2'))).res.status).toBe(200)

    for (let i = 0; i < 10; i++) {
      expect(
        (await call('paid-key', 'POST', '/v1/playtests', { project_key: 'g' + i, title: 'g' }))
          .status
      ).toBe(201)
    }
    expect(
      (await call('paid-key', 'POST', '/v1/playtests', { project_key: 'g10', title: 'g' })).status
    ).toBe(403)
  })

  it('超过单个试玩的大小上限，上传前就拒，并写明超了多少', async () => {
    const game = await (
      await call('free-key', 'POST', '/v1/playtests', { project_key: 'p', title: 't' })
    ).json()
    const files = build().map(({ name, size, sha256 }) => ({ name, size, sha256 }))
    files[3].size = 110 * 1024 * 1024
    const res = await call('free-key', 'POST', `/v1/playtests/${game.id}/versions`, { files })
    expect(res.status).toBe(413)
    const error = (await res.json()).error
    expect(error.code).toBe('too_large')
    expect(error.limit).toBe(100 * 1024 * 1024)
    expect(error.bytes).toBeGreaterThan(error.limit)
  })
})

describe('套餐到期', () => {
  // 套餐在 T0+100 到期（Worker 存下的到期时间到了，定时任务才会去复查）
  async function paidWithThree() {
    accounts.get('paid-key').paidUntil = T0 + 100
    const games = []
    for (const [i, key] of ['a', 'b', 'c'].entries()) {
      env.NOW = T0 + i
      games.push((await publish('paid-key', key, build(key))).game)
    }
    return games
  }

  it('只留最近一次发布的那个，其余立刻停、7 天内续订全部恢复', async () => {
    const [a, b, c] = await paidWithThree()
    env.NOW = T0 + 200
    await runScheduled(env)
    expect((await play(c.url)).status).toBe(200)
    expect((await play(a.url)).status).toBe(410)
    expect((await play(b.url)).status).toBe(410)
    env.NOW = T0 + 200 + 1000
    const list = await (await call('paid-key', 'GET', '/v1/playtests')).json()
    expect(list.tier).toBe('free')
    expect(list.games.filter((g) => g.status === 'suspended')).toHaveLength(2)
    expect(list.games.find((g) => g.id === a.id).delete_after).toBe(T0 + 200 + 7 * DAY)

    // 续订了但没打开 GDBox：定时任务主动问到，恢复
    accounts.get('paid-key').paidUntil = T0 + 60 * DAY
    env.NOW = T0 + 3 * DAY
    await runScheduled(env)
    expect((await play(a.url)).status).toBe(200)
    expect((await play(b.url)).status).toBe(200)
  })

  it('过了 7 天没续订就删掉，留下的那个超过 100 MB 也照常能玩', async () => {
    const [a, , c] = await paidWithThree()
    env.NOW = T0 + 200
    await runScheduled(env)
    env.NOW = T0 + 200 + 7 * DAY + 1
    await runScheduled(env)
    expect((await play(a.url)).status).toBe(404)
    expect((await play(c.url)).status).toBe(200)
    // 文件一天后按引用回收
    env.NOW += 2 * DAY
    await runScheduled(env)
    const left = env.DB.raw.prepare('SELECT COUNT(*) AS n FROM blobs').get().n
    expect(left).toBe(4)
  })

  it('停掉的试玩不能发新版本', async () => {
    const [a] = await paidWithThree()
    env.NOW = T0 + 200
    await runScheduled(env)
    env.NOW += 1000
    const res = await call('paid-key', 'POST', `/v1/playtests/${a.id}/versions`, {
      files: build().map(({ name, size, sha256 }) => ({ name, size, sha256 }))
    })
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('suspended')
  })
})

describe('导出模板镜像', () => {
  it('版本号换成 GitHub 标签；4.3 以前没有单线程模板', () => {
    expect(releaseTag('4.6.1.stable')).toBe('4.6.1-stable')
    expect(releaseTag('4.6.stable')).toBe('4.6-stable')
    expect(releaseTag('4.7.beta2')).toBe('4.7-beta2')
    expect(releaseTag('4.2.2.stable')).toBeNull()
    expect(releaseTag('../x')).toBeNull()
  })

  function zip(entries) {
    const enc = new TextEncoder()
    const locals = []
    const centrals = []
    let offset = 0
    for (const [name, content] of entries) {
      const data = deflateRawSync(content)
      const n = enc.encode(name)
      const local = Buffer.alloc(30)
      local.writeUInt32LE(0x04034b50, 0)
      local.writeUInt16LE(8, 8)
      local.writeUInt32LE(data.length, 18)
      local.writeUInt32LE(content.length, 22)
      local.writeUInt16LE(n.length, 26)
      locals.push(local, n, data)
      const central = Buffer.alloc(46)
      central.writeUInt32LE(0x02014b50, 0)
      central.writeUInt16LE(8, 10)
      central.writeUInt32LE(data.length, 20)
      central.writeUInt32LE(content.length, 24)
      central.writeUInt16LE(n.length, 28)
      central.writeUInt32LE(offset, 42)
      centrals.push(central, n)
      offset += 30 + n.length + data.length
    }
    const cd = Buffer.concat(centrals)
    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt32LE(cd.length, 12)
    eocd.writeUInt32LE(offset, 16)
    return new Uint8Array(Buffer.concat([...locals, cd, eocd]))
  }

  it('按 Range 只取 tpz 里那一个文件，存进 R2', async () => {
    const wanted = Buffer.from('web nothreads template '.repeat(50))
    const tpz = zip([
      ['templates/version.txt', Buffer.from('4.6.1.stable')],
      ['templates/web_nothreads_release.zip', wanted]
    ])
    const requested = []
    env.fetch = async (url, init) => {
      requested.push(init.headers.Range)
      const spec = init.headers.Range.replace('bytes=', '')
      if (spec.startsWith('-')) return new Response(null, { status: 501 })
      const [start, end] = spec.split('-').map(Number)
      return new Response(tpz.slice(start, end + 1), {
        status: 206,
        headers: { 'Content-Range': `bytes ${start}-${end}/${tpz.length}` }
      })
    }
    const res = await serveTemplate(env, '4.6.1.stable')
    expect(Buffer.from(await res.arrayBuffer()).equals(wanted)).toBe(true)
    expect(env.FILES.objects.has('templates/4.6.1-stable/web_nothreads_release.zip')).toBe(true)
    const count = requested.length
    await serveTemplate(env, '4.6.1.stable')
    expect(requested.length).toBe(count)
  })

  it('目录里没有这一项时返回 null', () => {
    expect(findEntry(new Uint8Array(0), 'x')).toBeNull()
  })
})

describe('下架、删除、打开次数', () => {
  it('下架后链接打不开、仍占名额；重新上架恢复；发新版本自动上架', async () => {
    const { game } = await publish('free-key', 'p', build())
    const paused = await (await call('free-key', 'POST', `/v1/playtests/${game.id}/pause`)).json()
    expect(paused.status).toBe('paused')
    expect((await play(game.url)).status).toBe(410)
    const second = await call('free-key', 'POST', '/v1/playtests', { project_key: 'q', title: 'Q' })
    expect(second.status).toBe(403)
    const resumed = await (await call('free-key', 'POST', `/v1/playtests/${game.id}/resume`)).json()
    expect(resumed.status).toBe('live')
    expect((await play(game.url)).status).toBe(200)

    await call('free-key', 'POST', `/v1/playtests/${game.id}/pause`)
    const { game: again } = await publish('free-key', 'p', build('v2'))
    expect(again.status).toBe('live')
    expect((await play(game.url)).status).toBe(200)
  })

  it('删除后腾出名额，打开次数一起删', async () => {
    const { game } = await publish('free-key', 'p', build())
    await play(game.url + 'index.pck')
    expect((await call('free-key', 'DELETE', `/v1/playtests/${game.id}`)).status).toBe(204)
    expect(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM plays').get().n).toBe(0)
    const { game: next } = await publish('free-key', 'q', build())
    expect(next.status).toBe('live')
  })

  it('游戏包每加载一次算一次打开，只取网页不算；分今天和近 7 天', async () => {
    const { game } = await publish('free-key', 'p', build())
    await play(game.url)
    await play(game.url + 'index.pck')
    await play(game.url + 'index.pck')
    env.NOW = T0 + 10 * DAY
    await play(game.url + 'index.pck')
    const list = await (await call('free-key', 'GET', '/v1/playtests')).json()
    expect(list.games[0].plays).toEqual({ total: 3, last_7_days: 1 })
  })
})

describe('发布频率', () => {
  it('每小时发布次数超过上限回 429，写明多久后能再发', async () => {
    env.PUBLISHES_PER_HOUR = '2'
    await publish('free-key', 'p', build('v1'))
    await publish('free-key', 'p', build('v2'))
    const { res } = await publish('free-key', 'p', build('v3'))
    expect(res.status).toBe(429)
    const error = (await res.json()).error
    expect(error.code).toBe('rate_limited')
    expect(error.retry_after).toBeGreaterThan(0)
    env.NOW = T0 + 3601
    expect((await publish('free-key', 'p', build('v4'))).res.status).toBe(200)
  })
})

describe('分享卡片', () => {
  it('网页里加上游戏名和封面；没有封面就不写图片', async () => {
    const cover = text('jpeg bytes')
    const { game } = await publish('free-key', 'p', build('v1', { 'index.cover.jpg': cover }))
    const html = await (await play(game.url)).text()
    expect(html).toContain('<meta property="og:title" content="Game p">')
    expect(html).toContain(`<meta property="og:image" content="${game.url}index.cover.jpg">`)
    const image = await play(game.url + 'index.cover.jpg')
    expect(image.headers.get('Content-Type')).toBe('image/jpeg')

    const { game: plain } = await publish('paid-key', 'q', build('v1'))
    expect(await (await play(plain.url)).text()).not.toContain('og:image')
  })

  it('标题里的引号和尖括号转义；网页没变时回 304', async () => {
    let res = await call('free-key', 'POST', '/v1/playtests', {
      project_key: 'x',
      title: 'A "B" <c>'
    })
    const created = await res.json()
    const files = build('v1')
    res = await call('free-key', 'POST', `/v1/playtests/${created.id}/versions`, {
      files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 }))
    })
    const draft = await res.json()
    for (const sha of draft.missing) {
      await call('free-key', 'PUT', `/v1/blobs/${sha}`, files.find((f) => f.sha256 === sha).bytes)
    }
    await call(
      'free-key',
      'POST',
      `/v1/playtests/${created.id}/versions/${draft.version.id}/publish`
    )
    const first = await play(created.url)
    expect(await first.text()).toContain('content="A &quot;B&quot; &lt;c&gt;"')
    const again = await play(created.url, { 'If-None-Match': first.headers.get('ETag') })
    expect(again.status).toBe(304)
  })
})

describe('版本号和更新说明', () => {
  it('建版本时带上，列表里按版本返回；超长的截断，空的存成 null', async () => {
    let res = await call('free-key', 'POST', '/v1/playtests', { project_key: 'p', title: 'P' })
    const game = await res.json()
    const files = build('v1')
    res = await call('free-key', 'POST', `/v1/playtests/${game.id}/versions`, {
      files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
      label: '1.2.0',
      note: '加了第二关' + 'x'.repeat(600)
    })
    const draft = await res.json()
    for (const sha of draft.missing) {
      await call('free-key', 'PUT', `/v1/blobs/${sha}`, files.find((f) => f.sha256 === sha).bytes)
    }
    await call('free-key', 'POST', `/v1/playtests/${game.id}/versions/${draft.version.id}/publish`)
    env.NOW = T0 + 60
    const { game: second } = await publish('free-key', 'p', build('v2'))
    const [newest, oldest] = second.versions
    expect(newest.label).toBeNull()
    expect(oldest.label).toBe('1.2.0')
    expect(oldest.note.startsWith('加了第二关')).toBe(true)
    expect(oldest.note.length).toBe(500)
  })
})

describe('发布规范', () => {
  it('没同意当前版本不能建试玩；同意后能发；规范页面能打开', async () => {
    const before = await (await call('new-key', 'GET', '/v1/playtests')).json()
    expect(before.rules).toEqual({
      version: RULES_VERSION,
      url: 'https://' + PLAY + '/rules',
      accepted: false
    })
    const { res } = await publish('new-key', 'p', build())
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('rules_required')

    const stale = await call('new-key', 'POST', '/v1/rules', { version: '2000-01-01' })
    expect(stale.status).toBe(409)
    expect((await call('new-key', 'POST', '/v1/rules', { version: RULES_VERSION })).status).toBe(
      200
    )
    expect((await publish('new-key', 'p', build())).res.status).toBe(200)

    const rules = await play('https://' + PLAY + '/rules')
    expect(rules.status).toBe(200)
    expect(await rules.text()).toContain('GDBox 试玩发布规范')
  })
})

describe('缓存', () => {
  it('Cloudflare 压缩后浏览器回传弱 ETag（W/"…"）也认，回 304', async () => {
    const { game } = await publish('free-key', 'p', build())
    const wasm = await play(game.url + 'index.wasm')
    const etag = wasm.headers.get('ETag')
    expect((await play(game.url + 'index.wasm', { 'If-None-Match': 'W/' + etag })).status).toBe(304)
    expect(
      (await play(game.url + 'index.wasm', { 'If-None-Match': `"x", W/${etag}` })).status
    ).toBe(304)
    expect((await play(game.url + 'index.wasm', { 'If-None-Match': '"other"' })).status).toBe(200)
    const page = await play(game.url)
    expect(
      (await play(game.url, { 'If-None-Match': 'W/' + page.headers.get('ETag') })).status
    ).toBe(304)
  })
})

describe('国内镜像', () => {
  /** 内存里的 S3：预签名 PUT 存进去，公开地址取，复制、删除 */
  function fakeMirror() {
    const objects = new Map()
    const keyOf = (url) => decodeURIComponent(new URL(url).pathname.replace(/^\/(bucket\/)?/, ''))
    return {
      objects,
      fetch: async (url, init = {}) => {
        const method = init.method ?? 'GET'
        const key = keyOf(url)
        if (method === 'PUT') {
          const source = init.headers?.['x-amz-copy-source']
          if (source) {
            const from = objects.get(decodeURIComponent(source.replace(/^\/bucket\//, '')))
            if (!from) return new Response('NoSuchKey', { status: 404 })
            objects.set(key, { body: from.body, headers: init.headers })
            return new Response('<CopyObjectResult/>')
          }
          objects.set(key, {
            body: new Uint8Array(await new Response(init.body).arrayBuffer()),
            headers: {}
          })
          return new Response(null)
        }
        if (method === 'DELETE') {
          objects.delete(key)
          return new Response(null, { status: 204 })
        }
        const found = objects.get(key)
        return found
          ? new Response(found.body, { headers: { 'Content-Length': String(found.body.length) } })
          : new Response(null, { status: 404 })
      }
    }
  }

  const gzip = async (bytes) =>
    new Uint8Array(
      await new Response(
        new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))
      ).arrayBuffer()
    )

  let mirror
  beforeEach(() => {
    mirror = fakeMirror()
    Object.assign(env, {
      MIRROR_S3_ENDPOINT: 'mirror.example',
      MIRROR_S3_BUCKET: 'bucket',
      MIRROR_S3_ACCESS_KEY_ID: 'ak',
      MIRROR_S3_SECRET_ACCESS_KEY: 'sk',
      MIRROR_PUBLIC_BASE: 'https://bucket.mirror.example',
      MIRROR_FETCH: mirror.fetch
    })
  })

  const playFrom = (url, country) => {
    const request = new Request(url)
    Object.defineProperty(request, 'cf', { value: { country } })
    return handle(request, env, {})
  }

  it('传到临时位置、核对通过后才进正式位置；大陆玩家的网页从镜像下载，其他地区不变', async () => {
    const files = build()
    const { game } = await publish('free-key', 'p', files)
    const wasm = files.find((f) => f.name === 'index.wasm')
    const packed = await gzip(wasm.bytes)
    const start = await (
      await call('free-key', 'POST', `/v1/mirror/${wasm.sha256}`, { bytes: packed.length })
    ).json()
    expect(start.encoding).toBe('gzip')
    expect(start.url).toContain('X-Amz-SignedHeaders=content-length%3Bhost')
    expect(start.url).toContain('/bucket/gdbox/play/up/')
    await mirror.fetch(start.url, { method: 'PUT', body: packed })

    const done = await call(
      'free-key',
      'POST',
      `/v1/mirror/${wasm.sha256}/${start.upload_id}/complete`
    )
    expect(await done.json()).toEqual({ mirrored: true })
    const final = mirror.objects.get(`gdbox/play/b/${wasm.sha256}`)
    expect(final.headers['content-encoding']).toBe('gzip')
    expect(final.headers['content-type']).toBe('application/wasm')
    expect([...mirror.objects.keys()].some((k) => k.includes('/up/'))).toBe(false)

    const cn = await (await playFrom(game.url, 'CN')).text()
    expect(cn).toContain(`"index.wasm":"https://bucket.mirror.example/gdbox/play/b/${wasm.sha256}"`)
    expect(await (await playFrom(game.url, 'US')).text()).not.toContain('mirror.example')

    // 同一份内容第二次不用再传
    expect(await (await call('free-key', 'POST', `/v1/mirror/${wasm.sha256}`)).json()).toEqual({
      exists: true
    })
  })

  it('内容对不上就不收，临时文件删掉', async () => {
    const files = build()
    await publish('free-key', 'p', files)
    const pck = files.find((f) => f.name === 'index.pck')
    const wrong = await gzip(text('something else'))
    const start = await (
      await call('free-key', 'POST', `/v1/mirror/${pck.sha256}`, { bytes: wrong.length })
    ).json()
    await mirror.fetch(start.url, { method: 'PUT', body: wrong })
    const done = await call(
      'free-key',
      'POST',
      `/v1/mirror/${pck.sha256}/${start.upload_id}/complete`
    )
    expect(done.status).toBe(422)
    expect(mirror.objects.size).toBe(0)
  })

  it('只能给自己试玩里的引擎和游戏包开上传', async () => {
    const files = build()
    await publish('free-key', 'p', files)
    const wasm = files.find((f) => f.name === 'index.wasm')
    const html = files.find((f) => f.name === 'index.html')
    expect(
      (await call('paid-key', 'POST', `/v1/mirror/${wasm.sha256}`, { bytes: 10 })).status
    ).toBe(404)
    expect(
      (await call('free-key', 'POST', `/v1/mirror/${html.sha256}`, { bytes: 10 })).status
    ).toBe(404)
    // 不带大小只问有没有
    expect(await (await call('free-key', 'POST', `/v1/mirror/${wasm.sha256}`)).json()).toEqual({
      exists: false
    })
    // 申报的大小比原文件大太多：不给地址
    const tooBig = await call('free-key', 'POST', `/v1/mirror/${wasm.sha256}`, {
      bytes: 10_000_000
    })
    expect(tooBig.status).toBe(413)
  })

  it('试玩删了，镜像在一天后由定时任务删掉', async () => {
    const files = build()
    const { game } = await publish('free-key', 'p', files)
    const wasm = files.find((f) => f.name === 'index.wasm')
    const packed = await gzip(wasm.bytes)
    const start = await (
      await call('free-key', 'POST', `/v1/mirror/${wasm.sha256}`, { bytes: packed.length })
    ).json()
    await mirror.fetch(start.url, { method: 'PUT', body: packed })
    await call('free-key', 'POST', `/v1/mirror/${wasm.sha256}/${start.upload_id}/complete`)
    await call('free-key', 'DELETE', `/v1/playtests/${game.id}`)
    env.NOW = T0 + 2 * DAY
    await runScheduled(env)
    expect(mirror.objects.size).toBe(0)
  })

  it('被下架的试玩独占的镜像在下一次定时任务删掉，共用的引擎留着', async () => {
    const a = build('a')
    const b = build('b')
    const { game } = await publish('free-key', 'p', a)
    await publish('paid-key', 'q', b)
    for (const [key, file] of [
      ['free-key', a.find((f) => f.name === 'index.pck')],
      ['free-key', a.find((f) => f.name === 'index.wasm')]
    ]) {
      const packed = await gzip(file.bytes)
      const start = await (
        await call(key, 'POST', `/v1/mirror/${file.sha256}`, { bytes: packed.length })
      ).json()
      await mirror.fetch(start.url, { method: 'PUT', body: packed })
      await call(key, 'POST', `/v1/mirror/${file.sha256}/${start.upload_id}/complete`)
    }
    env.DB.raw.prepare("UPDATE games SET takedown_reason = 'x' WHERE id = ?").run(game.id)
    await runScheduled(env)
    const keys = [...mirror.objects.keys()]
    // 引擎 b 也在用，留着；游戏包只有被下架的那个在用，删掉
    expect(keys).toEqual([`gdbox/play/b/${a.find((f) => f.name === 'index.wasm').sha256}`])
  })

  it('大陆玩家从镜像下载游戏包后打 /__play 记一次打开；停掉的试玩不记', async () => {
    const { game } = await publish('free-key', 'p', build())
    const ping = () => handle(new Request(game.url + '__play', { method: 'POST' }), env, {})
    expect((await ping()).status).toBe(204)
    expect((await handle(new Request(game.url + '__play'), env, {})).status).toBe(405)
    await call('free-key', 'POST', `/v1/playtests/${game.id}/pause`)
    expect((await ping()).status).toBe(410)
    const list = await (await call('free-key', 'GET', '/v1/playtests')).json()
    expect(list.games[0].plays.total).toBe(1)
    const script = (await import('../src/mirror.mjs')).mirrorScript({ 'index.pck': 'https://m/x' })
    expect(script).toContain('sendBeacon("/__play")')
  })

  it('没配镜像时整个不启用', async () => {
    delete env.MIRROR_S3_ENDPOINT
    const files = build()
    await publish('free-key', 'p', files)
    const wasm = files.find((f) => f.name === 'index.wasm')
    expect(await (await call('free-key', 'POST', `/v1/mirror/${wasm.sha256}`)).json()).toEqual({
      enabled: false
    })
  })
})

describe('评审修的', () => {
  it('网页的 HEAD 只回头，不带内容', async () => {
    const { game } = await publish('free-key', 'p', build())
    const res = await handle(new Request(game.url, { method: 'HEAD' }), env, {})
    expect(res.status).toBe(200)
    expect(res.headers.get('ETag')).toBeTruthy()
    expect(await res.text()).toBe('')
  })

  it('套餐到期时留最近发布、而且没下架的那个', async () => {
    accounts.get('paid-key').paidUntil = T0 + 50
    const { game: a } = await publish('paid-key', 'a', build('a'))
    env.NOW = T0 + 10
    const { game: b } = await publish('paid-key', 'b', build('b'))
    await call('paid-key', 'POST', `/v1/playtests/${b.id}/pause`)
    env.NOW = T0 + 100
    await runScheduled(env)
    const list = await (await call('paid-key', 'GET', '/v1/playtests')).json()
    const status = Object.fromEntries(list.games.map((g) => [g.id, g.status]))
    expect(status[a.id]).toBe('live')
    expect(status[b.id]).toBe('suspended')
  })
})
