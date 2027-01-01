import { ref, type Ref } from 'vue'

/**
 * 盯着「热键还按着没有」，松手时报按了多久。Spotlight 和对话输入框的按住说话共用。
 *
 * 两个信号（2026-09-22 实测都拿得到）：物理松手的 `keyup` 当主，准、即时；
 * 键盘自动重复（主进程约 31ms 推一次）当兜底 —— 窗口没抢到焦点时 `keyup` 不会来。
 */

/**
 * 按下到松开短于这么久，当成「点一下」而不是「按住说话」。
 *
 * 350ms 是「手指没停就弹起来」和「有意按住」之间比较稳的一条线：人有意按住
 * 最短也有半秒，而无意识的一按通常一百多毫秒。
 *
 * 给小了的代价是点一下被当成按住 —— 那会当场收尾，一句话没说完就断了；
 * 给大了的代价只是按住说话的人头 350 毫秒说的话走的是 VAD 那条路，照样收得到。
 * 两边不对称，所以宁可给大。
 */
export const HOLD_TAP_THRESHOLD_MS = 350

/**
 * 超过这么久没收到「还按着」的信号，就当松手了。
 *
 * 只在 keyup 收不到时才走到（窗口没抢到焦点）。比主进程那边的重复窗口
 * （1100ms，盖住系统里最慢那档首次重复延迟）再宽一点：主进程判「还是同一次按住」
 * 用的是它，这边判「松手了」要晚于它，否则会出现「主进程还认为按着、界面已经收尾了」。
 */
const HOLD_RELEASE_GRACE_MS = 1_300

export interface HoldWatchOptions {
  /** 松手了。`heldMs` 是按了多久 */
  onRelease: (heldMs: number) => void
  /** 真收到了 keyup。告诉主进程，下一次按下立刻算新的一轮，不用等它的重复窗口过去 */
  onKeyUp: () => void
}

export interface HoldWatch {
  holding: Ref<boolean>
  start: () => void
  /** 主进程说还按着，把兜底闹钟往后推 */
  signal: () => void
  /** 不盯了，也不报松手 */
  cancel: () => void
}

export function useHoldWatch(options: HoldWatchOptions): HoldWatch {
  const holding = ref(false)
  let startedAt = 0
  /** 最后一次收到「还按着」的时刻。收不到 keyup 时靠它判按了多久 */
  let lastSignalAt = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  function armTimeout(): void {
    if (timer) clearTimeout(timer)
    // 兜底闹钟响 = 收不到 keyup、重复也不来了。按了多久只能按最后一次「还按着」算 ——
    // 拿「现在」算的话，一次轻点也会被算成按了 1.3 秒，当成按住说话在半句处收麦
    timer = setTimeout(() => release(lastSignalAt), HOLD_RELEASE_GRACE_MS)
  }

  /**
   * 任意一个键弹起来就算松手。
   *
   * **不去认「是不是 Q」**：热键是用户自己配的，渲染层不知道它是哪个组合。
   * 而按住说话期间用户不会在键盘上干别的，所以「第一个弹起来的键」就是
   * 这个和弦里的某一个 —— 实测先到的是 `up q`，然后才是 `up Alt`。
   */
  function onKeyUp(): void {
    if (holding.value) options.onKeyUp()
    release(Date.now())
  }

  function release(releasedAt: number): void {
    if (!holding.value) return
    const heldMs = releasedAt - startedAt
    cancel()
    options.onRelease(heldMs)
  }

  function start(): void {
    cancel()
    holding.value = true
    startedAt = Date.now()
    lastSignalAt = startedAt
    armTimeout()
    // 捕获阶段：别让输入框自己的处理把这一下吃掉
    window.addEventListener('keyup', onKeyUp, true)
  }

  function signal(): void {
    if (!holding.value) return
    lastSignalAt = Date.now()
    armTimeout()
  }

  function cancel(): void {
    holding.value = false
    if (timer) clearTimeout(timer)
    timer = null
    window.removeEventListener('keyup', onKeyUp, true)
  }

  return { holding, start, signal, cancel }
}
