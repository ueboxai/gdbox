import { mkdir, readFile, rm, statfs, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { BuiltinSttError, BuiltinSttStatus } from '../../../../shared/builtinStt'
import {
  DownloadError,
  acceptDownload,
  downloadErrorCode,
  sizeOf,
  transfer,
  type DownloadFetch
} from '../../../utils/resumableDownload'
import {
  MODEL_FILES,
  downloadedFinal,
  downloadedStreaming,
  findModels,
  modelExists,
  type FinalModel,
  type FoundModels,
  type ModelFile,
  type StreamingModel
} from './modelFiles'

/**
 * 内置语音识别的模型：下载、校验、复用用户已有的、报告现在是什么状态。
 *
 * 只有用户点了「下载」才联网。没下完的留着 `.part`，下次从断点接着下。
 */

export interface ReadyModels {
  streaming: StreamingModel
  final: FinalModel
}

export interface ModelStoreOptions {
  /** 模型目录 */
  root: string
  fetch: DownloadFetch
  onChange: (status: BuiltinSttStatus) => void
  files?: readonly ModelFile[]
  /** 连接、下载途中多久没动静算断了 */
  stallMs?: number
}

/** 选下载源时最多等这么久 */
const PICK_SOURCE_MS = 10_000
const STALL_MS = 30_000

export class BuiltinSttModelStore {
  private readonly files: readonly ModelFile[]
  private readonly stallMs: number
  private job: { controller: AbortController; total: number; received: number } | null = null
  /** 正在下的那一次。删文件之前要等它真的停下，Windows 上写着的文件删不掉 */
  private running: Promise<void> = Promise.resolve()
  private error: BuiltinSttError | undefined
  /** 用户指定的文件夹和在里面认出来的模型。undefined 是还没读过 */
  private custom: ({ folder: string } & FoundModels) | null | undefined

  constructor(private readonly options: ModelStoreOptions) {
    this.files = options.files ?? MODEL_FILES
    this.stallMs = options.stallMs ?? STALL_MS
  }

  private get folderFile(): string {
    return join(this.options.root, 'folder.json')
  }

  private async readCustom(): Promise<({ folder: string } & FoundModels) | null> {
    if (this.custom === undefined) {
      const folder = await readFile(this.folderFile, 'utf8')
        .then((text) => (JSON.parse(text) as { folder?: unknown }).folder)
        .catch(() => null)
      this.custom = typeof folder === 'string' ? { folder, ...(await findModels(folder)) } : null
    }
    if (!this.custom) return null
    // 用户可能把文件夹挪走了：少了哪个就当没有哪个
    const { folder, streaming, final } = this.custom
    return {
      folder,
      ...(streaming && (await modelExists(streaming)) ? { streaming } : {}),
      ...(final && (await modelExists(final)) ? { final } : {})
    }
  }

  private async missingFiles(custom: FoundModels | null): Promise<ModelFile[]> {
    const missing: ModelFile[] = []
    for (const file of this.files) {
      if (custom?.[file.part]) continue
      if ((await sizeOf(join(this.options.root, file.path))) !== file.size) missing.push(file)
    }
    return missing
  }

  /** 两个模型都在就给出路径，差一个都回 null */
  async models(): Promise<ReadyModels | null> {
    const custom = await this.readCustom()
    if ((await this.missingFiles(custom)).length) return null
    return {
      streaming: custom?.streaming ?? downloadedStreaming(this.options.root),
      final: custom?.final ?? downloadedFinal(this.options.root)
    }
  }

  async status(): Promise<BuiltinSttStatus> {
    const custom = await this.readCustom()
    const extra = {
      ...(custom && (custom.streaming || custom.final) ? { folder: custom.folder } : {}),
      ...(this.error ? { error: this.error } : {})
    }
    if (this.job) {
      const { total, received } = this.job
      return { state: 'downloading', totalBytes: total, receivedBytes: received, ...extra }
    }
    const missing = await this.missingFiles(custom)
    const partial = await Promise.all(missing.map((file) => this.partialSize(file)))
    return {
      state: missing.length ? 'missing' : 'ready',
      totalBytes: missing.reduce((sum, file) => sum + file.size, 0),
      receivedBytes: partial.reduce((sum, size) => sum + size, 0),
      ...extra
    }
  }

  private async notify(): Promise<void> {
    this.options.onChange(await this.status())
  }

  private partPath(file: ModelFile): string {
    return join(this.options.root, `${file.path}.part`)
  }

  private async partialSize(file: ModelFile): Promise<number> {
    return Math.min(await sizeOf(this.partPath(file)), file.size)
  }

  /** 引擎加载成功或失败时报过来，设置页要能看见 */
  async setLoadError(failed: boolean): Promise<void> {
    if (failed === (this.error === 'load')) return
    this.error = failed ? 'load' : undefined
    await this.notify()
  }

  /** 下载缺的那些。已经在下就什么都不做；失败的原因进 `status().error` */
  download(): Promise<void> {
    if (!this.job) this.running = this.run()
    return this.running
  }

  private async run(): Promise<void> {
    const controller = new AbortController()
    const job = { controller, total: 0, received: 0 }
    this.job = job
    this.error = undefined
    try {
      const missing = await this.missingFiles(await this.readCustom())
      const done = new Map<ModelFile, number>()
      for (const file of missing) done.set(file, await this.partialSize(file))
      const sum = (): number => [...done.values()].reduce((total, size) => total + size, 0)
      job.total = missing.reduce((total, file) => total + file.size, 0)
      job.received = sum()
      await this.notify()

      await mkdir(this.options.root, { recursive: true })
      const disk = await statfs(this.options.root)
      if (disk.bavail * disk.bsize < job.total - job.received) throw new DownloadError('disk')

      let percent = -1
      for (const file of missing) {
        await this.downloadFile(file, controller.signal, (size) => {
          done.set(file, size)
          job.received = sum()
          // 只在整数百分比变化时通知，否则大文件会往界面灌几万条消息
          const next = Math.floor((job.received / job.total) * 100)
          if (next === percent) return
          percent = next
          void this.notify()
        })
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        this.error = downloadErrorCode(error)
        console.warn('[内置语音识别] 模型下载失败:', error)
      }
    } finally {
      this.job = null
      await this.notify()
    }
  }

  /** 停止下载，已经下好的部分留着下次接着下 */
  async cancel(): Promise<void> {
    this.job?.controller.abort()
    await this.running
  }

  private async downloadFile(
    file: ModelFile,
    signal: AbortSignal,
    onSize: (size: number) => void
  ): Promise<void> {
    const target = join(this.options.root, file.path)
    const part = this.partPath(file)
    await mkdir(dirname(target), { recursive: true })

    let last: unknown = new DownloadError('network')
    let complete = (await sizeOf(part)) === file.size
    for (const url of complete ? [] : await this.orderSources(file, signal)) {
      try {
        await transfer(url, {
          fetch: this.options.fetch,
          part,
          size: file.size,
          signal,
          stallMs: this.stallMs,
          onSize
        })
        complete = true
        break
      } catch (error) {
        signal.throwIfAborted()
        // 换个源救不了磁盘的问题
        if (downloadErrorCode(error) !== 'network') throw error
        last = error
      }
    }
    if (!complete) throw last

    await acceptDownload(part, target, file.sha256, signal)
  }

  /** 先应答的源排第一。国内连 Hugging Face 要等到超时才失败，不能按固定顺序试 */
  private async orderSources(file: ModelFile, signal: AbortSignal): Promise<string[]> {
    const controller = new AbortController()
    const timeout = AbortSignal.any([
      signal,
      controller.signal,
      AbortSignal.timeout(PICK_SOURCE_MS)
    ])
    const probe = async (url: string): Promise<string> => {
      const response = await this.options.fetch(url, {
        signal: timeout,
        headers: { Range: 'bytes=0-0' }
      })
      void response.body?.cancel().catch(() => undefined)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return url
    }
    const first = await Promise.any(file.urls.map(probe)).catch(() => null)
    controller.abort()
    signal.throwIfAborted()
    if (!first) throw new DownloadError('network')
    return [first, ...file.urls.filter((url) => url !== first)]
  }

  /** 改用用户自己的模型文件夹。一个能用的都没认出来就回 false，原来的设置不动 */
  async useFolder(folder: string): Promise<boolean> {
    const found = await findModels(folder)
    if (!found.streaming && !found.final) return false
    await this.cancel()
    await mkdir(this.options.root, { recursive: true })
    await writeFile(this.folderFile, JSON.stringify({ folder }), 'utf8')
    this.custom = { folder, ...found }
    this.error = undefined
    await this.notify()
    return true
  }

  /** 移除模型：指定的文件夹只是不再使用，里面的文件不动；自己下载的删掉 */
  async remove(): Promise<void> {
    await this.cancel()
    const custom = await this.readCustom()
    if (custom) await rm(this.folderFile, { force: true })
    else {
      for (const file of this.files) {
        // 识别进程刚被关掉，系统放开它占着的文件要一小会儿
        const retry = { force: true, maxRetries: 10, retryDelay: 100 }
        await rm(join(this.options.root, file.path), retry)
        await rm(this.partPath(file), retry)
      }
    }
    this.custom = null
    this.error = undefined
    await this.notify()
  }
}
