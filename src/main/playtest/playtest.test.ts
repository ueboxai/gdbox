// @vitest-environment node
/**
 * 发布试玩：GDBox 这一侧（service + client）直接接到试玩托管的 Worker 代码上跑，
 * Worker 用内存里的 D1 / R2 / Box Plan。Godot 导出和浏览器自检换成假的。
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PlaytestProgress } from '../../shared/playtest'
import {
  collectFiles,
  ensureTemplate,
  presetText,
  unsupportedReason,
  webTemplateVersion
} from './exporter'
import { PlaytestService, projectKey, type PlaytestDeps } from './service'

const host = join(__dirname, '../../../apps/playtest-host')
type Env = Record<string, unknown>
let worker: { handle: (r: Request, env: Env, ctx: unknown) => Promise<Response> }
let fakes: {
  fakeD1: () => unknown
  fakeR2: () => unknown
  fakePlan: (accounts: Map<string, { userId: number; paidUntil: number }>) => {
    fetch: typeof fetch
  }
}

let env: Env
let dirs: string[] = []

const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'gdbox-playtest-test-'))
  dirs.push(dir)
  return dir
}

beforeEach(async () => {
  worker ??= await import(pathToFileURL(join(host, 'src/index.mjs')).href)
  fakes ??= await import(pathToFileURL(join(host, 'test/fakes.mjs')).href)
  const plan = fakes.fakePlan(
    new Map([
      ['free-key', { userId: 1, paidUntil: 0 }],
      ['paid-key', { userId: 2, paidUntil: Math.floor(Date.now() / 1000) + 86400 }]
    ])
  )
  env = {
    DB: fakes.fakeD1(),
    FILES: fakes.fakeR2(),
    API_HOST: 'playtest.test',
    PLAY_DOMAIN: 'play.test',
    PLAN_ORIGIN: 'https://plan.test',
    fetch: plan.fetch
  }
  // 两个测试账号都已同意发布规范；没同意的情况在 apps/playtest-host 的测试里
  const { RULES_VERSION } = await import(pathToFileURL(join(host, 'src/rules.mjs')).href)
  for (const user of [1, 2]) {
    ;(env.DB as { raw: { prepare: (sql: string) => { run: (...a: unknown[]) => void } } }).raw
      .prepare('INSERT INTO rules_accepted (user_id, version, accepted_at) VALUES (?, ?, ?)')
      .run(user, RULES_VERSION, 0)
  }
})

afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  dirs = []
})

/** 打到 Worker 上的 fetch。真走网络时 Content-Length 由 Node 的 fetch 带上，这里补上 */
const workerFetch = ((input: string | URL | Request, init?: RequestInit) => {
  const headers = new Headers(init?.headers)
  if (init?.body instanceof Uint8Array) headers.set('Content-Length', String(init.body.length))
  return worker.handle(new Request(input, { ...init, headers }), env, {})
}) as typeof fetch

function deps(overrides: Partial<PlaytestDeps> = {}): PlaytestDeps & {
  exported: ReturnType<typeof vi.fn>
  checked: ReturnType<typeof vi.fn>
} {
  const exported = vi.fn(async ({ workDir }: { workDir: string }) => {
    const outDir = join(workDir, 'out')
    mkdirSync(outDir, { recursive: true })
    for (const [name, content] of Object.entries({
      'index.html': '<html>game',
      'index.js': 'engine',
      'index.wasm': 'wasm',
      'index.pck': 'pck-' + Math.random()
    })) {
      writeFileSync(join(outDir, name), content)
    }
    return { outDir, files: await collectFiles(outDir) }
  })
  const checked = vi.fn(async () => {})
  return {
    apiKey: async () => 'free-key',
    apiOrigin: 'https://playtest.test',
    godot: async () => ({ path: 'godot.exe', version: '4.6.1.stable.official.abc' }),
    templateCache: tempDir(),
    workRoot: tempDir(),
    fetchImpl: workerFetch,
    ensureTemplate: async () => 'template.zip',
    unsupportedReason: async () => null,
    exportWeb: exported as unknown as PlaytestDeps['exportWeb'],
    checkWebBuild: checked,
    exported,
    checked,
    ...overrides
  }
}

describe('发布试玩', () => {
  it('导出、自检、上传、发布，拿到能打开的链接；弹窗状态里能找到这个项目', async () => {
    const d = deps()
    const service = new PlaytestService(d)
    const stages: PlaytestProgress['stage'][] = []
    const result = await service.publish('C:/Games/Jumper', 'Jumper', (p) => stages.push(p.stage))
    expect(result.ok ? null : result.error).toBeNull()
    if (!result.ok) return
    expect(result.data.status).toBe('live')
    expect(d.checked).toHaveBeenCalledOnce()
    expect(stages).toEqual(
      expect.arrayContaining(['template', 'export', 'check', 'upload', 'publish'])
    )

    const page = await workerFetch(result.data.url)
    expect(await page.text()).toMatch(/<html>game$/)

    const state = await service.state('C:/Games/Jumper')
    expect(state.ok && state.data.connected && state.data.game?.id).toBe(result.data.id)
  })

  it('免费用户的第二个项目在导出前就被拦下', async () => {
    const d = deps()
    const service = new PlaytestService(d)
    expect((await service.publish('C:/A', 'A', () => {})).ok).toBe(true)
    const second = await service.publish('C:/B', 'B', () => {})
    expect(second).toEqual({ ok: false, error: { code: 'games_limit', detail: { limit: 1 } } })
    expect(d.exported).toHaveBeenCalledTimes(1)
  })

  it('自检截到的封面跟游戏一起传上去，网页里带分享卡片', async () => {
    const d = deps({ checkWebBuild: async () => Buffer.from('jpeg-cover') })
    const result = await new PlaytestService(d).publish('C:/A', 'Cover Game', () => {})
    if (!result.ok) throw new Error(result.error.code)
    const cover = await workerFetch(result.data.url + 'index.cover.jpg')
    expect(await cover.text()).toBe('jpeg-cover')
    const page = await (await workerFetch(result.data.url)).text()
    expect(page).toContain('og:image')
    expect(page).toContain('content="Cover Game"')
  })

  it('版本号取项目设置，带上更新说明；触屏按键的开关传给导出', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'project.godot'), '[application]\n\nconfig/version="0.9.1"\n')
    const d = deps()
    const result = await new PlaytestService(d).publish(dir, 'V', () => {}, {
      note: '  加了第二关  ',
      touchControls: false
    })
    if (!result.ok) throw new Error(result.error.code)
    expect(result.data.versions[0]).toMatchObject({ label: '0.9.1', note: '加了第二关' })
    expect(d.exported.mock.calls[0][0]).toMatchObject({ touchControls: false })
  })

  it('带上封面会超额度时不带封面，照样发布', async () => {
    env.FREE_BYTES = '60'
    const d = deps({ checkWebBuild: async () => Buffer.alloc(200, 1) })
    const result = await new PlaytestService(d).publish('C:/C', 'C', () => {})
    if (!result.ok) throw new Error(result.error.code)
    expect((await workerFetch(result.data.url + 'index.cover.jpg')).status).toBe(404)
  })

  it('超过大小上限在自检和上传之前就拦下，写明超了多少', async () => {
    env.FREE_BYTES = '10'
    const d = deps()
    const result = await new PlaytestService(d).publish('C:/A', 'A', () => {})
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('too_large')
    expect(result.error.detail?.limit).toBe(10)
    expect(result.error.detail?.bytes).toBeGreaterThan(10)
    expect(d.checked).not.toHaveBeenCalled()
  })

  it('没同意发布规范时在导出前拦下，带上规范地址', async () => {
    ;(env.DB as { raw: { prepare: (sql: string) => { run: () => void } } }).raw
      .prepare('DELETE FROM rules_accepted')
      .run()
    const d = deps()
    const service = new PlaytestService(d)
    const state = await service.state('C:/A')
    expect(state.ok && state.data.connected && state.data.rules?.accepted).toBe(false)
    const result = await service.publish('C:/A', 'A', () => {})
    expect(result).toMatchObject({ ok: false, error: { code: 'rules_required' } })
    expect(d.exported).not.toHaveBeenCalled()
    const version = state.ok && state.data.connected ? state.data.rules!.version : ''
    expect((await service.acceptRules(version)).ok).toBe(true)
    expect((await service.publish('C:/A', 'A', () => {})).ok).toBe(true)
  })

  it('发布后把引擎和游戏包传国内镜像，服务端核对过后大陆玩家从镜像下载', async () => {
    const objects = new Map<string, { body: Uint8Array; headers: Record<string, string> }>()
    const keyOf = (url: string): string =>
      decodeURIComponent(new URL(url).pathname.replace(/^\/bucket\//, '').replace(/^\//, ''))
    Object.assign(env, {
      MIRROR_S3_ENDPOINT: 'mirror.test',
      MIRROR_S3_BUCKET: 'bucket',
      MIRROR_S3_ACCESS_KEY_ID: 'ak',
      MIRROR_S3_SECRET_ACCESS_KEY: 'sk',
      MIRROR_PUBLIC_BASE: 'https://bucket.mirror.test',
      MIRROR_FETCH: async (
        url: string,
        init: { method?: string; headers?: Record<string, string> } = {}
      ) => {
        const key = keyOf(url)
        if (init.method === 'PUT') {
          const source = init.headers?.['x-amz-copy-source']
          const from = source && objects.get(decodeURIComponent(source.replace(/^\/bucket\//, '')))
          if (from) objects.set(key, { body: from.body, headers: init.headers ?? {} })
          return new Response(null)
        }
        if (init.method === 'DELETE') {
          objects.delete(key)
          return new Response(null, { status: 204 })
        }
        const found = objects.get(key)
        return found ? new Response(found.body as BodyInit) : new Response(null, { status: 404 })
      }
    })
    const mirrorPut = vi.fn(async (url: string, path: string) => {
      objects.set(keyOf(url), { body: new Uint8Array(await readFile(path)), headers: {} })
    })
    const d = deps({ mirrorPut })
    const stages: string[] = []
    const result = await new PlaytestService(d).publish('C:/M', 'M', (p) => stages.push(p.stage))
    if (!result.ok) throw new Error(result.error.code)
    expect(stages).toContain('mirror')
    expect(mirrorPut).toHaveBeenCalledTimes(2)
    const finals = [...objects.keys()].filter((k) => k.startsWith('gdbox/play/b/'))
    expect(finals).toHaveLength(2)

    const request = new Request(result.data.url)
    Object.defineProperty(request, 'cf', { value: { country: 'CN' } })
    const html = await (await worker.handle(request, env, {})).text()
    expect(html).toContain('"index.wasm":"https://bucket.mirror.test/gdbox/play/b/')
    expect(html).toContain('"index.pck":"https://bucket.mirror.test/gdbox/play/b/')
  })

  it('没连 Box Plan 不发请求', async () => {
    const fetchImpl = vi.fn()
    const service = new PlaytestService(deps({ apiKey: async () => null, fetchImpl }))
    expect(await service.state('C:/A')).toEqual({ ok: true, data: { connected: false } })
    expect((await service.publish('C:/A', 'A', () => {})).ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('Godot 太旧或是 C# 版，不导出', async () => {
    const old = deps({ godot: async () => ({ path: 'g', version: '4.2.2.stable.official' }) })
    expect(await new PlaytestService(old).publish('C:/A', 'A', () => {})).toMatchObject({
      ok: false,
      error: { code: 'godot_too_old' }
    })
    const mono = deps({ godot: async () => ({ path: 'g', version: '4.6.1.stable.mono.official' }) })
    expect(await new PlaytestService(mono).publish('C:/A', 'A', () => {})).toMatchObject({
      ok: false,
      error: { code: 'csharp' }
    })
    expect(old.exported).not.toHaveBeenCalled()
  })

  it('自检没过不上传', async () => {
    const d = deps({
      checkWebBuild: async () => {
        const { PlaytestError } = await import('./client')
        throw new PlaytestError('check_failed', { lines: ['WebGL2 unavailable'] })
      }
    })
    const service = new PlaytestService(d)
    const result = await service.publish('C:/A', 'A', () => {})
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'check_failed', detail: { lines: ['WebGL2 unavailable'] } }
    })
    const state = await service.state('C:/A')
    expect(state.ok && state.data.connected && state.data.game).toBeNull()
  })

  it('换链接、停止发布', async () => {
    const service = new PlaytestService(deps())
    const published = await service.publish('C:/A', 'A', () => {})
    if (!published.ok) throw new Error('publish failed')
    const rotated = await service.rotate(published.data.id)
    expect(rotated.ok && rotated.data.url).not.toBe(published.data.url)
    expect((await service.stop(published.data.id)).ok).toBe(true)
    const state = await service.state('C:/A')
    expect(state.ok && state.data.connected && state.data.game).toBeNull()
  })

  it('项目标识不随斜杠和大小写变（Windows）', () => {
    if (process.platform !== 'win32') return
    expect(projectKey('C:\\Games\\Jumper\\')).toBe(projectKey('c:/games/jumper'))
  })
})

describe('网页导出', () => {
  it('Godot 版本号换成模板版本', () => {
    expect(webTemplateVersion('4.6.1.stable.official.a13da4feb')).toEqual({
      version: '4.6.1.stable'
    })
    expect(webTemplateVersion('4.6.stable.official')).toEqual({ version: '4.6.stable' })
    expect(webTemplateVersion('4.7.beta2.official')).toEqual({ version: '4.7.beta2' })
    expect(webTemplateVersion('4.2.2.stable.official')).toEqual({ error: 'godot_too_old' })
    expect(webTemplateVersion('4.6.1.stable.mono.official')).toEqual({ error: 'csharp' })
  })

  it('预设是单线程、指向下载好的模板', () => {
    const text = presetText('C:\\Users\\me\\tpl\\web_nothreads_release.zip')
    expect(text).toContain('variant/thread_support=false')
    expect(text).toContain('custom_template/release="C:/Users/me/tpl/web_nothreads_release.zip"')
  })

  it('只收网页导出的文件', async () => {
    const dir = tempDir()
    for (const name of [
      'index.html',
      'index.js',
      'index.wasm',
      'index.pck',
      'index.icon.png',
      'notes.txt'
    ]) {
      writeFileSync(join(dir, name), name)
    }
    expect((await collectFiles(dir)).map((f) => f.name)).toEqual([
      'index.html',
      'index.icon.png',
      'index.js',
      'index.pck',
      'index.wasm'
    ])
  })

  it('认出 C# 和 GDExtension 项目，不看 .godot 缓存', async () => {
    const dir = tempDir()
    mkdirSync(join(dir, '.godot'), { recursive: true })
    writeFileSync(join(dir, '.godot', 'x.cs'), '')
    expect(await unsupportedReason(dir)).toBeNull()
    mkdirSync(join(dir, 'scripts'))
    writeFileSync(join(dir, 'scripts', 'Player.cs'), '')
    expect(await unsupportedReason(dir)).toBe('csharp')
  })

  it('模板下载一次后用缓存', async () => {
    const cacheRoot = tempDir()
    const fetchImpl = vi.fn<(url: string) => Promise<Response>>(
      async () => new Response('PK template', { headers: { 'Content-Length': '11' } })
    )
    const options = {
      version: '4.6.1.stable',
      cacheRoot,
      apiOrigin: 'https://playtest.test',
      fetchImpl: fetchImpl as unknown as typeof fetch
    }
    const path = await ensureTemplate(options)
    expect(await readFile(path, 'utf8')).toBe('PK template')
    await ensureTemplate(options)
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(fetchImpl.mock.calls[0][0]).toBe(
      'https://playtest.test/v1/templates/4.6.1.stable/web_nothreads_release.zip'
    )
  })
})
