<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FrameCommand, FrameState, ReferencePlayer } from '@core/shared/referencePlayback'
import { agentV3API } from '@renderer/api/agentV3'

const props = defineProps<{ url: string; title: string; muted?: boolean; autoplay?: boolean }>()
const emit = defineEmits<{
  ready: [player: ReferencePlayer]
  tick: [player: ReferencePlayer]
  play: [player: ReferencePlayer]
  ended: []
  failed: []
  /** 用户在播放器里开关了声音 */
  'update:muted': [muted: boolean]
}>()
const { t } = useI18n()
const name = 'gdbox-reference-' + crypto.randomUUID()
const loaded = ref(false)
let state: FrameState = {
  currentTime: 0,
  duration: 0,
  paused: true,
  ended: false,
  seeking: false,
  readyState: 0,
  muted: false
}
let updated = 0
let closed = false
let attempts = 0
let revision = 0
/** 播放器现在该是什么样。和它对不上，就是用户自己动过 */
let applied: boolean | undefined
let polling: ReturnType<typeof setTimeout> | undefined
let deadline: ReturnType<typeof setTimeout> | undefined
let seekTimer: ReturnType<typeof setTimeout> | undefined
let pendingTime: number | undefined
// 轮询也会推进 revision，只有新的跳转或播放才应作废旧的重试。
let seekRevision = 0
/** 要暂停，还没办成 */
let halting = false
/** 用户又点了播放，之前没办成的暂停就作废 */
let plays = 0

function stop(): void {
  closed = true
  clearTimeout(polling)
  clearTimeout(deadline)
  clearTimeout(seekTimer)
}
function fail(): void {
  if (closed) return
  stop()
  emit('failed')
}
function sample(next: FrameState): void {
  const started = state.paused && !next.paused
  state = next
  updated = performance.now()
  if (!loaded.value) {
    loaded.value = true
    clearTimeout(deadline)
    emit('ready', player)
    if (props.autoplay)
      void player.play().catch(() => {
        /* Native controls stay available. */
      })
    return
  }
  if (started) emit('play', player)
  if (next.ended) emit('ended')
  emit('tick', player)
}
async function command(action: FrameCommand['action'], time?: number): Promise<void> {
  if (closed) return
  const seq = ++revision
  const muted = applied === props.muted ? undefined : props.muted
  const next = await agentV3API.referencePlayer({ name, action, time, muted })
  if (closed) return
  if (!next) throw new Error('Waiting for player')
  if (seq !== revision) return
  attempts = 0
  const touched = muted === undefined && applied !== next.muted
  applied = next.muted
  if (touched) emit('update:muted', next.muted)
  sample(next)
  if (action === 'play' && next.paused) throw new Error('Playback unavailable')
}
async function poll(): Promise<void> {
  try {
    await command('read')
  } catch {
    if (loaded.value && ++attempts > 12) fail()
  }
  if (!closed) polling = setTimeout(poll, state.paused ? 240 : 85)
}
function takeTime(): number | undefined {
  clearTimeout(seekTimer)
  const time = pendingTime
  pendingTime = undefined
  return time
}
/** 跳转和暂停。播放器正在换片源时会没有回应，等一会儿再来；真的坏了由 poll 判断 */
function send(): void {
  const pause = halting
  const order = plays
  const at = seekRevision
  const time = takeTime()
  halting = false
  command(pause ? 'pause' : 'seek', time).catch(() => {
    if (closed) return
    if (at === seekRevision) pendingTime ??= time
    halting ||= pause && order === plays
    if (halting || pendingTime !== undefined) later(240)
  })
}
function later(delay: number): void {
  clearTimeout(seekTimer)
  seekTimer = setTimeout(send, delay)
}
const player: ReferencePlayer = {
  get duration() {
    return state.duration
  },
  get readyState() {
    return state.readyState
  },
  get paused() {
    return state.paused
  },
  get seeking() {
    return state.seeking || pendingTime !== undefined
  },
  get currentTime() {
    const ahead =
      state.paused || state.seeking || state.readyState < 3
        ? 0
        : Math.min(0.15, (performance.now() - updated) / 1000)
    return pendingTime ?? Math.min(state.duration, state.currentTime + ahead)
  },
  set currentTime(value: number) {
    if (closed || !Number.isFinite(value)) return
    seekRevision++
    pendingTime = Math.max(0, Math.min(value, state.duration))
    later(25)
  },
  async snapshot() {
    if (pendingTime !== undefined) return pendingTime
    await command('read')
    return state.currentTime
  },
  play() {
    plays++
    seekRevision++
    halting = false
    return command('play', takeTime())
  },
  pause() {
    if (closed) return
    halting = true
    send()
  }
}
onMounted(() => {
  deadline = setTimeout(fail, 18000)
  polling = setTimeout(poll, 150)
})
onBeforeUnmount(stop)
</script>

<template>
  <div class="frame">
    <iframe
      :name="name"
      :src="url"
      :title="title"
      sandbox="allow-scripts allow-same-origin"
      allow="autoplay; fullscreen"
      referrerpolicy="strict-origin-when-cross-origin"
    />
    <small v-if="!loaded" role="status">{{ t('assistant.referenceBoard.loadingVideo') }}</small>
  </div>
</template>
<style scoped>
.frame {
  width: 100%;
  aspect-ratio: 16/9;
  position: relative;
  max-height: 65vh;
  background: var(--color-bg-sunken);
}
iframe {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
}
small {
  position: absolute;
  inset: auto var(--space-2) var(--space-2) auto;
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-sm);
  background: var(--color-bg-overlay);
  color: var(--color-text-on-solid);
  pointer-events: none;
}
</style>
