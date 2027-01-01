<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowClockwise, PhCheckCircle, PhCircle, PhSparkle, PhX } from '@phosphor-icons/vue'
import AppButton from '@renderer/components/AppButton.vue'
import AppSegmented from '@renderer/components/AppSegmented.vue'
import { useReferenceWorkspace } from '@renderer/store/modules/referenceWorkspace'
import { toLocalResourceUrl } from '@renderer/utils/localResource'
import { modelKey, useReferenceGeneration } from '@renderer/store/modules/referenceGeneration'
import { generationIssue, type FrameMode } from '@core/shared/referenceGeneration'
import type { ReferenceKind } from '@core/shared/referenceBoard'

const desk = useReferenceWorkspace()
const generator = useReferenceGeneration()
const state = computed(() => generator.panel)
const { t } = useI18n()
const board = 'assistant.referenceBoard.'
const key = board + 'creator.'
const kinds = ['image', 'video'] as const
const choices = computed(() => generator.models.filter((m) => m.kind === state.value.kind))
const options = computed(() => choices.value.map((m) => ({ label: m.label, value: modelKey(m) })))
const selected = computed(() => {
  const saved = state.value.models[state.value.kind]
  if (saved) return choices.value.find((m) => modelKey(m) === saved)
  return choices.value.find((m) => m.preferred) ?? choices.value[0]
})
const ratios = computed(() => [
  { label: t(key + 'ratio'), value: '' },
  ...(selected.value?.ratios ?? []).map((r) => ({ label: r, value: r }))
])
const modes = computed(() => {
  const result: FrameMode[] = ['reference']
  if (selected.value?.frames) result.push('first')
  if (selected.value?.frames === 2) result.push('pair')
  return result
})
function changeKind(kind: ReferenceKind): void {
  if (state.value.running || kind === state.value.kind) return
  state.value.kind = kind
  changeModel(state.value.models[kind])
}
function changeModel(value: string): void {
  const s = state.value
  s.models[s.kind] = value
  s.ratio = ''
  s.duration = undefined
  s.mode = 'reference'
  s.issue = undefined
  s.reason = undefined
}
const picks = computed(() =>
  (desk.view.retained ?? []).flatMap((pick) => {
    const item = desk.view.items.find((i) => i.id === pick.id)
    if (!item || pick.exclude) return []
    const included = !state.value.omit.includes(item.id)
    const { id, start, end, region } = pick
    const note = [...pick.uses.map((u) => t(board + 'uses.' + u)), pick.note.trim()]
      .filter(Boolean)
      .join(' · ')
    const file =
      item.origin === 'web' ? item.preview : item.kind === 'image' ? item.source : undefined
    const thumbnail =
      file && /^(?:[A-Za-z]:[\\/]|\/[^/])/.test(file) ? toLocalResourceUrl(file) : undefined
    return [
      {
        input: { id, start, end, region },
        item: { ...item, start, end },
        included,
        note,
        thumbnail
      }
    ]
  })
)
const sent = computed(() => picks.value.filter((p) => p.included))
function toggle(id: string): void {
  const s = state.value
  s.omit = s.omit.includes(id) ? s.omit.filter((v) => v !== id) : [...s.omit, id]
}
function description(p: (typeof picks.value)[number]): string {
  if (!p.included) return t(key + (p.note ? 'notes' : 'ignored'))
  if (p.item.kind === 'image') {
    const role =
      state.value.mode === 'reference'
        ? ''
        : t(key + (sent.value.indexOf(p) === 0 ? 'startFrame' : 'endFrame')) + ' · '
    return (
      role + t(key + (p.input.region ? 'crop' : p.item.origin === 'web' ? 'preview' : 'original'))
    )
  }
  if (state.value.kind === 'image') return t(key + 'still', { time: p.item.start ?? 0 })
  if (p.item.start != null || p.item.end != null)
    return t(key + 'clip', { start: p.item.start ?? 0, end: p.item.end ?? t(key + 'end') })
  return t(key + 'whole')
}
const prompt = computed(() => {
  const notes = picks.value.flatMap((p) => {
    if (!p.note) return []
    if (!p.included) return [p.note]
    const kind = state.value.kind === 'image' ? 'image' : p.item.kind
    const list = sent.value.filter((ref) => state.value.kind === 'image' || ref.item.kind === kind)
    return [t(board + 'filters.' + kind) + ' ' + (list.indexOf(p) + 1) + ' · ' + p.note]
  })
  return [state.value.prompt.trim(), desk.view.note?.trim(), ...notes].filter(Boolean).join('\n')
})
const issue = computed(() => {
  if (!selected.value) return
  const s = state.value
  if (desk.view.items.length >= (desk.chat ? 16 : 300)) return 'full'
  if (prompt.value.length > 4000) return 'long'
  if (sent.value.length > 32) return 'count'
  if (!modes.value.includes(s.mode)) return 'frameCount'
  if (
    s.duration != null &&
    (!Number.isInteger(s.duration) ||
      s.duration < (selected.value.minSeconds ?? 1) ||
      s.duration > (selected.value.maxSeconds ?? 60))
  )
    return 'duration'
  return generationIssue(
    selected.value,
    sent.value.map((p) => p.item),
    s.mode
  )
})
function errorMessage(code: string): string {
  const model = selected.value
  return t(key + 'errors.' + code, {
    images: model?.maxImages,
    videos: model?.maxVideos,
    min: model?.minSeconds,
    max: model?.maxSeconds
  })
}
function submit(): void {
  const s = state.value
  const model = selected.value
  if (!model || !prompt.value || issue.value || s.running || generator.loading) return
  void generator.start({
    kind: s.kind,
    providerId: model.providerId,
    modelId: model.modelId,
    mode: s.mode,
    ratio: s.ratio || undefined,
    duration: s.duration ?? undefined,
    prompt: prompt.value,
    refs: sent.value.map((p) => p.input)
  })
}
</script>

<template>
  <section class="creator" :aria-label="t(board + 'generate')">
    <div class="line">
      <AppSegmented
        :model-value="state.kind"
        :options="kinds"
        :aria-label="t(board + 'generate')"
        @update:model-value="changeKind"
      >
        <template #default="{ option }">{{ t(key + option) }}</template>
      </AppSegmented>
      <a-select
        class="models"
        show-search
        option-filter-prop="label"
        :aria-label="t(key + 'model')"
        :placeholder="t(key + 'model')"
        :options="options"
        :value="selected ? modelKey(selected) : undefined"
        :loading="generator.loading"
        :disabled="state.running || generator.loading || !options.length"
        @change="changeModel"
      />
      <AppButton
        variant="text"
        shape="circle"
        :disabled="state.running || generator.loading"
        :aria-label="t(key + 'refresh')"
        :title="t(key + 'refresh')"
        @click="generator.refresh"
        ><PhArrowClockwise
      /></AppButton>
      <a-select
        v-if="ratios.length > 1"
        v-model:value="state.ratio"
        class="ratio"
        :aria-label="t(key + 'ratio')"
        :options="ratios"
        :disabled="state.running"
      />
      <a-input-number
        v-if="state.kind === 'video' && selected"
        v-model:value="state.duration"
        class="seconds"
        :placeholder="t(key + 'duration')"
        :aria-label="t(key + 'duration')"
        :precision="0"
        :min="selected.minSeconds"
        :max="selected.maxSeconds"
        :disabled="state.running"
        :addon-after="t(key + 'sec')"
      />
      <AppButton
        v-if="!state.running"
        variant="text"
        shape="circle"
        :aria-label="t(key + 'close')"
        :title="t(key + 'close')"
        @click="state.open = false"
        ><PhX
      /></AppButton>
    </div>
    <template v-if="!state.running">
      <div v-if="picks.length || state.mode !== 'reference'" class="line">
        <AppSegmented
          v-if="modes.length > 1 || state.mode !== 'reference'"
          v-model="state.mode"
          :options="modes"
          :aria-label="t(key + 'roles')"
        >
          <template #default="{ option }">{{ t(key + option) }}</template>
        </AppSegmented>
        <div class="files line">
          <AppButton
            v-for="p in picks"
            :key="p.input.id"
            size="small"
            :variant="p.included ? 'soft' : 'default'"
            :aria-pressed="p.included"
            :title="[p.item.title, p.note, t(key + 'toggle')].filter(Boolean).join('\n')"
            @click="toggle(p.input.id)"
          >
            <template #icon
              ><PhCheckCircle v-if="p.included" weight="fill" /><PhCircle v-else
            /></template>
            <img v-if="p.thumbnail" :src="p.thumbnail" alt="" loading="lazy" />
            <span class="filename">{{ p.item.title }}</span> · {{ description(p) }}
          </AppButton>
        </div>
      </div>
      <a-textarea
        v-model:value="state.prompt"
        :auto-size="{ minRows: 2, maxRows: 5 }"
        :maxlength="4000"
        :aria-label="t(key + 'prompt')"
        :placeholder="t(key + (state.kind === 'image' ? 'imageHint' : 'videoHint'))"
      />
      <details v-if="prompt !== state.prompt.trim()">
        <summary>{{ t(key + 'fullPrompt') }}</summary>
        <div class="full">{{ prompt }}</div>
      </details>
      <div v-if="state.issue" role="alert">{{ errorMessage(state.issue) }} {{ state.reason }}</div>
      <div v-if="state.retryId" class="line">
        <span>{{ t(key + 'recovery') }}</span
        ><AppButton variant="soft" @click="generator.start()">{{ t(key + 'resume') }}</AppButton>
      </div>
      <div class="line">
        <small v-if="!selected && !generator.loading" role="alert">{{
          t(key + (generator.unavailable ? 'unavailable' : options.length ? 'reselect' : 'empty'))
        }}</small>
        <small v-else-if="issue" role="alert">{{ errorMessage(issue) }}</small>
        <small v-else>{{ t(key + 'cost', { count: sent.length }) }}</small>
        <AppButton
          class="submit"
          variant="primary"
          :disabled="generator.loading || !selected || !!issue || !prompt"
          @click="submit"
        >
          <template #icon><PhSparkle /></template
          >{{ t(board + (state.kind === 'image' ? 'generateImage' : 'generateVideo')) }}
        </AppButton>
      </div>
    </template>
    <div v-else class="line">
      <span role="status">{{ state.progress || t(key + 'running') }}</span>
      <AppButton
        class="submit"
        :loading="state.stopping"
        :disabled="state.stopping"
        @click="generator.stop"
        >{{ t(key + 'stop') }}</AppButton
      >
    </div>
  </section>
</template>

<style scoped>
.creator {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-3);
  padding: var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-bg-surface);
  overflow-wrap: anywhere;
}
.line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.models {
  min-width: min(100%, 12rem);
  flex: 1;
}
.ratio {
  width: 8rem;
}
.seconds {
  width: 9rem;
}
.files {
  max-height: 7rem;
  overflow: auto;
}
.files :deep(.app-button__label) {
  display: flex;
  align-items: center;
  gap: var(--space-1);
}
.files img {
  width: var(--space-5);
  height: var(--space-5);
  border-radius: var(--radius-xs);
  object-fit: cover;
}
.filename {
  max-width: 10rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.submit {
  margin-inline-start: auto;
}
small,
details,
[role='status'] {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}
summary {
  cursor: pointer;
}
.full {
  white-space: pre-wrap;
  max-height: 9rem;
  overflow: auto;
}
[role='alert'] {
  color: var(--color-danger-text);
  font-size: var(--font-size-sm);
}
</style>
