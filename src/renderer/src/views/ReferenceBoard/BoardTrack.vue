<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'

/** 放大看视频时，图下面那条选片段的轨道 */
const props = defineProps<{
  duration: number
  start: number
  end: number
  now: number
  locked?: boolean
}>()
const emit = defineEmits<{
  seek: [seconds: number]
  /** first：一次拖动的第一下，整次拖动只算一步撤销 */
  trim: [field: 'start' | 'end', seconds: number, first: boolean]
}>()
const { t } = useI18n()
const key = 'assistant.referenceBoard.'
const bar = ref<HTMLElement>()
const handle = ref<'start' | 'end' | 'seek'>()
const handles = ['start', 'end'] as const
let first = false

const percent = (seconds: number): string => (seconds / (props.duration || 1)) * 100 + '%'
function trim(field: 'start' | 'end', seconds: number): void {
  const begin = first
  first = false
  const value = Math.round(seconds * 10) / 10
  const gap = Math.min(0.5, props.duration / 2)
  emit(
    'trim',
    field,
    field === 'start'
      ? Math.max(0, Math.min(value, props.end - gap))
      : Math.min(props.duration, Math.max(value, props.start + gap)),
    begin
  )
}
function drag(event: PointerEvent): void {
  const el = bar.value
  if (!el) return
  if (event.type === 'pointerdown') {
    if (event.button) return
    el.setPointerCapture(event.pointerId)
    const grabbed = (event.target as HTMLElement).closest<HTMLElement>('[data-handle]')?.dataset
      .handle as 'start' | 'end' | undefined
    handle.value = (!props.locked && grabbed) || 'seek'
    first = true
  }
  if (!handle.value) return
  const box = el.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width))
  if (handle.value === 'seek') emit('seek', ratio * props.duration)
  else trim(handle.value, ratio * props.duration)
  if (event.type !== 'pointermove' && event.type !== 'pointerdown') handle.value = undefined
}
function nudge(event: KeyboardEvent, field: 'start' | 'end'): void {
  const step = { ArrowLeft: -0.1, ArrowRight: 0.1 }[event.key]
  if (!step || props.locked) return
  event.preventDefault()
  event.stopPropagation()
  first = !event.repeat
  trim(field, props[field] + step)
}
</script>

<template>
  <div
    ref="bar"
    class="track"
    @pointerdown.stop="drag"
    @pointermove="drag"
    @pointerup="drag"
    @pointercancel="drag"
  >
    <div class="range" :style="{ left: percent(start), width: percent(end - start) }" />
    <div
      v-for="field in handles"
      :key="field"
      class="handle"
      :class="field"
      :data-handle="field"
      role="slider"
      tabindex="0"
      :aria-label="t(key + (field === 'start' ? 'clipStart' : 'clipEnd'))"
      :aria-valuenow="props[field]"
      aria-valuemin="0"
      :aria-valuemax="duration"
      :style="{ left: percent(props[field]) }"
      @keydown="nudge($event, field)"
    >
      <em>{{ props[field].toFixed(1) }}</em>
    </div>
    <div class="head" :style="{ left: percent(now) }" />
  </div>
</template>

<style scoped>
.track {
  position: absolute;
  height: var(--space-8);
  cursor: pointer;
  touch-action: none;
}
.track::before {
  content: '';
  position: absolute;
  inset: var(--space-3) 0;
  border-radius: var(--radius-xs);
  background: var(--color-bg-surface-hover);
}
.range {
  position: absolute;
  inset-block: var(--space-1);
  border: 2px solid var(--color-text-primary);
  border-radius: var(--radius-xs);
  background: color-mix(in srgb, var(--color-text-primary) 14%, transparent);
}
.handle {
  position: absolute;
  inset-block: var(--space-1);
  width: var(--space-3);
  background: var(--color-text-primary);
  cursor: ew-resize;
}
.handle.start {
  border-radius: var(--radius-xs) 0 0 var(--radius-xs);
}
.handle.end {
  border-radius: 0 var(--radius-xs) var(--radius-xs) 0;
  transform: translateX(-100%);
}
.handle em {
  position: absolute;
  bottom: calc(100% + var(--space-1));
  left: 0;
  padding: 1px var(--space-2);
  border-radius: var(--radius-xs);
  background: var(--color-bg-overlay);
  color: var(--color-text-on-solid);
  font-size: var(--font-size-xs);
  font-style: normal;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
}
.handle.end em {
  left: auto;
  right: 0;
}
.head {
  position: absolute;
  inset-block: 0;
  width: 2px;
  background: var(--color-danger-text);
  pointer-events: none;
}
</style>
