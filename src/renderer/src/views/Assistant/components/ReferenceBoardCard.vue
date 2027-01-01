<script setup lang="ts">
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowSquareOut,
  PhCheck,
  PhColumns,
  PhArrowRight,
  PhArrowsClockwise,
  PhArrowsOutSimple,
  PhCaretLeft,
  PhCaretRight,
  PhMagnifyingGlassPlus,
  PhNotePencil,
  PhPause,
  PhPlay,
  PhSparkle,
  PhX
} from '@phosphor-icons/vue'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import {
  firstFrameCandidate,
  referenceActions,
  referenceLink,
  referenceUses,
  type ReferenceAction,
  type ReferenceBoard,
  type ReferenceCandidate,
  type ReferenceDecision,
  type ReferencePick,
  type ReferenceUse
} from '@core/shared/referenceBoard'
import AppButton from '@renderer/components/AppButton.vue'
import AppSegmented from '@renderer/components/AppSegmented.vue'
import { referenceMedia, type ReferencePlayer } from '@core/shared/referencePlayback'
import ReferenceFrame from './ReferenceFrame.vue'
import ReferenceComparison from './ReferenceComparison.vue'
import { agentV3API } from '@renderer/api/agentV3'
import { toLocalResourceUrl } from '@renderer/utils/localResource'

const props = defineProps<{
  board: ReferenceBoard
  question?: AgentQuestionItem
  busy?: boolean
  creating?: boolean
  generatorOpen?: boolean
  fresh?: string[]
}>()
const emit = defineEmits<{
  generate: [mode?: 'first']
  answer: [serialized: string]
  edit: [picks: ReferencePick[], note: string]
  collect: [items: ReferenceCandidate[]]
  remove: [id: string]
  copy: [items: ReferenceCandidate[]]
  focus: [open: boolean]
}>()
const { t } = useI18n()
const key = 'assistant.referenceBoard.'
const sent = ref(false)
const locked = computed(() => !!props.question?.action || sent.value)
const previous = computed<ReferenceDecision | undefined>(() => {
  const raw = props.question?.answers?.[0]
  if (!raw) return
  try {
    const value = JSON.parse(raw)
    if (referenceActions.includes(value?.action) && Array.isArray(value.picks)) return value
  } catch {
    // A cancelled or legacy text answer is never a selection.
  }
  return undefined
})
const picks = reactive<Record<string, ReferencePick>>({})
for (const pick of props.board.retained ?? []) picks[pick.id] = { ...pick, uses: [...pick.uses] }
const note = ref(props.board.note ?? '')
const comparing = ref<ReferenceCandidate[]>([])
const firstFrame = computed(() => firstFrameCandidate(props.board.items, Object.values(picks)))
const retained = computed(() =>
  (props.question?.questions[0]?.referenceBoard?.retained ?? []).map((p) => p.id)
)
watch([picks, note], () => emit('edit', Object.values(picks), note.value), { deep: true })
const selectedMedia = computed(() =>
  props.board.items.flatMap((item) => {
    const pick = pickFor(item)
    return pick && !pick.exclude ? [{ ...item, start: pick.start, end: pick.end }] : []
  })
)
function removeItem(item: ReferenceCandidate): void {
  inspect()
  delete picks[item.id]
  filter.value = 'all'
  emit('remove', item.id)
}
const broken = reactive(new Set<string>())
const error = ref('')
const zoom = ref<ReferenceCandidate>()
const durations = reactive<Record<string, number>>({})
const filters = ['all', 'image', 'video'] as const
const filter = ref<(typeof filters)[number]>('all')
const showFilters = computed(
  () =>
    props.board.items.some((item) => item.kind === 'image') &&
    props.board.items.some((item) => item.kind === 'video')
)
const showNote = ref(!!props.board.note)
watch(
  () => props.fresh?.[0],
  (id) => {
    if (id) filter.value = 'all'
  }
)
const player = shallowRef<ReferencePlayer>()
const currentTime = ref(0)
const playing = ref(false)
const playbackFailed = ref(false)
const playingSource = computed(() => {
  const item = zoom.value
  if (!item || item.kind !== 'video') return
  if (item.origin === 'web') return referenceMedia(item)
  const url = asset(item)
  return url ? { kind: 'direct' as const, url } : undefined
})
const autoplay = ref(false)
watch(
  () => !!zoom.value || comparing.value.length > 1,
  (open) => emit('focus', open)
)
// A one-item direction needs a caption, not a full row of its own.
const singleDirections = computed(() => {
  const counts = new Map<string, number>()
  for (const { direction } of props.board.items) {
    if (direction) counts.set(direction, (counts.get(direction) ?? 0) + 1)
  }
  return new Set([...counts].filter(([, n]) => n === 1).map(([name]) => name))
})
const groups = computed(() => {
  const map = new Map<string, ReferenceCandidate[]>()
  for (const item of props.board.items) {
    if (filter.value !== 'all' && item.kind !== filter.value) continue
    const name = item.direction && !singleDirections.value.has(item.direction) ? item.direction : ''
    if (!map.has(name)) map.set(name, [])
    map.get(name)!.push(item)
  }
  return [...map]
})
const visible = computed(() => groups.value.flatMap(([, items]) => items))
const index = computed(() => visible.value.findIndex((i) => i.id === zoom.value?.id))
const active = computed(() => zoom.value && pickFor(zoom.value))
const selected = computed(() => Object.values(picks).filter((p) => !p.exclude).length)
const invalid = computed(() =>
  Object.values(picks).find((p) => {
    const limit = durations[p.id] ?? 604800
    return (
      (p.start != null && (p.start < 0 || p.start >= limit)) ||
      (p.end != null && (p.end <= (p.start ?? 0) || p.end > limit))
    )
  })
)

function pickFor(item: ReferenceCandidate): ReferencePick | undefined {
  return previous.value ? previous.value.picks.find((p) => p.id === item.id) : picks[item.id]
}
function toggle(item: ReferenceCandidate, exclude: boolean): void {
  if (locked.value) return
  const current = picks[item.id]
  if (current?.exclude === exclude) delete picks[item.id]
  else
    picks[item.id] = current
      ? { ...current, exclude }
      : {
          id: item.id,
          exclude,
          note: '',
          uses: [],
          start: item.start,
          end: item.end
        }
}
function ensurePick(item: ReferenceCandidate): ReferencePick {
  if (!picks[item.id]) toggle(item, false)
  return picks[item.id]
}
function toggleUse(item: ReferenceCandidate, use: ReferenceUse): void {
  const pick = ensurePick(item)
  pick.uses = pick.uses.includes(use) ? pick.uses.filter((u) => u !== use) : [...pick.uses, use]
}
const orderedForComparison = computed(() => {
  const picksInOrder = previous.value?.picks ?? Object.values(picks)
  const selectedItems = picksInOrder
    .filter((p) => !p.exclude)
    .map((p) => props.board.items.find((i) => i.id === p.id))
    .filter((i): i is ReferenceCandidate => !!i)
  if (!selectedItems.length) return visible.value.filter((i) => !pickFor(i)?.exclude)
  return [...selectedItems, ...props.board.items.filter((i) => !pickFor(i))]
})

function send(action: ReferenceAction): void {
  if (
    props.creating ||
    locked.value ||
    (action !== 'stop' && invalid.value) ||
    (!selected.value && (action === 'confirm' || action === 'similar'))
  )
    return
  const decision: ReferenceDecision = {
    action,
    note: note.value,
    picks: action === 'stop' ? [] : Object.values(picks)
  }
  if (props.question) sent.value = true
  emit(
    'answer',
    JSON.stringify(decision, (_, value) => (value === null ? undefined : value))
  )
}
function asset(item: ReferenceCandidate): string | undefined {
  const file = item.origin === 'web' ? item.preview : item.source
  if (!file || !/^(?:[A-Za-z]:[\\/]|\/[^/])/.test(file)) return
  return toLocalResourceUrl(file)
}
function startAt(item: ReferenceCandidate): number | undefined {
  return pickFor(item) ? (pickFor(item)?.start ?? 0) : item.start
}
async function openSource(item: ReferenceCandidate): Promise<void> {
  error.value = ''
  try {
    const url = referenceLink(item, startAt(item))
    if (!url) throw new Error()
    await agentV3API.openReference(url)
  } catch {
    error.value = t(key + 'openError')
  }
}
function clip(item: ReferenceCandidate, event: Event): void {
  syncClip(item, event.target as HTMLVideoElement, event.type)
}
function syncClip(item: ReferenceCandidate, video: ReferencePlayer, type: string): void {
  if (video === player.value) {
    currentTime.value = video.currentTime
    playing.value = !video.paused
  }
  if (Number.isFinite(video.duration)) durations[item.id] = video.duration
  const start = startAt(item) ?? 0
  const end = pickFor(item) ? pickFor(item)?.end : item.end
  if (type === 'loadedmetadata' || type === 'play') {
    if (
      start < video.duration &&
      (video.currentTime < start || (end != null && video.currentTime >= end))
    ) {
      video.currentTime = start
    }
  } else if (end != null && video.currentTime >= end && !video.paused) {
    video.pause()
    video.currentTime = end
    playing.value = false
  }
}
function frameReady(item: ReferenceCandidate, video: ReferencePlayer): void {
  if (zoom.value?.id !== item.id) return
  player.value = video
  syncClip(item, video, 'loadedmetadata')
}
function playbackError(): void {
  playbackFailed.value = true
  player.value = undefined
  playing.value = false
}
function scrub(event: Event): void {
  if (!player.value) return
  currentTime.value = Number((event.target as HTMLInputElement).value)
  player.value.currentTime = currentTime.value
}
async function togglePlayback(): Promise<void> {
  const video = player.value
  if (!video) return
  if (!video.paused) {
    video.pause()
    return
  }
  try {
    await video.play()
  } catch {
    if (player.value === video) error.value = t(key + 'playError')
  }
}

let anchor: { x: number; y: number } | undefined
function mark(event: PointerEvent): void {
  if (
    locked.value ||
    !zoom.value ||
    !event.isPrimary ||
    (event.type === 'pointerdown' && event.button !== 0)
  )
    return
  const el = event.currentTarget as HTMLElement
  const box = el.getBoundingClientRect()
  const pos = (ratio: number): number => Math.max(0, Math.min(100, Math.round(ratio * 100)))
  const x = pos((event.clientX - box.left) / box.width)
  const y = pos((event.clientY - box.top) / box.height)
  if (event.type === 'pointerdown') {
    el.setPointerCapture(event.pointerId)
    anchor = { x, y }
    return
  }
  if (!anchor) return
  const width = Math.abs(x - anchor.x)
  const height = Math.abs(y - anchor.y)
  if (width && height) {
    ensurePick(zoom.value).region = {
      x: Math.min(x, anchor.x),
      y: Math.min(y, anchor.y),
      width,
      height
    }
  }
  if (event.type === 'pointerup') anchor = undefined
}
const regionStyle = computed(() => {
  const r = zoom.value && pickFor(zoom.value)?.region
  return r && { left: r.x + '%', top: r.y + '%', width: r.width + '%', height: r.height + '%' }
})

function inspect(item?: ReferenceCandidate, play = false): void {
  anchor = undefined
  error.value = ''
  player.value = undefined
  currentTime.value = 0
  playing.value = false
  playbackFailed.value = false
  autoplay.value = play
  zoom.value = item
}
function move(step: number): void {
  const list = visible.value
  inspect(list[(index.value + step + list.length) % list.length])
}
function onArrow(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    return
  if ((event.target as HTMLElement | null)?.closest?.('input,textarea,video,[contenteditable]'))
    return
  if (event.key === 'Escape') {
    inspect()
    return
  }
  if (visible.value.length < 2 || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
  event.preventDefault()
  move(event.key === 'ArrowLeft' ? -1 : 1)
}
watch(zoom, (item, _, cleanup) => {
  if (!item) return
  document.addEventListener('keydown', onArrow)
  cleanup(() => document.removeEventListener('keydown', onArrow))
})
function choose(item: ReferenceCandidate): void {
  if (locked.value) inspect(item)
  else toggle(item, false)
}
function hasPreview(item: ReferenceCandidate): boolean {
  return !!asset(item) && !broken.has(item.id)
}
function updateTime(item: ReferenceCandidate, field: 'start' | 'end', value: number | null): void {
  const pick = ensurePick(item)
  if (value == null) delete pick[field]
  else pick[field] = value
}
const timeFields = ['start', 'end'] as const
function setClipTime(field: 'start' | 'end', value: number | string | null): void {
  if (zoom.value && !locked.value)
    updateTime(zoom.value, field, value === null ? null : Number(value))
}
function editNote(value: string): void {
  if (zoom.value && !locked.value) ensurePick(zoom.value).note = value
}
function fixClip(): void {
  const item = props.board.items.find((i) => i.id === invalid.value?.id)
  if (item) {
    filter.value = 'all'
    inspect(item)
  }
}
async function setFromPlayer(item: ReferenceCandidate, field: 'start' | 'end'): Promise<void> {
  const video = player.value
  if (!video) return
  try {
    const time = video.snapshot ? await video.snapshot() : video.currentTime
    if (video !== player.value || zoom.value?.id !== item.id || locked.value) return
    // 视频信息还没读出来时时长是 NaN，记下来会让整块参考板提交不了、存不了
    if (Number.isNaN(video.duration)) return
    updateTime(item, field, Math.min(Math.round(time * 100) / 100, video.duration))
  } catch {
    if (video === player.value) error.value = t(key + 'playError')
  }
}
function summary(item: ReferenceCandidate): string {
  const pick = pickFor(item)
  if (!pick) return ''
  const times =
    item.kind === 'video' && (pick.start != null || pick.end != null)
      ? (pick.start ?? 0) + 's – ' + (pick.end != null ? pick.end + 's' : '…')
      : ''
  return [
    pick.exclude ? t(key + 'exclude') : '',
    ...pick.uses.map((u) => t(key + 'uses.' + u)),
    pick.region ? t(key + 'region') : '',
    times,
    pick.note
  ]
    .filter(Boolean)
    .join(' · ')
}
</script>

<template>
  <section class="reference-board" :aria-label="board.title">
    <template v-if="!zoom && !comparing.length">
      <header class="heading">
        <div class="headline">
          <strong v-if="question">{{ board.title }}</strong
          ><span v-else>{{ t(key + 'itemCount', { count: board.items.length }) }}</span>
          <span v-if="locked">{{ t(key + 'status.' + (previous?.action || 'stop')) }}</span>
        </div>
        <AppButton
          v-if="orderedForComparison.length > 1"
          class="compare-button"
          variant="soft"
          shape="round"
          :disabled="!locked && !!invalid"
          @click="comparing = orderedForComparison"
        >
          <template #icon><PhColumns /></template>{{ t(key + 'compare') }}
        </AppButton>
        <AppSegmented
          v-if="showFilters"
          v-model="filter"
          class="filters"
          :options="filters"
          :aria-label="t(key + 'filter')"
        >
          <template #default="{ option }">{{ t(key + 'filters.' + option) }}</template>
        </AppSegmented>
        <AppButton
          v-if="!locked && question"
          class="stop"
          variant="text"
          shape="circle"
          :aria-label="t(key + 'stop')"
          :title="t(key + 'stop')"
          :disabled="creating"
          @click="send('stop')"
          ><PhX
        /></AppButton>
      </header>
      <small v-if="board.unavailable" role="status">{{
        t(key + 'unavailable', { count: board.unavailable })
      }}</small>

      <div v-for="[direction, group] in groups" :key="direction" class="collection">
        <h4 v-if="direction">{{ direction }}</h4>
        <div class="grid">
          <article
            v-for="item in group"
            :key="item.id"
            :class="{
              chosen: pickFor(item) && !pickFor(item)?.exclude,
              excluded: pickFor(item)?.exclude
            }"
          >
            <div class="tile">
              <AppButton
                class="surface"
                variant="text"
                :aria-label="(locked ? t(key + 'inspect') : t(key + 'use')) + ' · ' + item.title"
                :aria-pressed="locked ? undefined : !!pickFor(item) && !pickFor(item)?.exclude"
                :title="summary(item) || item.prompt || item.reason || item.title"
                @click="choose(item)"
              >
                <video
                  v-if="hasPreview(item) && item.kind === 'video' && item.origin !== 'web'"
                  :src="asset(item)"
                  muted
                  playsinline
                  preload="metadata"
                  @loadedmetadata="clip(item, $event)"
                  @error="broken.add(item.id)"
                />
                <img
                  v-else-if="hasPreview(item)"
                  :src="asset(item)"
                  :alt="item.title"
                  loading="lazy"
                  @error="broken.add(item.id)"
                />
                <span v-else class="empty">{{ t(key + 'noPreview') }}</span>
                <span class="caption">{{
                  !direction && item.direction ? item.direction : item.title
                }}</span>
                <span v-if="!locked && retained.includes(item.id)" class="ai">{{
                  t(key + 'retained')
                }}</span>
                <span v-else-if="item.origin === 'aigc'" class="ai"
                  ><PhSparkle weight="fill" />{{
                    t(key + (fresh?.includes(item.id) ? 'creator.newResult' : 'origin.aigc'))
                  }}</span
                >
                <span v-if="!locked || pickFor(item)" class="tick">
                  <PhX v-if="pickFor(item)?.exclude" weight="bold" />
                  <PhCheck v-else-if="pickFor(item)" weight="bold" />
                </span>
              </AppButton>
              <AppButton
                v-if="item.kind === 'video' && (item.origin === 'web' || hasPreview(item))"
                variant="text"
                shape="circle"
                class="play"
                :aria-label="t(key + 'play') + ' · ' + item.title"
                :title="t(key + 'play')"
                @click="inspect(item, true)"
              >
                <PhPlay weight="fill" />
              </AppButton>
              <AppButton
                v-if="!locked"
                variant="text"
                shape="circle"
                class="expand"
                :aria-label="t(key + 'inspect') + ' · ' + item.title"
                :title="t(key + 'inspect')"
                @click="inspect(item)"
              >
                <PhArrowsOutSimple weight="bold" />
              </AppButton>
            </div>
            <span v-if="locked && summary(item)" class="summary">{{ summary(item) }}</span>
          </article>
        </div>
      </div>

      <div v-if="selectedMedia.length" class="row selection">
        <AppButton
          variant="soft"
          :disabled="busy || !!invalid"
          @click="emit('collect', selectedMedia)"
          >{{ t(key + 'collect', { count: selectedMedia.length }) }}</AppButton
        >
        <AppButton v-if="question" variant="text" @click="emit('copy', selectedMedia)">{{
          t(key + 'copy')
        }}</AppButton>
      </div>
      <template v-if="!locked">
        <div class="controls" :class="{ pinned: selected && !zoom && !generatorOpen }">
          <AppButton v-if="invalid" variant="link" danger class="problem" @click="fixClip">{{
            t(key + 'invalid')
          }}</AppButton>
          <a-input
            v-if="showNote"
            v-model:value="note"
            :maxlength="1000"
            :placeholder="t(key + 'feedback')"
            :aria-label="t(key + 'feedback')"
          />
          <div class="actions">
            <AppButton
              v-if="question"
              variant="text"
              :disabled="creating || !!invalid"
              @click="send('replace')"
              ><template #icon><PhArrowsClockwise /></template>{{ t(key + 'replace') }}</AppButton
            >
            <AppButton
              v-if="selected"
              variant="text"
              :disabled="creating || !!invalid"
              @click="send('similar')"
              ><template #icon><PhMagnifyingGlassPlus /></template
              >{{ t(key + 'similar') }}</AppButton
            >
            <AppButton
              v-if="!generatorOpen && firstFrame && !broken.has(firstFrame.id)"
              variant="text"
              :disabled="creating || !!invalid"
              @click="emit('generate', 'first')"
              ><template #icon><PhPlay /></template>{{ t(key + 'animate') }}</AppButton
            >
            <AppButton
              v-if="!generatorOpen && (question || selected)"
              variant="soft"
              :disabled="creating || !!invalid"
              @click="emit('generate')"
              ><template #icon><PhSparkle /></template
              >{{ t(key + (selected ? 'creator.selected' : 'generate')) }}</AppButton
            >
            <AppButton
              variant="text"
              :class="{ noted: note }"
              :aria-label="t(key + 'addNote')"
              :title="t(key + 'addNote')"
              :aria-expanded="showNote"
              @click="showNote = !showNote"
              ><PhNotePencil
            /></AppButton>
            <AppButton
              class="confirm"
              variant="primary"
              shape="round"
              :disabled="creating || !selected || !!invalid"
              @click="send('confirm')"
            >
              <span aria-live="polite">{{
                !question
                  ? t(key + 'toAgent')
                  : selected
                    ? t(key + 'approve', { count: selected })
                    : t(key + 'confirm')
              }}</span
              ><PhArrowRight weight="bold" />
            </AppButton>
          </div>
        </div>
      </template>
      <span v-else-if="previous?.note">{{ previous.note }}</span>
      <span v-if="error && !zoom" role="alert">{{ error }}</span>
    </template>
    <ReferenceComparison
      v-if="comparing.length > 1"
      :items="comparing"
      :asset="asset"
      :pick-for="pickFor"
      :retained="retained"
      :locked="locked"
      @close="comparing = []"
      @toggle="toggle($event, false)"
    />

    <div v-if="zoom" class="board-detail">
      <div class="row viewer-title">
        <AppButton variant="soft" class="go-back" @click="inspect()"
          ><PhCaretLeft />{{ t(key + 'back') }}</AppButton
        >
        <span class="truncate">{{ zoom.title }}</span>
        <template v-if="visible.length > 1">
          <AppButton variant="text" shape="circle" :aria-label="t(key + 'prev')" @click="move(-1)"
            ><PhCaretLeft
          /></AppButton>
          <small>{{ index + 1 }} / {{ visible.length }}</small>
          <AppButton variant="text" shape="circle" :aria-label="t(key + 'next')" @click="move(1)"
            ><PhCaretRight
          /></AppButton>
        </template>
      </div>
      <div class="viewer">
        <div class="canvas">
          <div
            v-if="zoom.kind === 'image' && hasPreview(zoom)"
            :key="zoom.id"
            class="picture"
            :class="{ marking: !locked }"
            @pointerdown="mark"
            @pointermove="mark"
            @pointerup="mark"
            @pointercancel="anchor = undefined"
          >
            <img :src="asset(zoom)" :alt="zoom.title" draggable="false" />
            <div v-if="regionStyle" class="mark" :style="regionStyle" />
          </div>
          <div v-else-if="playingSource && !playbackFailed" :key="'v' + zoom.id" class="movie">
            <ReferenceFrame
              v-if="playingSource.kind === 'frame'"
              :url="playingSource.url"
              :title="zoom.title"
              :autoplay="autoplay"
              @ready="frameReady(zoom, $event)"
              @play="syncClip(zoom, $event, 'play')"
              @tick="syncClip(zoom, $event, 'timeupdate')"
              @failed="playbackError"
            />
            <video
              v-else
              ref="player"
              controls
              playsinline
              :autoplay="autoplay"
              :src="playingSource.url"
              :aria-label="zoom.title"
              @loadedmetadata="clip(zoom, $event)"
              @play="clip(zoom, $event)"
              @timeupdate="clip(zoom, $event)"
              @pause="clip(zoom, $event)"
              @error="playbackError"
            />
            <div v-if="player && durations[zoom.id]" class="transport">
              <AppButton
                shape="circle"
                variant="soft"
                :aria-label="t(key + (playing ? 'pause' : 'playClips'))"
                @click="togglePlayback"
              >
                <PhPause v-if="playing" weight="fill" /><PhPlay v-else weight="fill" />
              </AppButton>
              <input
                type="range"
                :aria-label="t(key + 'seek')"
                min="0"
                :max="durations[zoom.id]"
                step="0.01"
                :value="currentTime"
                @input="scrub"
              />
              <small>{{ currentTime.toFixed(2) }} / {{ durations[zoom.id].toFixed(2) }} s</small>
            </div>
          </div>
          <div v-else class="unavailable">
            <img
              v-if="hasPreview(zoom) && zoom.origin === 'web'"
              :src="asset(zoom)"
              :alt="zoom.title"
            />
            <small role="alert">{{
              t(key + (zoom.kind === 'video' ? 'unavailableVideo' : 'noPreview'))
            }}</small>
            <AppButton v-if="playingSource" variant="soft" @click="playbackFailed = false">{{
              t(key + 'retry')
            }}</AppButton>
          </div>
        </div>
        <aside class="details">
          <div class="row origin">
            <span
              >{{ t(key + 'origin.' + zoom.origin)
              }}{{ zoom.model || zoom.author ? ' · ' + (zoom.model || zoom.author) : '' }}</span
            >
            <AppButton
              v-if="zoom.origin === 'web'"
              variant="link"
              size="small"
              :title="zoom.source"
              @click="openSource(zoom)"
            >
              {{ t(key + (zoom.kind === 'video' ? 'original' : 'source')) }} <PhArrowSquareOut />
            </AppButton>
          </div>
          <span v-if="error" role="alert">{{ error }}</span>
          <div class="row">
            <AppButton
              variant="soft"
              size="small"
              :disabled="busy || invalid?.id === zoom.id"
              @click="
                emit('collect', [
                  { ...zoom, ...(active ? { start: active.start, end: active.end } : {}) }
                ])
              "
              >{{ t(key + 'collectOne') }}</AppButton
            >
            <AppButton v-if="!question" variant="text" size="small" @click="removeItem(zoom)">{{
              t(key + 'remove')
            }}</AppButton>
          </div>
          <div v-if="zoom.prompt" class="reason">{{ zoom.prompt }}</div>
          <div v-if="zoom.reason" class="reason">{{ zoom.reason }}</div>
          <small v-if="zoom.kind === 'video'">{{ t(key + (zoom.analysis || 'poster')) }}</small>
          <template v-if="locked">
            <strong v-if="active">{{ t(key + (active.exclude ? 'exclude' : 'use')) }}</strong>
            <span>{{ summary(zoom) }}</span>
          </template>
          <template v-else>
            <div class="row mode">
              <AppButton
                :variant="active && !active.exclude ? 'primary' : 'soft'"
                :aria-pressed="!!active && !active.exclude"
                @click="toggle(zoom, false)"
                ><template #icon><PhCheck /></template
                >{{ t(key + (active && !active.exclude ? 'chosen' : 'use')) }}</AppButton
              >
              <AppButton
                :variant="active?.exclude ? 'primary' : 'soft'"
                :aria-pressed="!!active?.exclude"
                @click="toggle(zoom, true)"
                ><template #icon><PhX /></template>{{ t(key + 'exclude') }}</AppButton
              >
            </div>
            <div class="row uses">
              <AppButton
                v-for="use in referenceUses.filter(
                  (u) => zoom?.kind === 'video' || !['camera', 'timing'].includes(u)
                )"
                :key="use"
                shape="round"
                size="small"
                :variant="active?.uses.includes(use) ? 'primary' : 'soft'"
                :aria-pressed="!!active?.uses.includes(use)"
                @click="toggleUse(zoom, use)"
                >{{ t(key + 'uses.' + use) }}</AppButton
              >
            </div>
            <template v-if="zoom.kind === 'video'">
              <div :key="zoom.id" class="times">
                <div v-for="field in timeFields" :key="field">
                  <small>{{ t(key + field) }}</small>
                  <a-input-number
                    :value="active ? active[field] : zoom[field]"
                    :min="0"
                    :max="604800"
                    :aria-label="t(key + field)"
                    @update:value="setClipTime(field, $event)"
                  />
                  <AppButton
                    v-if="player"
                    variant="link"
                    size="small"
                    @click="setFromPlayer(zoom, field)"
                    >{{ t(key + (field === 'start' ? 'setStart' : 'setEnd')) }}</AppButton
                  >
                </div>
              </div>
              <span v-if="invalid?.id === zoom.id" role="alert">{{ t(key + 'invalid') }}</span>
            </template>
            <div v-else-if="hasPreview(zoom)" class="row">
              <small>{{ t(key + 'draw') }}</small>
              <AppButton
                v-if="regionStyle"
                variant="link"
                size="small"
                @click="picks[zoom.id].region = undefined"
                >{{ t(key + 'clear') }}</AppButton
              >
            </div>
            <a-input
              :value="active?.note ?? ''"
              :maxlength="500"
              :aria-label="t(key + 'note')"
              :placeholder="t(key + 'note')"
              @update:value="editNote"
            />
            <AppButton variant="primary" block @click="inspect()">{{ t(key + 'done') }}</AppButton>
          </template>
        </aside>
      </div>
    </div>
  </section>
</template>

<style scoped>
.reference-board,
.viewer,
.viewer-title {
  color: var(--color-text-primary);
  font-size: var(--font-size-base);
  min-width: 0;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.reference-board,
.controls,
.details {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.board-detail {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.reference-board {
  container-type: inline-size;
  box-sizing: border-box;
  width: 100%;
  padding-bottom: var(--space-4);
}
.row,
.heading,
.actions,
.headline {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.headline {
  flex: 1;
  min-width: 0;
  font-size: var(--font-size-md);
}
strong,
.headline {
  font-weight: var(--font-weight-semibold);
}
.headline span,
h4,
.summary,
small,
.origin {
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-normal);
  color: var(--color-text-secondary);
}
.filters :deep(.app-segmented__item) {
  min-width: 0;
  padding-inline: var(--space-3);
}
.heading .stop {
  color: var(--color-text-muted);
}
h4 {
  margin: 0 0 var(--space-2);
}
.selection {
  justify-content: flex-end;
}
.grid {
  display: grid;
  gap: var(--space-3);
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 17rem), 1fr));
}
article:only-child {
  grid-column: 1 / -1;
  max-width: 100%;
}
article:only-child .tile {
  max-height: min(48vh, 27rem);
}
.grid:has(> :nth-child(2):last-child),
.grid:has(> :nth-child(4):last-child) {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.tile {
  position: relative;
  isolation: isolate;
  width: 100%;
  aspect-ratio: 16/10;
  border-radius: var(--radius-xl);
  background: var(--color-bg-sunken);
}
.tile .surface {
  display: block;
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border: 0;
  padding: 0;
  border-radius: inherit;
  color: var(--color-text-on-solid);
  text-align: start;
  white-space: normal;
}
.surface img,
.surface video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
  transition: transform var(--motion-normal) var(--easing-standard);
}
article:only-child .surface :is(img, video) {
  object-fit: contain;
}
.tile:hover .surface :is(img, video) {
  transform: scale(1.025);
}
.empty {
  display: block;
  text-align: center;
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}
.caption {
  display: block;
  position: absolute;
  inset: auto 0 0;
  padding: var(--space-8) var(--space-10) var(--space-3) var(--space-3);
  font-size: var(--font-size-base);
  line-height: 1.5;
  font-weight: var(--font-weight-medium);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  background: linear-gradient(transparent, var(--color-bg-overlay) 85%);
  text-shadow: 0 1px var(--space-1) var(--color-bg-overlay);
}
.tick,
.ai,
.tile .expand,
.play.app-button {
  display: flex;
  position: absolute;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-full);
  color: var(--color-text-on-solid);
}
.ai {
  gap: var(--space-1);
  left: var(--space-3);
  top: var(--space-3);
  padding: var(--space-1) var(--space-2);
  background: var(--color-bg-overlay);
  font-size: var(--font-size-xs);
}
.tick {
  box-sizing: border-box;
  top: var(--space-3);
  right: var(--space-3);
  width: var(--space-6);
  height: var(--space-6);
  border: 2px solid var(--color-text-on-solid);
  background: color-mix(in srgb, var(--color-bg-overlay) 30%, transparent);
  box-shadow: var(--shadow-soft);
}
.chosen .tick {
  background: var(--color-text-on-solid);
  color: var(--color-bg-overlay);
}
.chosen .tile {
  box-shadow:
    0 0 0 2px var(--color-bg-surface),
    0 0 0 var(--space-1) var(--color-accent-text);
}
.excluded .tile {
  box-shadow: 0 0 0 2px var(--color-danger-text);
}
.excluded .surface :is(img, video) {
  filter: grayscale(1);
  opacity: 0.45;
}
.excluded .tick {
  background: var(--color-danger-solid);
}
.play.app-button,
.play.app-button:hover:not(:disabled) {
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  height: var(--space-9);
  background: var(--color-bg-overlay);
  backdrop-filter: blur(var(--space-1));
  font-size: var(--font-size-md);
}
.tile .expand {
  right: var(--space-2);
  bottom: var(--space-2);
  font-size: var(--font-size-md);
  filter: drop-shadow(0 1px 2px var(--color-bg-overlay));
}
.tile .expand:hover:not(:disabled),
.tile .expand:focus-visible {
  background: var(--color-bg-overlay);
}
.play.app-button:hover:not(:disabled) {
  border-color: var(--color-text-on-solid);
}
.summary {
  display: block;
  margin-top: var(--space-2);
}
.controls {
  gap: var(--space-3);
}
.controls.pinned {
  position: sticky;
  bottom: 0;
  z-index: 2;
  padding: var(--space-2);
  border-radius: var(--radius-container);
  background: var(--color-bg-page);
  box-shadow: 0 0 var(--space-3) var(--color-bg-page);
}
.actions {
  gap: var(--space-1);
}
.actions .app-button:not(.confirm) {
  padding-inline: var(--space-2);
  color: var(--color-text-secondary);
}
.actions .confirm {
  margin-left: auto;
  height: var(--space-9);
}
.confirm :deep(.app-button__label) {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.actions .noted {
  background: var(--color-bg-selected);
}
.viewer-title {
  flex-wrap: nowrap;
  font-size: var(--font-size-md);
}
.truncate {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.viewer-title small {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.viewer {
  display: grid;
  grid-template-columns: minmax(0, 1fr) min(32%, 20rem);
  gap: var(--space-5);
}
.movie,
.unavailable {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  min-width: 0;
  gap: var(--space-2);
}
.transport {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: 0 var(--space-3) var(--space-2);
  box-sizing: border-box;
}
.transport input {
  min-width: 0;
  flex: 1;
  accent-color: var(--color-accent-solid);
}
.transport small {
  font-variant-numeric: tabular-nums;
}
.canvas {
  display: grid;
  place-items: center;
  position: relative;
  min-width: 0;
  background: var(--color-bg-sunken);
  border-radius: var(--radius-md);
}
.picture {
  position: relative;
  max-width: 100%;
}
.canvas img,
.canvas video {
  display: block;
  max-width: 100%;
  max-height: 68vh;
}
.canvas video {
  width: 100%;
}
.marking {
  cursor: crosshair;
  touch-action: none;
}
.mark {
  position: absolute;
  pointer-events: none;
  border: 2px solid var(--color-text-on-solid);
  box-shadow: 0 0 0 1px var(--color-bg-overlay);
}
.details {
  min-width: 0;
  gap: var(--space-3);
}
.origin {
  justify-content: space-between;
}
.origin > .app-button {
  padding-inline: 0;
}
.mode > * {
  flex: 1;
}
.uses {
  gap: var(--space-1);
}
.uses > .app-button {
  height: var(--space-7);
  padding-inline: var(--space-2);
  border-radius: var(--radius-full);
}
.times {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2);
}
.times :deep(.ant-input-number) {
  width: 100%;
}
.times small {
  display: block;
  margin-bottom: var(--space-1);
}
[role='alert'] {
  color: var(--color-danger-text);
}
.controls .problem {
  white-space: normal;
  height: auto;
  line-height: 1.5;
}
@container (max-width: 52rem) {
  .viewer {
    grid-template-columns: minmax(0, 1fr);
  }
  .canvas img,
  .canvas video {
    max-height: 40vh;
  }
}
@container (max-width:40rem) {
  .grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .actions {
    justify-content: space-between;
  }
  .actions .confirm {
    width: 100%;
    margin-top: var(--space-2);
  }
  .actions .app-button:not(.confirm) {
    font-size: var(--font-size-sm);
    gap: var(--space-1);
    padding-inline: var(--space-1);
  }
  .caption {
    font-size: var(--font-size-sm);
    padding: var(--space-6) var(--space-8) var(--space-2) var(--space-2);
  }
  .tile .expand {
    right: 0;
    bottom: 0;
  }
  .tick {
    width: var(--space-5);
    height: var(--space-5);
    top: var(--space-2);
    right: var(--space-2);
  }
  .ai {
    top: var(--space-2);
    left: var(--space-2);
  }
  .tile .play {
    height: var(--space-8);
  }
}
@container (max-width:30rem) {
  .filters {
    order: 1;
    flex-basis: 100%;
  }
  .filters :deep(.app-segmented__item) {
    flex: 1;
  }
  .grid {
    gap: var(--space-3);
  }
}
@container (max-width:18rem) {
  .collection .grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .filters :deep(.app-segmented__item) {
    padding-inline: var(--space-1);
  }
}
@media (prefers-reduced-motion: reduce) {
  .tile .surface :is(img, video) {
    transition: none;
    transform: none;
  }
}
</style>
