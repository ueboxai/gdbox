import { mt } from '../i18n'
import type { SkyFrame, SkyTarget } from '../../shared/sky'
import type { SkyActResult, SkyPen } from './contracts'

/**
 * 等一件事发生：教学里「用户做到这一步了没有」，和「编译完叫我」。
 *
 * 两样是同一个动作 —— 有动静才看一眼，问一句「到了没有」。不同的只是到了之后说什么，
 * 所以放在一起。判断交给注入的 `check`；这里只管什么时候问，别每一帧都花钱问模型。
 */

export type Verdict = 'yes' | 'no' | 'unsure'

export interface WatcherDeps {
  pen: Pick<SkyPen, 'draw' | 'erase'>
  latest: () => SkyFrame | undefined
  /** 条件成立没有。能直接读 Godot 数据的由实现那边优先读 */
  check: (condition: string, signal: AbortSignal) => Promise<Verdict>
  /** 接着往下做。回 false 表示没轮到 */
  notice: (text: string, stillWanted: () => boolean) => Promise<boolean>
  say: (text: string) => void
  now?: () => number
}

const POLL_MS = 400
/** 画面有变化时，两次判断至少隔这么久 */
const CHECK_GAP_MS = { lesson: 1_200, watch: 3_000 }
/** 画面没变也隔一阵问一次：帧率、日志这类条件不一定画在屏幕上 */
const IDLE_CHECK_MS = { lesson: 6_000, watch: 10_000 }
/** 问了还没到，下次就隔久一点，最多隔这么久。人走开了不能一直按最快的问 */
const SLOWER = 1.25
const MAX_GAP_MS = 20_000
const MAX_IDLE_MS = 60_000
/** 画面停下来之后再判断，别拿菜单弹到一半的样子问 */
const QUIET_MS = 500
/** 用户动过、停了这么久还没做到，才提醒一次 */
const HINT_AFTER_MS = 6_000
const MAX_WATCHES = 8
const MAX_FAILURES = 5
/** 画面上一直看不出来，连着问了这么多次（至少几分钟）就不再问 */
const MAX_UNSURE = 12
const LESSON_INK = 'lesson'

interface Wait {
  id: number
  kind: 'lesson' | 'watch'
  condition: string
  next: string
  controller: AbortController
  frameId: number | undefined
  changedAt: number
  checkedAt: number
  /** 上次判断之后画面动过没有 */
  dirty: boolean
  sawChange: boolean
  hinted: boolean
  /** 问过几次、都还没到 */
  misses: number
  failures: number
  unsure: number
}

export class SkyWatcher {
  private waits: Wait[] = []
  private timer: ReturnType<typeof setInterval> | undefined
  private count = 0

  constructor(private readonly deps: WatcherDeps) {}

  get lesson(): string | undefined {
    return this.waits.find((wait) => wait.kind === 'lesson')?.condition
  }

  list(): { id: number; condition: string }[] {
    return this.waits
      .filter((wait) => wait.kind === 'watch')
      .map(({ id, condition }) => ({ id, condition }))
  }

  /** 教一步。标记一直留着，直到做到了或者换了下一步 */
  async teach(text: string, until: string, target: SkyTarget | undefined): Promise<SkyActResult> {
    this.endLesson()
    this.deps.say(text)
    if (target) {
      await this.deps.pen.draw(
        { id: LESSON_INK, kind: 'circle', rect: target.rect, keep: true },
        target
      )
    }
    this.add('lesson', until, text)
    return { ok: true, detail: '已经告诉用户了，等他做。做到了会通知你，现在写 done' }
  }

  watch(condition: string, then: string): SkyActResult {
    if (this.list().length >= MAX_WATCHES) {
      return { ok: false, detail: `已经盯着 ${MAX_WATCHES} 件事了，先问用户放掉哪件` }
    }
    this.add('watch', condition, then)
    return { ok: true, detail: '盯上了，到了会通知你' }
  }

  unwatch(condition?: string): SkyActResult {
    const all = this.waits.filter((wait) => wait.kind === 'watch')
    const chosen = condition ? all.filter((wait) => wait.condition === condition) : all
    if (!chosen.length) {
      const names = all.map((wait) => JSON.stringify(wait.condition)).join('、')
      return { ok: false, detail: names ? `没有盯着这件，现在盯着：${names}` : '现在没有盯着什么' }
    }
    for (const wait of chosen) this.drop(wait)
    return { ok: true, detail: '不盯了' }
  }

  /** 用户说停、或者有了新要求。盯着的不受影响 */
  endLesson(): void {
    const lesson = this.waits.find((wait) => wait.kind === 'lesson')
    if (!lesson) return
    this.drop(lesson)
    this.deps.pen.erase(LESSON_INK)
  }

  clear(): void {
    this.endLesson()
    for (const wait of [...this.waits]) this.drop(wait)
  }

  private add(kind: Wait['kind'], condition: string, next: string): void {
    const now = this.now()
    this.waits.push({
      id: ++this.count,
      kind,
      condition,
      next,
      controller: new AbortController(),
      frameId: this.deps.latest()?.id,
      changedAt: now,
      checkedAt: now,
      dirty: false,
      sawChange: false,
      hinted: false,
      misses: 0,
      failures: 0,
      unsure: 0
    })
    this.timer ??= setInterval(() => this.poll(), POLL_MS)
  }

  private drop(wait: Wait): void {
    wait.controller.abort()
    this.waits = this.waits.filter((item) => item !== wait)
    if (!this.waits.length) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  private checking = new Set<Wait>()

  private poll(): void {
    const now = this.now()
    const frameId = this.deps.latest()?.id
    for (const wait of this.waits) {
      if (frameId !== wait.frameId) {
        wait.frameId = frameId
        wait.changedAt = now
        wait.dirty = true
        wait.sawChange = true
      }
      if (this.checking.has(wait)) continue
      const since = now - wait.checkedAt
      const settled = now - wait.changedAt >= QUIET_MS
      // 渲染进度条会一直在动，等不到安静，隔够了照样问
      const slower = SLOWER ** wait.misses
      const gap = Math.min(MAX_GAP_MS, CHECK_GAP_MS[wait.kind] * slower)
      const idle = Math.min(MAX_IDLE_MS, IDLE_CHECK_MS[wait.kind] * slower)
      const due = (wait.dirty && settled && since >= gap) || since >= idle
      if (due) void this.ask(wait)
      else if (wait.kind === 'lesson') this.maybeHint(wait, now)
    }
  }

  private async ask(wait: Wait): Promise<void> {
    this.checking.add(wait)
    wait.checkedAt = this.now()
    wait.dirty = false
    try {
      const verdict = await this.deps.check(wait.condition, wait.controller.signal)
      wait.failures = 0
      wait.misses++
      wait.unsure = verdict === 'unsure' ? wait.unsure + 1 : 0
      if (wait.unsure >= MAX_UNSURE) this.lose(wait)
      if (verdict === 'yes' && this.waits.includes(wait)) await this.reached(wait)
    } catch {
      if (wait.controller.signal.aborted) return
      // 偶尔断一次不管；一直问不出来就老实说，不能让用户以为还在盯
      if (++wait.failures < MAX_FAILURES) return
      this.lose(wait)
    } finally {
      this.checking.delete(wait)
    }
  }

  private lose(wait: Wait): void {
    this.drop(wait)
    if (wait.kind === 'lesson') this.deps.pen.erase(LESSON_INK)
    this.deps.say(mt('sky.watchLost', { condition: wait.condition }))
  }

  private async reached(wait: Wait): Promise<void> {
    if (wait.kind === 'lesson') this.endLesson()
    else this.drop(wait)
    const text =
      wait.kind === 'lesson'
        ? `教学：用户做到了这一步（${wait.next}）。教下一步；全部教完就说一声然后 done。`
        : `你盯着的事到了：${wait.condition}。到时要做：${wait.next}`
    // 教学途中用户又开了新的一步，这条就不用说了
    await this.deps.notice(text, () => wait.kind === 'watch' || !this.lesson)
  }

  private maybeHint(wait: Wait, now: number): void {
    // 最新的画面还没判断过，可能已经做到了，不急着催
    if (wait.dirty) return
    if (wait.hinted || !wait.sawChange || now - wait.changedAt < HINT_AFTER_MS) return
    // 刚问过还没到，用户又停下来了：多半卡住了。一步只提醒一次，不催
    wait.hinted = true
    void this.deps.notice(
      `教学：用户动过了，但还没做到（${wait.next}；要做到：${wait.condition}）。看画面说清楚差在哪，仍用 teach 教这一步。`,
      () => this.waits.includes(wait)
    )
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}
