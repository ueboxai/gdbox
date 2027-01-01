import { existsSync, statSync } from 'node:fs'
import { mkdir, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { VisualPackError, VisualPackStatus } from '../../../shared/visualPack'
import {
  DownloadError,
  acceptDownload,
  downloadErrorCode,
  sizeOf,
  transfer,
  type DownloadFetch
} from '../../utils/resumableDownload'
import { extractZip } from '../../services/asset/zipExtract'
import { PACK_FILES, RUNTIME_ZIP, UNPACKED_BYTES, type PackFile } from './visualPackFiles'
import { VERIFIED, visualPackReady } from './visualPackReady'

/**
 * 图像搜索的一键安装：下载模型和运行环境、校验、解压、试运行。
 *
 * 线路按 `sources` 的顺序用：能连上就一直用第一条，连不上、断了或卡住不动才换下一条。
 * 不拿网速自动换 —— 慢但能用的时候，由用户点「切换线路」。各条线路放的是同一份文件，
 * 换过去接着断点下，最后由 sha256 把关。
 *
 * 近 2 GB 要下很久，中途断网、关掉盒子都很正常：断网时隔一会儿自己重试；没装完就退出的，
 * 靠 `pending.json` 在下次启动时接着下。用户取消了就不再自动下。
 */
export interface VisualPackOptions {
  /** 装到哪里 */
  root: string
  /** 下载地址的前缀，排在前面的先用。空的就是没有安装包可下 */
  sources: readonly string[]
  fetch: DownloadFetch
  onChange: (status: VisualPackStatus) => void
  /** 装好后试跑一次模型，跑不了就抛错 */
  verify: () => Promise<void>
  /**
   * 装好了，`vaultId` 是点安装时开着的资产库。在通知界面「装好了」之前调，
   * 界面来查时看到的就是启用后的样子。
   */
  onInstalled?: (vaultId: string) => void
  files?: readonly PackFile[]
  unpackedBytes?: number
  connectMs?: number
  stallMs?: number
  retryMs?: readonly number[]
}

const CONNECT_MS = 10_000
const STALL_MS = 30_000
const NOTIFY_MS = 1000
/** 已经下起来之后，所有线路都断了就按这个间隔重试；都试完才报网络错误 */
const RETRY_MS = [5_000, 15_000, 30_000, 60_000, 60_000]

interface Job {
  controller: AbortController
  attempt: AbortController
  phase: 'downloading' | 'installing'
  received: number
  speed: number
  /** 这一次真的下到过东西，说明网络是通的 */
  started: boolean
}

/** 刚解压出来的程序文件常被杀毒软件占着一会儿，改名、删除都要能重试 */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let left = 20; ; left--) {
    try {
      return await rename(from, to)
    } catch (error) {
      if (!left) throw error
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
}
const removeTree = (path: string): Promise<void> =>
  rm(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })

export class VisualPack {
  private readonly files: readonly PackFile[]
  private readonly total: number
  private job: Job | null = null
  private running: Promise<boolean> = Promise.resolve(false)
  private error: VisualPackError | undefined
  /** 出错后点「继续下载」、下次启动接着下时，还是给这个资产库启用 */
  private vaultId = ''
  /** 现在用第几条线路 */
  private source = 0

  constructor(private readonly options: VisualPackOptions) {
    this.files = options.files ?? PACK_FILES
    this.total = this.files.reduce((sum, file) => sum + file.size, 0)
    if (!this.installed() && existsSync(this.at('load-failed'))) this.error = 'load'
  }

  private at(path: string): string {
    return join(this.options.root, path)
  }

  get python(): string {
    return this.at('runtime/python.exe')
  }
  get model(): string {
    return this.at('model')
  }

  private has(file: PackFile): boolean {
    // 运行环境解压完才改成正式的名字，压缩包随后删掉
    if (file.path === RUNTIME_ZIP && existsSync(this.python)) return true
    return statSync(this.at(file.path), { throwIfNoEntry: false })?.size === file.size
  }

  installed(): boolean {
    return visualPackReady(this.options.root, this.files)
  }

  private async received(): Promise<Map<PackFile, number>> {
    const sizes = await Promise.all(
      this.files.map(async (file) =>
        this.has(file) ? file.size : Math.min(await sizeOf(this.at(`${file.path}.part`)), file.size)
      )
    )
    return new Map(this.files.map((file, i) => [file, sizes[i]]))
  }

  async status(): Promise<VisualPackStatus> {
    const base = { totalBytes: this.total, ...(this.error ? { error: this.error } : {}) }
    if (this.job) {
      const { phase, received, speed } = this.job
      return {
        ...base,
        state: phase,
        receivedBytes: received,
        speed,
        canSwitch: phase === 'downloading' && this.options.sources.length > 1
      }
    }
    if (this.installed()) return { ...base, state: 'ready', receivedBytes: this.total }
    if (!this.options.sources.length) return { ...base, state: 'unsupported', receivedBytes: 0 }
    const sizes = [...(await this.received()).values()]
    return { ...base, state: 'missing', receivedBytes: sizes.reduce((sum, size) => sum + size, 0) }
  }

  private async notify(): Promise<void> {
    this.options.onChange(await this.status())
  }

  private get pendingFile(): string {
    return this.at('pending.json')
  }

  /** 装好回 true。已经在装就等同一次；失败的原因进 `status().error` */
  install(vaultId = this.vaultId): Promise<boolean> {
    if (!this.job && this.options.sources.length) {
      this.vaultId = vaultId
      this.running = this.run()
    }
    return this.running
  }

  /** 上次没装完就退出了盒子，接着装。没有这回事就什么都不做，也不联网 */
  async resume(): Promise<boolean> {
    const vaultId = await readFile(this.pendingFile, 'utf8')
      .then((text) => (JSON.parse(text) as { vaultId?: unknown }).vaultId)
      .catch(() => null)
    return typeof vaultId === 'string' ? this.install(vaultId) : false
  }

  /** 停止下载，已经下好的部分留着下次接着下。没在下载时就是关掉上次的错误 */
  async cancel(): Promise<void> {
    this.job?.controller.abort()
    await this.running
    this.error = undefined
    await rm(this.pendingFile, { force: true })
    await rm(this.at('load-failed'), { force: true })
    await this.notify()
  }

  /** 换到下一条线路，从断点接着下 */
  switchSource(): void {
    this.job?.attempt.abort()
  }

  async remove(): Promise<void> {
    await this.cancel()
    this.error = undefined
    try {
      // 先删它：有它在就算运行环境装好了，删到一半停下的话，下次安装会漏掉其余文件
      await removeTree(this.python)
      await removeTree(this.options.root)
    } catch (error) {
      this.error = 'write'
      console.warn('[图像搜索] 移除失败:', error)
    }
    await this.notify()
  }

  private async run(): Promise<boolean> {
    const controller = new AbortController()
    const { signal } = controller
    const job: Job = {
      controller,
      attempt: new AbortController(),
      phase: 'downloading',
      received: 0,
      speed: 0,
      started: false
    }
    this.job = job
    this.error = undefined
    this.source = 0
    let ticker: NodeJS.Timeout | undefined
    try {
      const done = await this.received()
      const sum = (): number => [...done.values()].reduce((total, size) => total + size, 0)
      job.received = sum()
      await this.notify()

      await mkdir(this.options.root, { recursive: true })
      await rm(this.at(VERIFIED), { force: true })
      await rm(this.at('load-failed'), { force: true })
      await writeFile(this.pendingFile, JSON.stringify({ vaultId: this.vaultId }), 'utf8')
      const disk = await statfs(this.options.root)
      const unpack = existsSync(this.python) ? 0 : (this.options.unpackedBytes ?? UNPACKED_BYTES)
      if (disk.bavail * disk.bsize < this.total - job.received + unpack)
        throw new DownloadError('disk')

      let last = { bytes: job.received, time: Date.now() }
      ticker = setInterval(() => {
        const time = Date.now()
        // 换到不支持续传的线路会从头来，字节数变小，不能算成负的速度
        job.speed = Math.max(0, ((job.received - last.bytes) * 1000) / (time - last.time))
        last = { bytes: job.received, time }
        void this.notify()
      }, NOTIFY_MS)
      for (const file of this.files) {
        if (this.has(file)) continue
        await this.downloadFile(file, job, (size) => {
          done.set(file, size)
          job.received = sum()
        })
      }
      clearInterval(ticker)

      job.phase = 'installing'
      job.received = this.total
      await this.notify()
      await this.unpack()
      signal.throwIfAborted()
      await this.options.verify().catch(async (error: unknown) => {
        signal.throwIfAborted()
        this.error = 'load'
        await writeFile(this.at('load-failed'), '')
        throw error
      })
      signal.throwIfAborted()
      // 校验标记同时记录待启用的库。下载中途切库或重启也能在原库打开时完成一次启用。
      await writeFile(this.at(VERIFIED), this.vaultId, 'utf8')
      this.options.onInstalled?.(this.vaultId)
      await rm(this.pendingFile, { force: true })
      return true
    } catch (error) {
      if (!signal.aborted) {
        // 走到解压这一步，文件都已经核对过，剩下的只可能是写盘的问题
        const code = downloadErrorCode(error)
        this.error ??= job.phase === 'installing' && code === 'network' ? 'write' : code
        console.warn('[图像搜索] 安装失败:', error)
        // 断网的下次启动还能接着下；别的问题再来一次也一样，等用户自己点
        if (this.error !== 'network') {
          await rm(this.pendingFile, { force: true }).catch(() => undefined)
        }
      }
      return false
    } finally {
      clearInterval(ticker)
      this.job = null
      await this.notify()
    }
  }

  private async downloadFile(
    file: PackFile,
    job: Job,
    onSize: (size: number) => void
  ): Promise<void> {
    const {
      sources,
      fetch,
      connectMs = CONNECT_MS,
      stallMs = STALL_MS,
      retryMs = RETRY_MS
    } = this.options
    const { signal } = job.controller
    const target = this.at(file.path)
    const part = `${target}.part`
    await mkdir(dirname(target), { recursive: true })

    let failures = 0
    let rounds = 0
    let complete = (await sizeOf(part)) === file.size
    while (!complete) {
      job.attempt = new AbortController()
      const before = await sizeOf(part)
      try {
        await transfer(`${sources[this.source]}/${file.path}`, {
          fetch,
          part,
          size: file.size,
          signal: AbortSignal.any([signal, job.attempt.signal]),
          connectMs,
          stallMs,
          onSize
        })
        complete = true
      } catch (error) {
        signal.throwIfAborted()
        this.source = (this.source + 1) % sources.length
        if (job.attempt.signal.aborted) continue
        // 换条线路救不了磁盘的问题
        if (downloadErrorCode(error) !== 'network') throw error
        if ((await sizeOf(part)) > before) {
          job.started = true
          failures = 0
          rounds = 0
        }
        if (++failures < sources.length) continue
        // 一开始就连不上，直接告诉用户；下到一半断的，多半过会儿就好
        if (!job.started || rounds >= retryMs.length) throw error
        failures = 0
        // 等的时候点了「切换线路」就不等了
        await sleep(retryMs[rounds++], undefined, {
          signal: AbortSignal.any([signal, job.attempt.signal])
        }).catch(() => signal.throwIfAborted())
      }
    }
    // 核对最后那个大文件要好几秒，不能让界面停在 100%
    if (job.received >= this.total) {
      job.phase = 'installing'
      await this.notify()
    }
    await acceptDownload(part, target, file.sha256, signal)
    job.started = true
  }

  private async unpack(): Promise<void> {
    const zip = this.at(RUNTIME_ZIP)
    if (!existsSync(this.python)) {
      const temporary = this.at('runtime.tmp')
      await removeTree(temporary)
      await extractZip(zip, temporary)
      await removeTree(this.at('runtime'))
      await renameWithRetry(temporary, this.at('runtime'))
    }
    await rm(zip, { force: true })
  }
}
