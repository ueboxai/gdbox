<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCheck, PhPlay, PhProhibit } from '@phosphor-icons/vue'
import type { ReferenceCandidate, ReferencePick } from '@core/shared/referenceBoard'
import type { ReferencePlayer } from '@core/shared/referencePlayback'
import ReferenceFrame from '@renderer/views/Assistant/components/ReferenceFrame.vue'
import { pictureOf, playerOf } from './media'

const props = defineProps<{
  item: ReferenceCandidate
  /** 选中后的编号；排除、刚留下的各有自己的标记 */
  badge?: string
  excluded?: boolean
  kept?: boolean
  region?: ReferencePick['region']
  clip?: string
  /** 正在放大看或对比，要接上真正的播放器 */
  live?: 'focus' | 'compare'
  /** 别的图正在被放大或对比，鼠标经过不播放 */
  still?: boolean
  muted?: boolean
  /** 角上的圆点能加选、减选 */
  pickable?: boolean
}>()
const emit = defineEmits<{
  player: [id: string, player?: ReferencePlayer]
  tick: [id: string]
  broken: [id: string]
  ratio: [id: string, ratio: number]
  'update:muted': [muted: boolean]
  toggle: []
}>()

const { t } = useI18n()
const picture = computed(() => pictureOf(props.item))
const source = computed(() => playerOf(props.item))
/** 本机视频一直显示首帧；网上的视频要用到时才连 */
const native = computed(() =>
  source.value?.kind === 'direct' && (props.item.origin !== 'web' || props.live)
    ? source.value.url
    : undefined
)
/** 只有放大看的那一个出声，鼠标经过和对比都不出声 */
const silent = computed(() => props.live !== 'focus' || props.muted)
const noPicture = ref(false)
const noVideo = ref(false)
const video = ref<HTMLVideoElement>()
// 上次没连上，重新放大就再试一次
watch(
  () => props.live,
  (live) => {
    if (live) noVideo.value = false
  }
)

function ready(): void {
  const el = video.value
  if (!el) return
  emit('player', props.item.id, el)
  if (!picture.value) emit('ratio', props.item.id, el.videoWidth / el.videoHeight)
}
function shown(event: Event): void {
  const image = event.target as HTMLImageElement
  emit('ratio', props.item.id, image.naturalWidth / image.naturalHeight)
}
function preview(play: boolean): void {
  const el = video.value
  if (!el || props.live || props.still || props.item.origin === 'web') return
  if (play) void el.play().catch(() => undefined)
  else {
    el.pause()
    el.currentTime = 0
  }
}
function failed(): void {
  noVideo.value = true
  emit('broken', props.item.id)
}
onBeforeUnmount(() => emit('player', props.item.id))
</script>

<template>
  <div class="media" @mouseenter="preview(true)" @mouseleave="preview(false)">
    <img
      v-if="picture && !noPicture"
      :src="picture"
      :alt="item.title"
      draggable="false"
      decoding="async"
      @load="shown"
      @error="noPicture = true"
    />
    <span v-else-if="!native || noVideo" class="blank">{{ item.title }}</span>
    <video
      v-if="native && !noVideo"
      ref="video"
      :src="native"
      :poster="picture"
      :muted="silent"
      loop
      playsinline
      preload="metadata"
      @loadedmetadata="ready"
      @timeupdate="emit('tick', item.id)"
      @error="failed"
    />
    <ReferenceFrame
      v-else-if="live && source?.kind === 'frame' && !noVideo"
      class="player"
      :class="{ locked: live === 'compare' }"
      :url="source.url"
      :title="item.title"
      :muted="silent"
      @update:muted="emit('update:muted', $event)"
      @ready="emit('player', item.id, $event)"
      @tick="emit('tick', item.id)"
      @failed="failed"
    />
    <span
      v-if="region"
      class="region"
      :class="{ large: live === 'focus' }"
      :style="{
        left: region.x + '%',
        top: region.y + '%',
        width: region.width + '%',
        height: region.height + '%'
      }"
    />
  </div>
  <button
    v-if="pickable && !excluded"
    type="button"
    class="badge"
    :class="{ empty: !badge && !kept }"
    :aria-label="t('assistant.referenceBoard.select', { title: item.title })"
    :aria-pressed="!!badge"
    @click="emit('toggle')"
  >
    <template v-if="badge">{{ badge }}</template>
    <PhCheck v-else-if="kept" weight="bold" />
  </button>
  <span v-else-if="badge" class="badge">{{ badge }}</span>
  <span v-else-if="excluded" class="badge off"><PhProhibit weight="bold" /></span>
  <span v-if="item.suspectAi" class="clip source">{{
    t('assistant.referenceBoard.suspectAi')
  }}</span>
  <span v-if="item.kind === 'video' && !live" class="clip"><PhPlay weight="fill" />{{ clip }}</span>
</template>

<style scoped>
.media {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  overflow: hidden;
}
img,
video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
}
.blank {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: var(--space-3);
  overflow: hidden;
  text-align: center;
  color: var(--color-text-secondary);
  background: var(--color-bg-surface);
  pointer-events: none;
}
.player {
  position: absolute;
  top: 0;
  left: 0;
  /* 画布会把它放大，先按三倍大小排版再缩回来，画面和播放器按钮才清楚 */
  width: 300%;
  height: 300%;
  max-height: none;
  aspect-ratio: auto;
  transform: scale(calc(1 / 3));
  transform-origin: 0 0;
}
.player.locked {
  pointer-events: none;
}
/* 画布会缩放，--k 把这些标记还原成屏幕上固定的大小 */
.badge,
.clip {
  position: absolute;
  right: calc(var(--space-2) * var(--k));
  display: flex;
  align-items: center;
  justify-content: center;
  transform: scale(var(--k));
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.badge {
  top: calc(var(--space-2) * var(--k));
  min-width: var(--space-6);
  height: var(--space-6);
  padding: 0 var(--space-1);
  border-radius: var(--radius-full);
  background: var(--color-bg-inverse);
  color: var(--color-text-inverse);
  box-shadow: 0 0 0 1px var(--color-border);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  transform-origin: 100% 0;
}
button.badge {
  border: 0;
  cursor: pointer;
  pointer-events: auto;
}
.badge.empty {
  background: var(--color-bg-overlay);
  box-shadow: inset 0 0 0 2px var(--color-text-on-solid);
  opacity: 0;
}
.media:hover ~ .badge.empty,
.badge.empty:hover,
.badge.empty:focus-visible {
  opacity: 1;
}
.badge.off,
.clip {
  background: var(--color-bg-overlay);
  color: var(--color-text-on-solid);
}
.clip {
  bottom: calc(var(--space-2) * var(--k));
  gap: var(--space-1);
  padding: 1px var(--space-2);
  border-radius: var(--radius-xs);
  font-size: var(--font-size-xs);
  transform-origin: 100% 100%;
}
.clip.source {
  right: auto;
  left: calc(var(--space-2) * var(--k));
  transform-origin: 0 100%;
}
.region {
  position: absolute;
  border: calc(2px * var(--k)) solid var(--color-text-on-solid);
  box-shadow: 0 0 0 calc(1px * var(--k)) var(--shadow-color-strong);
  pointer-events: none;
}
.region.large {
  box-shadow: 0 0 0 100vmax var(--shadow-color);
}
</style>
