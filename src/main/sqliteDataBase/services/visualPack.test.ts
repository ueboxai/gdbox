/** @vitest-environment node */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { VisualPackStatus } from '../../../shared/visualPack'
import { VisualPack } from './visualPack'
import { activateVisualForVault } from './visualPackReady'
import { PACK_FILES, RUNTIME_ZIP, type PackFile } from './visualPackFiles'

let root: string
beforeEach(async () => {
  // 用户名是中文、路径带空格都很常见
  root = join(await mkdtemp(join(tmpdir(), 'pack-')), '图像 搜索')
})
afterEach(() => rm(join(root, '..'), { recursive: true, force: true, maxRetries: 5 }))

const zip = new AdmZip()
zip.addFile('python.exe', Buffer.from('python'))
zip.addFile('site-packages/torch/__init__.py', Buffer.from('torch'))
const BODIES: Record<string, Buffer> = {
  'model/config.json': Buffer.from('{"model":1}'),
  'model/model.safetensors': Buffer.from('weights'.repeat(500)),
  [RUNTIME_ZIP]: zip.toBuffer()
}
const sha = (body: Buffer): string => createHash('sha256').update(body).digest('hex')
const FILES: PackFile[] = Object.entries(BODIES).map(([path, body]) => ({
  path,
  size: body.length,
  sha256: sha(body)
}))
const R2 = 'https://r2.test/v1'
const CN = 'https://cn.test/v1'

type Reply = Response | Promise<Response> | undefined
type FakeFetch = Mock<(url: string, init: RequestInit) => Promise<Response>>
/** 支持断点续传的下载服务。`override` 回了东西就用它的 */
function server(override?: (url: string, init: RequestInit) => Reply): FakeFetch {
  return vi.fn(async (url: string, init: RequestInit) => {
    init.signal?.throwIfAborted()
    const custom = override?.(url, init)
    if (custom) return custom
    const body = BODIES[url.replace(`${R2}/`, '').replace(`${CN}/`, '')]
    const from = /bytes=(\d+)-/.exec(new Headers(init.headers).get('range') ?? '')?.[1]
    return new Response(new Uint8Array(body.subarray(Number(from ?? 0))), {
      status: from ? 206 : 200
    })
  })
}
/** 应答了但一直不给数据，直到被中断 */
const hanging = (init: RequestInit, first?: Buffer): Response =>
  new Response(
    new ReadableStream({
      start(controller) {
        if (first) controller.enqueue(new Uint8Array(first))
        init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason))
      }
    })
  )

function create(
  fetch: FakeFetch,
  extra: Partial<ConstructorParameters<typeof VisualPack>[0]> = {}
): { pack: VisualPack; seen: VisualPackStatus[]; verify: Mock<() => Promise<void>> } {
  const seen: VisualPackStatus[] = []
  const verify = vi.fn(async () => undefined)
  const pack = new VisualPack({
    root,
    sources: [R2, CN],
    fetch,
    files: FILES,
    unpackedBytes: 100,
    verify,
    onChange: (status) => seen.push(status),
    ...extra
  })
  return { pack, seen, verify }
}
const hosts = (fetch: FakeFetch): string[] => fetch.mock.calls.map(([url]) => new URL(url).host)

describe('安装', () => {
  it('下载、解压、试运行都过了才算装好，第一条线路通就不碰第二条', async () => {
    const fetch = server()
    const onInstalled = vi.fn(() => expect(seen.at(-1)?.state).toBe('installing'))
    const { pack, seen, verify } = create(fetch, { onInstalled })
    expect((await pack.status()).state).toBe('missing')

    expect(await pack.install('v')).toBe(true)

    expect(onInstalled).toHaveBeenCalledExactlyOnceWith('v')
    expect(verify).toHaveBeenCalledOnce()
    expect(new Set(hosts(fetch))).toEqual(new Set(['r2.test']))
    expect(seen.at(-1)?.state).toBe('ready')
    expect(await readFile(join(root, 'runtime/site-packages/torch/__init__.py'), 'utf8')).toBe(
      'torch'
    )
    expect(existsSync(join(root, RUNTIME_ZIP))).toBe(false)
    expect(pack.installed()).toBe(true)
  })

  it('连不上第一条线路就换第二条，后面的文件不再回头试', async () => {
    const fetch = server((url) => (url.startsWith(R2) ? Promise.reject(new Error('x')) : undefined))
    const { pack } = create(fetch)
    expect(await pack.install()).toBe(true)
    expect(hosts(fetch).filter((host) => host === 'r2.test')).toHaveLength(1)
  })

  it('第一条线路连上了却没应答，也会换', async () => {
    const fetch = server((url, init) =>
      url.startsWith(R2)
        ? new Promise((_, reject) =>
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
          )
        : undefined
    )
    const { pack } = create(fetch, { connectMs: 30 })
    expect(await pack.install()).toBe(true)
  })

  it('点「切换线路」从断点接着下', async () => {
    const weights = BODIES['model/model.safetensors']
    const fetch = server((url, init) =>
      url === `${R2}/model/model.safetensors` ? hanging(init, weights.subarray(0, 1000)) : undefined
    )
    const { pack } = create(fetch)
    const done = pack.install()
    await vi.waitFor(async () => expect((await pack.status()).receivedBytes).toBeGreaterThan(1000))
    expect((await pack.status()).canSwitch).toBe(true)

    pack.switchSource()

    expect(await done).toBe(true)
    const resumed = fetch.mock.calls.find(([url]) => url === `${CN}/model/model.safetensors`)
    expect(new Headers(resumed?.[1].headers).get('range')).toBe('bytes=1000-')
    expect(await readFile(join(root, 'model/model.safetensors'))).toEqual(weights)
  })

  it('两条线路都不通就报网络错误，下好的部分留着', async () => {
    await mkdir(join(root, 'model'), { recursive: true })
    await writeFile(join(root, 'model/model.safetensors.part'), 'weights')
    const fetch = server(() => Promise.reject(new Error('offline')))
    const { pack } = create(fetch)
    expect(await pack.install()).toBe(false)
    expect(await pack.status()).toMatchObject({
      state: 'missing',
      error: 'network',
      receivedBytes: 7
    })
  })

  it('给的内容比预期长或对不上，报文件不完整，不装', async () => {
    const fetch = server(() => new Response('x'.repeat(100_000)))
    const { pack, verify } = create(fetch)
    expect(await pack.install()).toBe(false)
    expect((await pack.status()).error).toBe('checksum')
    expect(verify).not.toHaveBeenCalled()
  })

  it('续传时碰上网络登录页，已经下好的部分不丢', async () => {
    const part = join(root, 'model/model.safetensors.part')
    await mkdir(join(root, 'model'), { recursive: true })
    await writeFile(part, BODIES['model/model.safetensors'].subarray(0, 1000))
    const fetch = server((url) =>
      url.endsWith('model.safetensors') ? new Response('<html>请登录</html>') : undefined
    )
    const { pack } = create(fetch, { retryMs: [] })
    expect(await pack.install()).toBe(false)
    expect((await readFile(part)).length).toBe(1000)
  })

  it('取消后停下，不算出错', async () => {
    const { pack } = create(server((_url, init) => hanging(init)))
    const done = pack.install()
    await vi.waitFor(async () => expect((await pack.status()).state).toBe('downloading'))
    await pack.cancel()
    expect(await done).toBe(false)
    const status = await pack.status()
    expect(status.state).toBe('missing')
    expect(status.error).toBeUndefined()
  })

  it('装好了但模型跑不起来，如实报错', async () => {
    const onInstalled = vi.fn()
    const { pack } = create(server(), {
      onInstalled,
      verify: () => Promise.reject(new Error('modelFailed'))
    })
    expect(await pack.install()).toBe(false)
    expect((await pack.status()).error).toBe('load')
    expect(onInstalled).not.toHaveBeenCalled()
    expect(pack.installed()).toBe(false)
    const fetch = server()
    const retry = create(fetch)
    expect(await retry.pack.status()).toMatchObject({ state: 'missing', error: 'load' })
    expect(await retry.pack.install()).toBe(true)
    expect(retry.verify).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
    expect((await create(fetch).pack.status()).state).toBe('ready')
  })

  it('试运行尚未结束时取消，迟到的成功不能启用索引', async () => {
    const gate = Promise.withResolvers<void>()
    const onInstalled = vi.fn()
    const verify = vi.fn(() => gate.promise)
    const { pack } = create(server(), { verify, onInstalled })
    const result = pack.install()
    await vi.waitFor(() => expect(verify).toHaveBeenCalledOnce())
    const cancelling = pack.cancel()
    gate.resolve()
    await cancelling
    expect(await result).toBe(false)
    expect(onInstalled).not.toHaveBeenCalled()
    expect(create(server()).pack.installed()).toBe(false)
  })

  it('没配下载地址就不提供安装，也不联网', async () => {
    const fetch = server()
    const { pack } = create(fetch, { sources: [] })
    expect((await pack.status()).state).toBe('unsupported')
    expect(await pack.install()).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('下到一半两条线路都断了，隔一会儿自己接着下', async () => {
    let cut = 2
    const weights = BODIES['model/model.safetensors']
    const fetch = server((url) => {
      if (!url.endsWith('model.safetensors') || cut-- <= 0) return undefined
      return cut
        ? new Response(new Uint8Array(weights.subarray(0, 700)))
        : Promise.reject(new Error('offline'))
    })
    const { pack } = create(fetch, { retryMs: [10] })
    expect(await pack.install()).toBe(true)
    expect(await readFile(join(root, 'model/model.safetensors'))).toEqual(weights)
  })

  it('没下完就退出，下次启动从断点接着下，仍给当初的资产库启用', async () => {
    const weights = BODIES['model/model.safetensors']
    const first = create(
      server((url, init) =>
        url.endsWith('model.safetensors') ? hanging(init, weights.subarray(0, 700)) : undefined
      )
    )
    void first.pack.install('v')
    await vi.waitFor(async () =>
      expect((await first.pack.status()).receivedBytes).toBeGreaterThan(700)
    )

    // 盒子退出时不会调 cancel；另起一个就当重启
    const onInstalled = vi.fn()
    const fetch = server()
    const next = create(fetch, { onInstalled })
    expect(await next.pack.resume()).toBe(true)
    const [, init] = fetch.mock.calls.find(([url]) => url.endsWith('model.safetensors'))!
    expect(new Headers(init.headers).get('range')).toBe('bytes=700-')
    expect(onInstalled).toHaveBeenCalledExactlyOnceWith('v')
    await first.pack.cancel()
  })

  it('下载时切到别的库不会误启用，回到原库启用成功后才消费记录', async () => {
    const { pack } = create(server())
    expect(await pack.install('A')).toBe(true)
    const enable = vi.fn()
    expect(activateVisualForVault(root, 'B', enable)).toBe(false)
    expect(enable).not.toHaveBeenCalled()
    enable.mockImplementationOnce(() => {
      throw new Error('busy')
    })
    expect(() => activateVisualForVault(root, 'A', enable)).toThrow('busy')
    expect(activateVisualForVault(root, 'A', enable)).toBe(true)
    expect(activateVisualForVault(root, 'A', enable)).toBe(false)
    expect(enable).toHaveBeenCalledTimes(2)
    expect(pack.installed()).toBe(true)
  })

  it('没点过安装、取消过、装好了，启动时都不联网', async () => {
    const fetch = server((_url, init) => hanging(init))
    const { pack } = create(fetch)
    expect(await pack.resume()).toBe(false)
    expect(fetch).not.toHaveBeenCalled()

    void pack.install('v')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    await pack.cancel()
    fetch.mockClear()
    expect(await create(fetch).pack.resume()).toBe(false)
    expect(fetch).not.toHaveBeenCalled()

    await create(server()).pack.install('v')
    expect(await create(fetch).pack.resume()).toBe(false)
  })

  it('卸载后可以重新安装', async () => {
    const { pack } = create(server())
    await pack.install()
    await pack.remove()
    expect(existsSync(root)).toBe(false)
    expect((await pack.status()).state).toBe('missing')
    expect(await pack.install()).toBe(true)
  })
})

it('文件清单里有模型进程要用的每一个文件', () => {
  const paths = PACK_FILES.map((file) => file.path)
  for (const name of ['model.safetensors', 'config.json', 'tokenizer.json'])
    expect(paths).toContain(`model/${name}`)
  expect(paths).toContain('model/preprocessor_config.json')
  expect(paths).toContain(RUNTIME_ZIP)
})
