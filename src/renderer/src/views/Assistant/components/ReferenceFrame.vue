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
  readyState: 0
}
let updated = 0
let closed = false
let attempts = 0
let revision = 0
let polling: ReturnType<typeof setTimeout> | undefined
let deadline: ReturnType<typeof setTimeout> | undefined
let seekTimer: ReturnType<typeof setTimeout> | undefined
let pendingTime: number | undefined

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
  const next = await agentV3API.referencePlayer({ name, action, time, muted: !!props.muted })
  if (closed || seq !== revision) return
  if (!next) throw new Error('Waiting for player')
  attempts = 0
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
    pendingTime = Math.max(0, Math.min(value, state.duration))
    if (seekTimer) clearTimeout(seekTimer)
    seekTimer = setTimeout(() => {
      void command('seek', takeTime()).catch(fail)
    }, 25)
  },
  async snapshot() {
    if (pendingTime !== undefined) return pendingTime
    await command('read')
    return state.currentTime
  },
  play() {
    return command('play', takeTime())
  },
  pause() {
    if (closed) return
    void command('pause', takeTime()).catch(fail)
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
