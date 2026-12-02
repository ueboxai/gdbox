/**
 * 「正在操作电脑」的状态：屏幕提示什么时候出现、什么时候撤，Esc 停谁。
 * 设计见 docs/操作电脑设计-2026-12-02.md §5、§7.3。
 *
 * - 一条对话第一次真的动手（不是只看）时出现，这一轮跑完时撤掉。
 * - 出现期间 Esc 是全局急停：停掉所有正在操作电脑的对话。
 * - 模型自己要按 Esc 的那次调用期间先放开这个快捷键：全局快捷键会把按键吞掉，
 *   目标程序收不到，而且前台模式下这一下会把模型自己停掉。
 *
 * 纯逻辑，Electron 那一侧（窗口、全局快捷键、停止一轮）由调用方注入，见 `overlay.ts`。
 */

export interface ActivityDeps {
  showOverlay: () => void
  hideOverlay: () => void
  /** 注册全局 Esc。注册不上（别的程序占着）返回 false，提示照常显示 */
  registerEscape: (onPress: () => void) => boolean
  unregisterEscape: () => void
  /** 这条对话这一轮还在跑吗 */
  isRunning: (sessionId: string) => boolean
  /** 跑着的对话有增减时叫一声 */
  onRunsChanged: (listener: () => void) => () => void
  /** 停掉这条对话这一轮（和界面上的停止按钮同一个动作） */
  stop: (sessionId: string) => void
}

export class ComputerActivity {
  private readonly sessions = new Set<string>()
  /** 正在发 Esc 的调用数。大于 0 时不占着全局 Esc */
  private escapesInFlight = 0
  private escapeRegistered = false
  private unsubscribe: (() => void) | undefined

  constructor(private readonly deps: ActivityDeps) {}

  /**
   * 一次会动手的调用开始。返回调用结束时要调的函数。
   *
   * `sendsEscape`：这次调用要往目标程序发 Esc。
   */
  begin(sessionId: string, options: { sendsEscape?: boolean } = {}): () => void {
    if (!this.sessions.has(sessionId)) {
      this.sessions.add(sessionId)
      if (this.sessions.size === 1) {
        this.deps.showOverlay()
        this.unsubscribe = this.deps.onRunsChanged(() => this.prune())
      }
    }
    if (options.sendsEscape) this.escapesInFlight += 1
    this.syncEscape()

    let finished = false
    return () => {
      if (finished) return
      finished = true
      if (options.sendsEscape) this.escapesInFlight -= 1
      this.syncEscape()
    }
  }

  /** 有对话在操作电脑吗。测试和调试用 */
  get active(): boolean {
    return this.sessions.size > 0
  }

  private prune(): void {
    for (const sessionId of [...this.sessions]) {
      if (!this.deps.isRunning(sessionId)) this.sessions.delete(sessionId)
    }
    if (this.sessions.size === 0) this.clear()
  }

  private clear(): void {
    this.sessions.clear()
    this.escapesInFlight = 0
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.syncEscape()
    this.deps.hideOverlay()
  }

  private onEscape = (): void => {
    const stopping = [...this.sessions]
    this.clear()
    for (const sessionId of stopping) this.deps.stop(sessionId)
  }

  private syncEscape(): void {
    const want = this.sessions.size > 0 && this.escapesInFlight === 0
    if (want && !this.escapeRegistered) {
      this.escapeRegistered = this.deps.registerEscape(this.onEscape)
    } else if (!want && this.escapeRegistered) {
      this.deps.unregisterEscape()
      this.escapeRegistered = false
    }
  }
}

/**
 * 急停要认的按法。全局快捷键按修饰键精确匹配：`hold_inputs` 按住 Shift 跑步时，
 * 用户按下的 Esc 在系统看来是 Shift+Esc，只注册 `Escape` 就漏过去、落进目标程序。
 * 不注册 Ctrl+Shift+Esc，那是任务管理器。
 */
export const ESCAPE_ACCELERATORS = ['Escape', 'Shift+Escape', 'Control+Escape', 'Alt+Escape']

/** 这次调用的参数里有没有要按 Esc（单键、组合键、批量里的某一步） */
export function sendsEscape(args: unknown): boolean {
  return /"(escape|esc)"/i.test(JSON.stringify(args ?? null))
}
