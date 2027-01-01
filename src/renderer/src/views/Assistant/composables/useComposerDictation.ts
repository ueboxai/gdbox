import { computed, onActivated, onDeactivated, onMounted, onUnmounted, type ComputedRef } from 'vue'
import { composerDictationAPI } from '@renderer/api/composerDictation'
import { HOLD_TAP_THRESHOLD_MS, useHoldWatch } from '@renderer/composables/useHoldWatch'
import {
  useVoiceDictation,
  type DictationFailure,
  type VoiceDictation
} from '@renderer/composables/useVoiceDictation'
import { stopReadAloud } from './useReadAloud'
import { createDictationDraft } from './dictationDraft'

/**
 * 对话输入框的听写：说的话实时写进草稿，**不自动发送**。
 *
 * 两个入口：输入框的麦克风按钮，和语音热键（盒子在前台时主进程转过来）。
 * 热键点一下开始、再点一下结束；按住说话则松开就结束。
 */

/** 能接热键的输入框，后来的在后面。页面是 keep-alive 的，只有正显示着的才在里面 */
const claimants: Array<{ toggle: () => void; hold: () => void; hidden: () => void }> = []
let unsubscribe: (() => void) | null = null

function claim(handlers: (typeof claimants)[number]): void {
  if (claimants.includes(handlers)) return
  claimants.push(handlers)
  if (claimants.length > 1) return
  const offToggle = composerDictationAPI.onToggle(() => claimants.at(-1)?.toggle())
  const offHold = composerDictationAPI.onHold(() => claimants.at(-1)?.hold())
  const offHidden = composerDictationAPI.onHidden(() => claimants.at(-1)?.hidden())
  unsubscribe = () => {
    offToggle()
    offHold()
    offHidden()
  }
  composerDictationAPI.setReady(true)
}

function disclaim(handlers: (typeof claimants)[number]): void {
  const index = claimants.indexOf(handlers)
  if (index < 0) return
  claimants.splice(index, 1)
  if (claimants.length > 0) return
  unsubscribe?.()
  unsubscribe = null
  composerDictationAPI.setReady(false)
}

/** 没有能用的识别模型。都交给同一处去问要不要下载内置的 */
const NO_MODEL: ReadonlySet<DictationFailure> = new Set<DictationFailure>([
  'unconfigured',
  'vendor-unsupported',
  'model-missing',
  'model-downloading'
])

export interface ComposerDictationOptions {
  read: () => string
  save: (value: string) => void
  caret: () => number | null
  /** 写完把光标放到这里 */
  moveCaret: (position: number) => void
  microphoneDeviceId: () => string
  onUnheard: () => void
  onError: (message: string) => void
  onBusy: () => void
  /** 没有能用来听写的模型。回 true 表示现在有了，接着听写 */
  onUnconfigured: () => Promise<boolean>
}

export interface ComposerDictation {
  state: VoiceDictation['state']
  level: VoiceDictation['level']
  active: ComputedRef<boolean>
  toggle: () => void
  /** 收掉麦克风，等最后一句写进草稿。最后一句没识别出来、或者等的时候被别的操作打断了，回 false */
  finish: () => Promise<boolean>
  /** 立刻停，不等最后一句 */
  stop: () => void
}

export function useComposerDictation(options: ComposerDictationOptions): ComposerDictation {
  const draft = createDictationDraft(options)
  /** 每次开始、停止都加一：等着最后一句的那次醒来对不上号，就知道自己被打断了 */
  let round = 0

  const write = (text: string, final: boolean): void => {
    options.moveCaret(draft.write(text, final))
  }

  const dictation = useVoiceDictation({
    microphoneDeviceId: options.microphoneDeviceId,
    onText: (text) => write(text, true),
    onInterim: (text) => write(text, false),
    onUnheard: options.onUnheard,
    onError: options.onError
  })
  const active = computed(() => dictation.state.value !== 'idle')

  async function begin(): Promise<void> {
    round += 1
    draft.reset()
    stopReadAloud()
    const failure = await dictation.start()
    if (failure === 'busy') options.onBusy()
    if (failure && NO_MODEL.has(failure)) {
      const mine = round
      if ((await options.onUnconfigured()) && mine === round) await dictation.start()
    }
    // 其余几类 `start` 已经通过 onError 说清楚了
  }

  /** 点了结束又按回车：两下等的是同一次收尾 */
  let finishing: Promise<boolean> | null = null

  function finish(): Promise<boolean> {
    if (finishing) return finishing
    const mine = round
    const run = dictation.finish().then((complete) => complete && mine === round)
    finishing = run
    void run.finally(() => {
      if (finishing === run) finishing = null
    })
    return run
  }

  function stop(): void {
    round += 1
    hold.cancel()
    if (active.value) void dictation.stop()
  }

  function toggle(): void {
    if (active.value) void finish()
    else void begin()
  }

  const hold = useHoldWatch({
    onKeyUp: () => composerDictationAPI.released(),
    onRelease: (heldMs) => {
      if (heldMs >= HOLD_TAP_THRESHOLD_MS && active.value) void finish()
    }
  })

  const handlers = {
    toggle: () => {
      // 先盯松手再开麦，否则一按就松的那下 keyup 会落在空档里
      hold.start()
      toggle()
    },
    hold: hold.signal,
    // 窗口藏起来了：麦克风立刻关，已经说的那句照样写进草稿
    hidden: () => {
      hold.cancel()
      if (active.value) void finish()
    }
  }

  const leave = (): void => {
    disclaim(handlers)
    // 页面没了麦克风不能还开着
    stop()
  }
  onMounted(() => claim(handlers))
  onActivated(() => claim(handlers))
  onDeactivated(leave)
  onUnmounted(leave)

  return { state: dictation.state, level: dictation.level, active, toggle, finish, stop }
}
