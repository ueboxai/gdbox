/** @vitest-environment node */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { BuiltinSttStatus } from '../../../../shared/builtinStt'
import type { ModelFile } from './modelFiles'
import { BuiltinSttModelStore } from './modelStore'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'stt-store-'))
})
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))

const STREAMING = Buffer.from('streaming-model-bytes'.repeat(50))
const FINAL = Buffer.from('final-model-bytes'.repeat(200))
const file = (part: ModelFile['part'], path: string, body: Buffer): ModelFile => ({
  part,
  path,
  size: body.length,
  sha256: createHash('sha256').update(body).digest('hex'),
  urls: [`https://a.test/${path}`, `https://b.test/${path}`]
})
const FILES = [
  file('streaming', 'streaming/model.onnx', STREAMING),
  file('final', 'final/model.onnx', FINAL)
]
const bodyOf = (url: string): Buffer => (url.includes('streaming') ? STREAMING : FINAL)

/** 支持断点续传的下载服务。`override` 回了东西就用它的 */
type FakeFetch = Mock<(url: string, init: RequestInit) => Promise<Response>>
function server(override?: (url: string, range: string | null) => Response | undefined): FakeFetch {
  return vi.fn(async (url: string, init: RequestInit) => {
    init.signal?.throwIfAborted()
    const range = new Headers(init.headers).get('range')
    const custom = override?.(url, range)
    if (custom) return custom
    const body = bodyOf(url)
    const [, from, to] = /bytes=(\d+)-(\d*)/.exec(range ?? '') ?? []
    if (from === undefined) return new Response(new Uint8Array(body))
    return new Response(new Uint8Array(body.subarray(+from, to ? +to + 1 : undefined)), {
      status: 206
    })
  })
}

function create(
  fetch: FakeFetch,
  stallMs?: number
): { store: BuiltinSttModelStore; seen: BuiltinSttStatus[] } {
  const seen: BuiltinSttStatus[] = []
  const store = new BuiltinSttModelStore({
    root,
    fetch,
    files: FILES,
    stallMs,
    onChange: (status) => seen.push(status)
  })
  return { store, seen }
}

const TOTAL = STREAMING.length + FINAL.length
const isProbe = (range: string | null): boolean => range === 'bytes=0-0'

describe('下载', () => {
  it('没下载过就是缺模型；下完两个都在，过程里报进度', async () => {
    const { store, seen } = create(server())
    expect(await store.status()).toEqual({ state: 'missing', totalBytes: TOTAL, receivedBytes: 0 })
    expect(await store.models()).toBeNull()

    await store.download()

    expect(seen[0].state).toBe('downloading')
    expect(seen.at(-1)).toEqual({ state: 'ready', totalBytes: 0, receivedBytes: 0 })
    expect(await readFile(join(root, 'final/model.onnx'))).toEqual(FINAL)
    expect(await store.models()).not.toBeNull()
  })

  it('接着上次没下完的往下下', async () => {
    await mkdir(join(root, 'final'), { recursive: true })
    await writeFile(join(root, 'final/model.onnx.part'), FINAL.subarray(0, 1000))
    const fetch = server()
    const { store } = create(fetch)
    expect((await store.status()).receivedBytes).toBe(1000)

    await store.download()

    const ranges = fetch.mock.calls.map(([, init]) => new Headers(init.headers).get('range'))
    expect(ranges).toContain('bytes=1000-')
    expect(await readFile(join(root, 'final/model.onnx'))).toEqual(FINAL)
  })

  it('不支持续传的源从头给了整份，不会接在旧的后面', async () => {
    await mkdir(join(root, 'final'), { recursive: true })
    await writeFile(join(root, 'final/model.onnx.part'), FINAL.subarray(0, 1000))
    const { store } = create(
      server((url, range) =>
        isProbe(range)
          ? undefined
          : new Response(new Uint8Array(bodyOf(url)), {
              status: 200,
              headers: { 'content-length': String(bodyOf(url).length) }
            })
      )
    )
    await store.download()
    expect(await readFile(join(root, 'final/model.onnx'))).toEqual(FINAL)
  })

  it('一个源不通就用另一个；下到一半断了换源接着下', async () => {
    const { store } = create(
      server((url, range) => {
        if (url.startsWith('https://b.test')) return undefined
        if (isProbe(range)) return undefined
        return new Response(new Uint8Array(bodyOf(url).subarray(0, 10)), { status: 206 })
      })
    )
    await store.download()
    expect((await store.status()).state).toBe('ready')
  })

  it.each([true, false])(
    '第一个源回的是登录页（报长度：%s）：不当断点，换源从头下完',
    async (withLength) => {
      const page = '<html>请先登录</html>'
      const fetch = server((url) =>
        url.startsWith('https://a.test')
          ? new Response(page, {
              headers: withLength ? { 'content-length': String(Buffer.byteLength(page)) } : {}
            })
          : undefined
      )
      const { store } = create(fetch)
      await store.download()

      expect(await store.status()).toEqual({ state: 'ready', totalBytes: 0, receivedBytes: 0 })
      const resumed = fetch.mock.calls
        .map(([, init]) => new Headers(init.headers).get('range'))
        .filter((range) => range && !isProbe(range))
      expect(resumed).toEqual([])
    }
  )

  it('全都连不上：说明是网络问题', async () => {
    const { store } = create(server(() => new Response(null, { status: 503 })))
    await store.download()
    expect(await store.status()).toMatchObject({ state: 'missing', error: 'network' })
  })

  it('连上之后没动静，到时间就算断了', async () => {
    const { store } = create(
      server((_url, range) =>
        isProbe(range) ? undefined : new Response(new ReadableStream({}), { status: 206 })
      ),
      30
    )
    await store.download()
    expect(await store.status()).toMatchObject({ state: 'missing', error: 'network' })
  })

  it('内容对不上就不用，也不留着坏文件当断点', async () => {
    const { store } = create(
      server((url, range) =>
        isProbe(range)
          ? undefined
          : new Response(new Uint8Array(Buffer.alloc(bodyOf(url).length, 1)), { status: 200 })
      )
    )
    await store.download()
    expect(await store.status()).toEqual({
      state: 'missing',
      totalBytes: TOTAL,
      receivedBytes: 0,
      error: 'checksum'
    })
  })

  it('取消不算出错，已经下好的留着', async () => {
    const { store } = create(
      server((url, range) => {
        if (isProbe(range) || url.includes('streaming')) return undefined
        return new Response(
          new ReadableStream({
            start: (controller) => controller.enqueue(new Uint8Array(FINAL.subarray(0, 500)))
          }),
          { status: 206 }
        )
      })
    )
    const running = store.download()
    await vi.waitFor(async () =>
      expect((await store.status()).receivedBytes).toBe(STREAMING.length + 500)
    )
    await store.cancel()
    await running
    const status = await store.status()
    expect(status).toMatchObject({ state: 'missing', totalBytes: FINAL.length })
    expect(status.error).toBeUndefined()
  })

  it('点两次只下一份', async () => {
    const fetch = server()
    const { store } = create(fetch)
    await Promise.all([store.download(), store.download()])
    const full = fetch.mock.calls.filter(([, init]) => !new Headers(init.headers).get('range'))
    expect(full).toHaveLength(2)
  })
})

describe('移除', () => {
  it('删掉自己下载的', async () => {
    const { store } = create(server())
    await store.download()
    await store.remove()
    expect((await store.status()).state).toBe('missing')
    await expect(stat(join(root, 'final/model.onnx'))).rejects.toThrow()
  })
})

describe('加载失败', () => {
  it('文件都在但引擎加载不了，状态里要看得见；下次加载成功就清掉', async () => {
    const { store, seen } = create(server())
    await store.download()
    await store.setLoadError(true)
    expect(seen.at(-1)).toMatchObject({ state: 'ready', error: 'load' })
    await store.setLoadError(false)
    expect(seen.at(-1)?.error).toBeUndefined()
  })
})

describe('用户自己的模型文件夹', () => {
  const metadata = (type: string): Buffer =>
    Buffer.concat([
      Buffer.from([0x0a, 10]),
      Buffer.from('model_type'),
      Buffer.from([0x12, type.length]),
      Buffer.from(type)
    ])

  async function senseFolder(): Promise<string> {
    const folder = await mkdtemp(join(tmpdir(), 'stt-own-'))
    await writeFile(join(folder, 'model.onnx'), metadata('sense_voice_ctc'))
    await writeFile(join(folder, 'tokens.txt'), 't')
    return folder
  }

  it('已经有的不再下载，缺的那个照常下；重启后还记得', async () => {
    const folder = await senseFolder()
    try {
      const { store } = create(server())
      expect(await store.useFolder(folder)).toBe(true)
      expect(await store.status()).toEqual({
        state: 'missing',
        totalBytes: STREAMING.length,
        receivedBytes: 0,
        folder
      })
      await store.download()
      const again = create(server()).store
      expect((await again.models())?.final.model).toBe(join(folder, 'model.onnx'))

      // 只是不再使用，用户自己的文件一个都不能动
      await again.remove()
      expect((await again.status()).folder).toBeUndefined()
      expect((await stat(join(folder, 'model.onnx'))).isFile()).toBe(true)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('文件夹后来被删了，就回到缺模型', async () => {
    const folder = await senseFolder()
    const { store } = create(server())
    await store.useFolder(folder)
    await rm(folder, { recursive: true, force: true })
    expect(await store.status()).toEqual({ state: 'missing', totalBytes: TOTAL, receivedBytes: 0 })
  })

  it('里面没有能用的模型，原来的设置不动', async () => {
    const { store } = create(server())
    expect(await store.useFolder(root)).toBe(false)
    expect((await store.status()).folder).toBeUndefined()
  })
})
