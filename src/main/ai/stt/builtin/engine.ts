import type { SttEvent, SttSessionHandle } from '../types'
import type { ReadyModels } from './modelStore'
import type { EngineRequest, EngineResponse } from './protocol'

/**
 * 识别进程的主进程这一头：用到才启动，闲下来就关掉。
 *
 * 模型加载后占四百多兆内存，不能一直占着；但连着说几次话的时候又不该每次都等加载，
 * 所以最后一次用完过几分钟才关。
 */

/** `utilityProcess` 里用到的几样，测试里可以换成假的 */
export interface EngineChild {
  postMessage: (message: EngineRequest) => void
  on: ((event: 'message', listener: (message: EngineResponse) => void) => unknown) &
    ((event: 'exit', listener: (code: number) => void) => unknown)
  kill: () => boolean
}

export interface BuiltinSttEngineOptions {
  spawn: () => EngineChild
  models: () => Promise<ReadyModels | null>
  onLoadResult: (failed: boolean) => void
  idleMs?: number
}

const IDLE_MS = 5 * 60_000

const NOT_READY = '语音识别模型未下载。'
const LOAD_FAILED = '语音识别模型加载失败，请在「设置 → 模型 → 语音识别」中移除后重新下载。'
const CRASHED = '语音识别引擎意外退出，请重试。'

interface Running {
  child: EngineChild
  /** 加载的是哪一套模型。换了文件夹要重新起 */
  key: string
  loaded: Promise<void>
}

export class BuiltinSttEngine {
  private running: Running | null = null
  private nextId = 1
  private sessions = new Map<number, (message: EngineResponse | 'exit') => void>()
  private idleTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly options: BuiltinSttEngineOptions) {}

  /** 确保引擎已经加载好。加载不了就抛，话是能直接说给用户看的 */
  async load(): Promise<void> {
    const models = await this.options.models()
    if (!models) throw new Error(NOT_READY)
    const key = JSON.stringify(models)
    if (this.running?.key !== key) {
      this.shutdown()
      this.running = this.start(models, key)
    }
    this.touch()
    await this.running!.loaded
  }

  private start(models: ReadyModels, key: string): Running {
    const child = this.options.spawn()
    const loaded = new Promise<void>((resolve, reject) => {
      const forget = (): void => {
        if (this.running?.child === child) this.running = null
      }
      child.on('message', (message) => {
        if (message.type === 'loaded') {
          this.options.onLoadResult(false)
          resolve()
        } else if (message.type === 'load-failed') {
          console.error('[内置语音识别] 模型加载失败:', message.message)
          forget()
          child.kill()
          this.options.onLoadResult(true)
          reject(new Error(LOAD_FAILED))
        } else {
          this.sessions.get(message.id)?.(message)
        }
      })
      child.on('exit', (code) => {
        // 自己关掉的那一个早就不在 running 上了，它的退出不关别人的事
        const crashed = this.running?.child === child
        forget()
        reject(new Error(CRASHED))
        if (!crashed) return
        console.error('[内置语音识别] 识别进程退出，代码', code)
        for (const notify of [...this.sessions.values()]) notify('exit')
      })
    })
    loaded.catch(() => undefined)
    child.postMessage({ type: 'load', models })
    return { child, key, loaded }
  }

  /** 重新开始数闲置时间。还有会话开着就先不数 */
  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    if (!this.running || this.sessions.size) return
    this.idleTimer = setTimeout(() => this.shutdown(), this.options.idleMs ?? IDLE_MS)
    this.idleTimer.unref?.()
  }

  shutdown(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    const child = this.running?.child
    this.running = null
    child?.kill()
    for (const notify of [...this.sessions.values()]) notify('exit')
  }

  /**
   * 开一路识别。引擎加载好才发 `ready` —— 界面在那之前会攒着录音，就绪后一起补发，
   * 所以第一次用要等的那一两秒里说的话不会丢。
   */
  open(onEvent: (event: SttEvent) => void): SttSessionHandle {
    const id = this.nextId++
    let child: EngineChild | null = null
    let closed = false
    let flushed = false

    const close = (error?: string): void => {
      if (closed) return
      closed = true
      this.sessions.delete(id)
      child?.postMessage({ type: 'drop', id })
      this.touch()
      if (error) onEvent({ type: 'error', message: error })
      onEvent({ type: 'closed' })
    }

    const receive = (message: EngineResponse | 'exit'): void => {
      if (message === 'exit') {
        child = null
        close(CRASHED)
      } else if (message.type === 'finished') close()
      else if (message.type === 'failed') {
        console.error('[内置语音识别] 识别失败:', message.message)
        close(CRASHED)
      } else if (message.type === 'event') {
        const { event } = message
        if (event.type === 'unclear') onEvent({ type: 'asr-failed', reason: 'unclear' })
        else {
          onEvent({
            type: 'user-text',
            text: event.text,
            final: event.type === 'final',
            ...(event.type === 'final' && event.tags.length ? { asrTags: event.tags } : {})
          })
        }
      }
    }

    this.load().then(
      () => {
        if (closed) return
        child = this.running?.child ?? null
        if (!child) return close(CRASHED)
        // 加载好才登记：换模型时会先把老的识别进程连同它的会话一起收掉，不能误伤自己
        this.sessions.set(id, receive)
        this.touch()
        child.postMessage({ type: 'start', id })
        onEvent({ type: 'ready' })
      },
      (error: Error) => close(error.message)
    )

    return {
      appendAudio: (base64) => {
        if (closed || flushed || !child) return
        child.postMessage({ type: 'audio', id, pcm: new Uint8Array(Buffer.from(base64, 'base64')) })
      },
      flush: () => {
        if (closed || flushed) return
        flushed = true
        if (child) child.postMessage({ type: 'finish', id })
        else close()
      },
      close: () => close()
    }
  }
}
