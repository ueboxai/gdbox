<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowSquareOut,
  PhArrowsHorizontal,
  PhCaretLeft,
  PhCaretRight,
  PhCheck,
  PhPause,
  PhPlay
} from '@phosphor-icons/vue'
import type { ReferenceCandidate, ReferencePick } from '@core/shared/referenceBoard'
import AppButton from '@renderer/components/AppButton.vue'
import AppSegmented from '@renderer/components/AppSegmented.vue'
import { agentV3API } from '@renderer/api/agentV3'
import { referenceLink } from '@core/shared/referenceBoard'
import { referenceMedia, type ReferencePlayer } from '@core/shared/referencePlayback'
import ReferenceFrame from './ReferenceFrame.vue'

const props = defineProps<{
  items: ReferenceCandidate[]
  asset: (item: ReferenceCandidate) => string | undefined
  pickFor: (item: ReferenceCandidate) => ReferencePick | undefined
  retained: string[]
  locked: boolean
}>()
const emit = defineEmits<{ close: []; toggle: [item: ReferenceCandidate] }>()
const { t } = useI18n()
const key = 'assistant.referenceBoard.'
const positions = ref([0, 1])
const pair = computed(() => positions.value.map((i) => props.items[i]))
const modes = ['side', 'wipe'] as const
const mode = ref<(typeof modes)[number]>('side')
const divider = ref(50)
const failed = reactive(new Set<string>())
function target(item: ReferenceCandidate): { kind: 'direct' | 'frame'; url: string } | undefined {
  if (item.kind !== 'video' || failed.has(item.id)) return
  if (item.origin === 'web') return referenceMedia(item)
  const url = props.asset(item)
  return url ? { kind: 'direct', url } : undefined
}
const playable = (item: ReferenceCandidate): boolean => !!target(item)
const players = new Map<string, ReferencePlayer>()
const videos = computed(() => pair.value.filter(playable))
const canWipe = computed(() =>
  pair.value.every((i) => i.kind === 'image' && !!props.asset(i) && !failed.has(i.id))
)
const wipe = computed(() => canWipe.value && mode.value === 'wipe')
const error = ref('')
const elapsed = ref(0)
const running = ref(false)
const durations = reactive<Record<string, number>>({})
const start = (item: ReferenceCandidate): number => {
  const pick = props.pickFor(item)
  return (pick ? pick.start : item.start) ?? 0
}
function end(item: ReferenceCandidate): number {
  const pick = props.pickFor(item)
  const duration = durations[item.id] ?? 0
  return Math.min((pick ? pick.end : item.end) ?? duration, duration)
}
// Use real seconds relative to each in point, ending when the shorter clip runs out.
const span = computed(() =>
  videos.value.length ? Math.max(0, Math.min(...videos.value.map((i) => end(i) - start(i)))) : 0
)
let frame: number | undefined
function pause(): void {
  running.value = false
  if (frame !== undefined) cancelAnimationFrame(frame)
  frame = undefined
  for (const video of players.values()) video.pause()
}
function finish(): void {
  if (!running.value) return
  pause()
  seek(span.value)
}
function follow(): void {
  if (!running.value || !videos.value.length) return
  progress(videos.value[0])
  if (running.value) frame = requestAnimationFrame(follow)
}
function seek(seconds: number): void {
  elapsed.value = Math.min(span.value, Math.max(0, seconds))
  for (const item of videos.value) {
    const video = players.get(item.id)
    if (video?.readyState) video.currentTime = start(item) + elapsed.value
  }
}
function ready(item: ReferenceCandidate, player: ReferencePlayer): void {
  if (!pair.value.includes(item)) return
  players.set(item.id, player)
  durations[item.id] = Number.isFinite(player.duration) ? player.duration : 0
  player.currentTime = start(item)
}
function nativeReady(item: ReferenceCandidate, event: Event): void {
  ready(item, event.target as HTMLVideoElement)
}
function frameTick(item: ReferenceCandidate, player: ReferencePlayer): void {
  if (players.get(item.id) !== player) return
  if (!running.value) {
    if (player.seeking || !span.value) return
    const offset = player.currentTime - start(item)
    if (!player.paused) {
      elapsed.value = Math.max(0, offset)
      void play()
    } else if (Math.abs(offset - elapsed.value) > 0.15) {
      seek(offset)
    }
    return
  }
  if (player.paused && !player.seeking) {
    pause()
    seek(player.currentTime - start(item))
    return
  }
  progress(item)
}
function progress(item: ReferenceCandidate): void {
  if (!running.value || !videos.value.length || videos.value[0].id !== item.id) return
  const lead = players.get(item.id)
  if (!lead) return
  elapsed.value = Math.max(0, lead.currentTime - start(item))
  if (elapsed.value >= span.value) {
    finish()
    return
  }
  const other = videos.value[1]
  const follower = other && players.get(other.id)
  if (
    follower &&
    !follower.seeking &&
    follower.readyState >= 2 &&
    Math.abs(follower.currentTime - start(other) - elapsed.value) > 0.12
  )
    follower.currentTime = start(other) + elapsed.value
}
async function play(): Promise<void> {
  if (running.value) {
    const lead = players.get(videos.value[0].id)
    pause()
    if (lead) seek(lead.currentTime - start(videos.value[0]))
    return
  }
  if (span.value <= 0 || !videos.value.every((i) => players.has(i.id))) return
  error.value = ''
  seek(elapsed.value >= span.value - 0.01 ? 0 : elapsed.value)
  const requested = pair.value
  running.value = true
  try {
    await Promise.all(videos.value.map((i) => players.get(i.id)!.play()))
    if (running.value && frame === undefined && requested === pair.value) follow()
  } catch {
    if (requested !== pair.value || !running.value) return
    pause()
    error.value = t(key + 'playError')
  }
}
function change(side: number, step: number): void {
  let next = positions.value[side]
  const length = props.items.length
  if (length <= 2) return
  do next = (next + step + length) % length
  while (next === positions.value[1 - side])
  pause()
  const old = pair.value[side]
  players.delete(old.id)
  delete durations[old.id]
  positions.value[side] = next
  divider.value = 50
  error.value = ''
  seek(0)
}
function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    emit('close')
    return
  }
  if (event.target instanceof HTMLInputElement || event.altKey || event.metaKey || event.ctrlKey)
    return
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  change(1, event.key === 'ArrowLeft' ? -1 : 1)
}
function failedMedia(item: ReferenceCandidate): void {
  pause()
  players.delete(item.id)
  delete durations[item.id]
  failed.add(item.id)
}
async function open(item: ReferenceCandidate): Promise<void> {
  error.value = ''
  pause()
  try {
    const url = referenceLink(item, start(item))
    if (!url) throw new Error()
    await agentV3API.openReference(url)
  } catch {
    error.value = t(key + 'openError')
  }
}
watch(
  () => videos.value.map((i) => [start(i), end(i)]),
  () => {
    pause()
    seek(0)
  }
)
onMounted(() => document.addEventListener('keydown', onKey))
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey)
  pause()
})
</script>

<template>
  <div class="board-detail">
    <div class="heading">
      <AppButton variant="soft" class="go-back" @click="emit('close')"
        ><PhCaretLeft />{{ t(key + 'back') }}</AppButton
      >
      <span>{{ t(key + 'compareTitle') }}</span>
      <AppSegmented
        v-if="canWipe"
        v-model="mode"
        :options="modes"
        :aria-label="t(key + 'compareTitle')"
      >
        <template #default="{ option }">{{ t(key + option) }}</template>
      </AppSegmented>
    </div>
    <div class="compare" :class="{ wipe }">
      <div class="stage">
        <div
          v-for="(item, side) in pair"
          :key="item.id"
          class="media"
          :style="wipe && side === 1 ? { clipPath: 'inset(0 0 0 ' + divider + '%)' } : undefined"
        >
          <ReferenceFrame
            v-if="target(item)?.kind === 'frame'"
            :title="item.title"
            :url="target(item)!.url"
            muted
            @ready="ready(item, $event)"
            @tick="frameTick(item, $event)"
            @ended="finish"
            @failed="failedMedia(item)"
          />
          <video
            v-else-if="playable(item)"
            :src="target(item)?.url"
            muted
            playsinline
            preload="auto"
            :aria-label="item.title"
            @loadedmetadata="nativeReady(item, $event)"
            @timeupdate="progress(item)"
            @ended="finish"
            @error="failedMedia(item)"
          />
          <img
            v-else-if="asset(item) && !failed.has(item.id)"
            :src="asset(item)"
            :alt="item.title"
            draggable="false"
            @error="failedMedia(item)"
          />
          <span v-else>{{
            t(key + (item.kind === 'video' ? 'unavailableVideo' : 'noPreview'))
          }}</span>
          <AppButton
            v-if="failed.has(item.id) && item.kind === 'video'"
            class="retry"
            variant="soft"
            @click="failed.delete(item.id)"
            >{{ t(key + 'retry') }}</AppButton
          >
          <AppButton
            v-if="item.kind === 'video' && item.origin === 'web' && !playable(item)"
            class="watch"
            variant="soft"
            shape="round"
            @click="open(item)"
          >
            <template #icon><PhArrowSquareOut /></template>{{ t(key + 'original') }}
          </AppButton>
        </div>
        <div v-if="wipe" class="seam" :style="{ left: divider + '%' }" aria-hidden="true">
          <PhArrowsHorizontal weight="bold" />
        </div>
        <input
          v-if="wipe"
          v-model.number="divider"
          class="divider"
          type="range"
          min="0"
          max="100"
          :aria-label="t(key + 'wipe')"
        />
      </div>
      <div v-if="videos.length" class="timeline">
        <AppButton
          variant="soft"
          shape="circle"
          :disabled="!span"
          :aria-label="t(key + (running ? 'pause' : 'playClips'))"
          @click="play"
        >
          <PhPause v-if="running" weight="fill" /><PhPlay v-else weight="fill" />
        </AppButton>
        <input
          type="range"
          :value="elapsed"
          min="0"
          :max="span"
          step="0.01"
          :disabled="!span"
          :aria-label="t(key + 'timeline')"
          @input="seek(Number(($event.target as HTMLInputElement).value))"
        />
        <small>{{ elapsed.toFixed(2) }} / {{ span.toFixed(2) }} s</small>
      </div>
      <div class="sides">
        <div v-for="(item, side) in pair" :key="item.id" class="side">
          <div class="title">
            <b>{{ side ? 'B' : 'A' }}</b>
            <span :title="item.title">{{ item.title }}</span>
            <AppButton
              v-if="!locked"
              :variant="pickFor(item) ? 'primary' : 'soft'"
              size="small"
              :aria-pressed="!!pickFor(item)"
              @click="emit('toggle', item)"
            >
              <template v-if="pickFor(item)" #icon><PhCheck /></template>
              {{ t(key + (pickFor(item) ? 'chosen' : 'use')) }}
            </AppButton>
          </div>
          <div class="source">
            <small>{{
              [
                retained.includes(item.id) ? t(key + 'retained') : '',
                t(key + 'origin.' + item.origin),
                item.model,
                playable(item) ? (start(item) + elapsed).toFixed(2) + 's' : ''
              ]
                .filter(Boolean)
                .join(' · ')
            }}</small>
            <template v-if="items.length > 2">
              <AppButton
                variant="text"
                shape="circle"
                :aria-label="(side ? 'B' : 'A') + ' · ' + t(key + 'prev')"
                @click="change(side, -1)"
                ><PhCaretLeft
              /></AppButton>
              <AppButton
                variant="text"
                shape="circle"
                :aria-label="(side ? 'B' : 'A') + ' · ' + t(key + 'next')"
                @click="change(side, 1)"
                ><PhCaretRight
              /></AppButton>
            </template>
          </div>
        </div>
      </div>
      <small v-if="videos.length === 2">{{ t(key + 'syncHint') }}</small>
      <span v-if="error" role="alert">{{ error }}</span>
    </div>
  </div>
</template>

<style scoped>
.heading,
.title,
.source,
.timeline {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.heading {
  margin-bottom: var(--space-4);
  flex-wrap: wrap;
  gap: var(--space-4);
}
.compare {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.stage,
.sides {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
  position: relative;
}
.media {
  position: relative;
  border-radius: var(--radius-md);
  overflow: hidden;
  display: grid;
  place-items: center;
  background: var(--color-bg-sunken);
  aspect-ratio: 16 / 10;
  width: 100%;
  max-height: 58vh;
}
.media > .frame {
  width: 100%;
  max-height: 100%;
  position: absolute;
}
.retry {
  position: absolute;
  top: var(--space-2);
}
.media img,
.media video {
  position: absolute;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.watch.app-button {
  position: absolute;
  bottom: var(--space-3);
  background: var(--color-bg-overlay);
  color: var(--color-text-on-solid);
}
.wipe .stage {
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
}
.wipe .media {
  grid-area: 1/1;
  max-height: 60vh;
}
.seam {
  position: absolute;
  top: 0;
  bottom: 0;
  transform: translateX(-50%);
  display: grid;
  place-items: center;
  width: 2px;
  pointer-events: none;
  color: var(--color-text-on-solid);
  background: currentColor;
  box-shadow: var(--shadow-glass);
}
.seam svg {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: var(--space-9);
  height: var(--space-9);
  padding: var(--space-2);
  box-sizing: border-box;
  border: 2px solid currentColor;
  border-radius: var(--radius-full);
  background: var(--color-bg-overlay);
}
.divider {
  appearance: none;
  position: absolute;
  width: 100%;
  height: 100%;
  cursor: ew-resize;
  margin: 0;
  background: transparent;
  padding: 0;
  touch-action: none;
}
.divider::-webkit-slider-thumb {
  appearance: none;
  width: var(--space-1);
  height: var(--space-9);
  background: transparent;
}
.divider:focus-visible {
  outline: 2px solid var(--color-border-focus);
}
.timeline input {
  flex: 1;
  min-width: 0;
  accent-color: var(--color-accent-solid);
}
small {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  font-variant-numeric: tabular-nums;
}
.side {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.title b {
  font-family: var(--font-family-mono);
  color: var(--color-text-muted);
}
.title > span,
.source small {
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
[role='alert'] {
  color: var(--color-danger-text);
}
@media (max-width: 40rem) {
  .stage:not(.wipe .stage) {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-2);
  }
  .media {
    max-height: 30vh;
  }
  .heading {
    gap: var(--space-1);
  }
  .title,
  .source {
    flex-wrap: wrap;
    gap: var(--space-1);
  }
  .title > span {
    min-width: 65%;
  }
  .source small {
    flex-basis: 100%;
  }
  .sides {
    gap: var(--space-2);
  }
}
</style>
