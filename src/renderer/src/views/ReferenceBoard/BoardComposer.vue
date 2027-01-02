<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhColumns, PhCube, PhFolderOpen, PhGlobe, PhPlus, PhX } from '@phosphor-icons/vue'
import type {
  ReferenceAction,
  ReferenceCandidate,
  ReferenceKind,
  ReferenceUse
} from '@core/shared/referenceBoard'
import { generationIssue, type FrameMode } from '@core/shared/referenceGeneration'
import { referenceMedia } from '@core/shared/referencePlayback'
import AppButton from '@renderer/components/AppButton.vue'
import AppDropdown from '@renderer/components/AppDropdown.vue'
import AppMenu from '@renderer/components/AppMenu.vue'
import AppMenuItem from '@renderer/components/AppMenuItem.vue'
import AppSegmented from '@renderer/components/AppSegmented.vue'
import {
  modelKey,
  useReferenceGeneration,
  type GenerationInput
} from '@renderer/store/modules/referenceGeneration'
import { isAddress, pictureOf, playerOf, withScheme } from './media'
import { generationPrompt, sendable, type Picked } from './referencePrompt'

export type BoardMode = 'find' | 'image' | 'video' | 'agent'

const props = defineProps<{
  picked: Picked[]
  tags: string[]
  chat: boolean
  finding: boolean
  gathering: boolean
  full: boolean
}>()
const text = defineModel<string>('text', { required: true })
const mode = defineModel<BoardMode>('mode', { required: true })
const emit = defineEmits<{
  find: [query: string, kind: ReferenceKind]
  similar: []
  gather: [goal: string]
  ungather: []
  link: [url: string]
  generate: [input: GenerationInput, ratio?: number]
  decide: [action: ReferenceAction]
  agent: []
  models: []
  web: []
  assets: []
  files: [files: FileList]
  compare: []
  unpick: [id: string]
  hover: [id?: string]
  move: [from: number, to: number]
  recall: []
}>()

const { t } = useI18n()
const key = 'assistant.referenceBoard.'
const generation = useReferenceGeneration()
const root = ref<HTMLElement>()
const file = ref<HTMLInputElement>()
const findKind = ref<ReferenceKind>('image')
const kinds = ['image', 'video'] as const
const modes = ['find', 'image', 'video', 'agent'] as const
const dragging = ref(-1)
/** 对话里的要求发过去时还要补编号，主进程收得更宽，见 REFERENCE_NOTE_MAX */
const limit = computed(() => (props.chat ? 1000 : 4000))

const making = computed(() =>
  mode.value === 'image' || mode.value === 'video' ? mode.value : undefined
)
const settings = computed(() => generation.settings[making.value ?? 'image'])
const choices = computed(() => generation.models.filter((m) => m.kind === making.value))
const model = computed(
  () =>
    choices.value.find((m) => modelKey(m) === settings.value.model) ??
    choices.value.find((m) => m.preferred) ??
    choices.value[0]
)
const modelOptions = computed(() =>
  // 展开时带服务商名，选好后只显示模型名
  choices.value.map((m) => ({ label: m.label, name: m.modelId, value: modelKey(m) }))
)
const ratioOptions = computed(() => [
  { label: t(key + 'creator.ratio'), value: '' },
  ...(model.value?.ratios ?? []).map((value) => ({ label: value, value }))
])
const frameOptions = computed(() => {
  const frames: FrameMode[] = ['reference']
  if (model.value?.frames) frames.push('first')
  if (model.value?.frames === 2) frames.push('pair')
  return frames.map((value) => ({ label: t(key + 'creator.' + value), value }))
})
watch(
  making,
  (kind) => {
    if (kind) void generation.refresh()
  },
  { immediate: true }
)
// 换了模型，它不支持的比例和时长不能跟着留下
watch(model, (next) => {
  if (!next) return
  const s = settings.value
  if (s.ratio && !next.ratios.includes(s.ratio)) s.ratio = ''
  if (!frameOptions.value.some((o) => o.value === s.frame)) s.frame = 'reference'
  if (
    s.duration != null &&
    (s.duration < (next.minSeconds ?? 1) || s.duration > (next.maxSeconds ?? 60))
  )
    s.duration = undefined
})

const draft = computed(() =>
  generationPrompt(
    text.value,
    props.picked,
    making.value ?? 'image',
    (kind, n) => t(key + 'tag.' + kind, { n }),
    (use: ReferenceUse) => t(key + 'uses.' + use)
  )
)
const issue = computed(() => {
  if (!making.value || !model.value) return
  const { duration, frame } = settings.value
  const { minSeconds = 1, maxSeconds = 60 } = model.value
  const { prompt, sent } = draft.value
  let code: string | undefined
  if (props.full) code = 'full'
  else if (prompt.length > 4000) code = 'long'
  else if (sent.length > 32) code = 'count'
  else if (
    duration != null &&
    (!Number.isInteger(duration) || duration < minSeconds || duration > maxSeconds)
  )
    code = 'duration'
  else
    code = generationIssue(
      model.value,
      sent.map(({ item, pick }) => ({ ...item, start: pick.start, end: pick.end })),
      making.value === 'video' ? frame : 'reference'
    )
  // 首帧还没选图时按钮本来就点不了，不用先报错
  if (code === 'frameCount' && !props.picked.length) return
  return (
    code &&
    t(key + 'creator.errors.' + code, {
      images: model.value.maxImages,
      videos: model.value.maxVideos,
      min: minSeconds,
      max: maxSeconds
    })
  )
})

const typed = computed(() => text.value.trim())
const link = computed(() =>
  mode.value === 'find' && !props.chat && isAddress(typed.value) ? typed.value : ''
)
/** 视频页直接收进来，别的网页打开让人自己挑 */
const video = computed(
  () =>
    !!link.value &&
    !!referenceMedia({ origin: 'web', kind: 'video', source: withScheme(link.value) })
)
const similar = computed(() => mode.value === 'find' && !typed.value && props.picked.length > 0)
const gatherable = computed(
  () =>
    mode.value === 'find' &&
    !props.chat &&
    !link.value &&
    (props.gathering || similar.value || findKind.value === 'image')
)
function gather(): void {
  if (props.gathering) {
    emit('ungather')
    return
  }
  emit('gather', typed.value)
  area()?.select()
}
const verb = computed(() => {
  if (making.value) return 'make'
  if (mode.value === 'agent') return props.chat ? 'confirm' : 'send'
  if (link.value) return video.value ? 'add' : 'open'
  if (props.chat) return props.picked.length ? 'similar' : 'replace'
  return similar.value ? 'similar' : 'find'
})
const ready = computed(() => {
  if (making.value) {
    if (!model.value || issue.value || !draft.value.prompt) return false
    const { frame } = settings.value
    return making.value === 'image' || frame === 'reference' || props.picked.length > 0
  }
  if (mode.value === 'agent') return props.picked.length > 0
  return props.chat || !!typed.value || similar.value
})
const placeholder = computed(() => {
  if (making.value === 'image') return t(key + (props.picked.length ? 'ask.edit' : 'ask.image'))
  if (making.value) return t(key + 'ask.video')
  if (mode.value === 'agent') return t(key + (props.chat ? 'ask.more' : 'ask.agent'))
  return t(key + (props.chat ? 'ask.more' : 'ask.find'))
})

function role(index: number): string {
  if (making.value !== 'video' || settings.value.frame === 'reference') return ''
  if (index === 0) return t(key + 'creator.startFrame')
  return index === 1 && settings.value.frame === 'pair' ? t(key + 'creator.endFrame') : ''
}
function note({ item, pick }: Picked): string {
  if (making.value && !sendable({ item, pick }, making.value)) return t(key + 'creator.notes')
  return pick.uses.map((use) => t(key + 'uses.' + use)).join(' ')
}
function crop({ pick }: Picked): Record<string, string> {
  const r = pick.region
  return r
    ? {
        objectViewBox: `inset(${r.y}% ${100 - r.x - r.width}% ${100 - r.y - r.height}% ${r.x}%)`
      }
    : {}
}
const thumbnail = (item: ReferenceCandidate): string | undefined => pictureOf(item)
/** 本机视频没有封面，用它自己的第一帧 */
const footage = (item: ReferenceCandidate): string | undefined =>
  item.origin === 'web' ? undefined : playerOf(item)?.url

function send(): void {
  if (!ready.value) return
  if (making.value && model.value) {
    const { ratio, duration, frame } = settings.value
    const [w, h] = ratio.split(':').map(Number)
    emit(
      'generate',
      {
        kind: making.value,
        providerId: model.value.providerId,
        modelId: model.value.modelId,
        mode: making.value === 'video' ? frame : 'reference',
        ratio: ratio || undefined,
        duration: making.value === 'video' ? (duration ?? undefined) : undefined,
        prompt: draft.value.prompt,
        refs: draft.value.sent.map(({ pick: { id, start, end, region } }) => ({
          id,
          start,
          end,
          region
        }))
      },
      w && h ? w / h : undefined
    )
  } else if (mode.value === 'agent') {
    if (props.chat) emit('decide', 'confirm')
    else emit('agent')
  } else if (link.value) emit('link', link.value)
  else if (props.chat) emit('decide', props.picked.length ? 'similar' : 'replace')
  else if (similar.value) emit('similar')
  else {
    emit('find', typed.value, findKind.value)
    area()?.select()
  }
}

function area(): HTMLTextAreaElement | null {
  return root.value?.querySelector('textarea') ?? null
}
function focus(): void {
  area()?.focus({ preventScroll: true })
}
/** 点图块，把「图1」插到光标处 */
function mention(tag: string): void {
  const el = area()
  if (!el) return
  const start = el.selectionStart
  text.value = text.value.slice(0, start) + tag + text.value.slice(el.selectionEnd)
  void nextTick(() => {
    el.focus()
    el.setSelectionRange(start + tag.length, start + tag.length)
  })
}
function onKey(event: KeyboardEvent): void {
  if (event.isComposing) return
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    send()
  } else if (!text.value && event.key === 'Backspace' && props.picked.length) {
    emit('unpick', props.picked.at(-1)!.pick.id)
  } else if (!text.value && event.key === 'ArrowUp') {
    event.preventDefault()
    emit('recall')
  }
}
function drop(index: number): void {
  if (dragging.value >= 0 && dragging.value !== index) emit('move', dragging.value, index)
  dragging.value = -1
}
function choose(): void {
  const files = file.value?.files
  if (files?.length) emit('files', files)
  if (file.value) file.value.value = ''
}
function pickFiles(): void {
  file.value?.click()
}
defineExpose({ focus, pickFiles })
</script>

<template>
  <form ref="root" class="composer" @submit.prevent="send">
    <div v-if="picked.length" class="chips">
      <button
        v-for="(entry, index) in picked"
        :key="entry.pick.id"
        type="button"
        class="chip"
        draggable="true"
        :title="entry.item.title"
        @dragstart="dragging = index"
        @dragend="dragging = -1"
        @dragover.prevent
        @drop.prevent.stop="drop(index)"
        @click="mention(tags[index])"
        @mouseenter="emit('hover', entry.pick.id)"
        @mouseleave="emit('hover')"
      >
        <img
          v-if="thumbnail(entry.item)"
          :src="thumbnail(entry.item)"
          :style="crop(entry)"
          alt=""
          draggable="false"
        />
        <video
          v-else-if="footage(entry.item)"
          :src="footage(entry.item)"
          muted
          preload="metadata"
        />
        <b>{{ role(index) || tags[index] }}</b>
        <span v-if="note(entry)" class="note">{{ note(entry) }}</span>
        <span
          class="remove"
          role="button"
          :aria-label="t(key + 'unpick', { tag: tags[index] })"
          @click.stop="emit('unpick', entry.pick.id)"
          ><PhX weight="bold"
        /></span>
      </button>
      <AppButton v-if="picked.length > 1" variant="text" size="small" @click="emit('compare')">
        <template #icon><PhColumns /></template>{{ t(key + 'compare') }}
      </AppButton>
    </div>
    <a-textarea
      v-model:value="text"
      :auto-size="{ minRows: 1, maxRows: 6 }"
      :bordered="false"
      :maxlength="limit"
      :placeholder="placeholder"
      :aria-label="placeholder"
      @keydown="onKey"
    />
    <div v-if="issue" class="issue" role="alert">{{ issue }}</div>
    <div class="tools">
      <div class="options">
        <template v-if="!chat">
          <AppDropdown placement="topLeft">
            <AppButton
              variant="text"
              size="small"
              :aria-label="t(key + 'add')"
              :title="t(key + 'add')"
            >
              <template #icon><PhPlus /></template>
            </AppButton>
            <template #overlay>
              <AppMenu>
                <AppMenuItem @click="emit('web')">
                  <template #icon><PhGlobe /></template>{{ t(key + 'web') }}
                </AppMenuItem>
                <AppMenuItem @click="emit('assets')">
                  <template #icon><PhCube /></template>{{ t(key + 'assets') }}
                </AppMenuItem>
                <AppMenuItem @click="pickFiles">
                  <template #icon><PhFolderOpen /></template>{{ t(key + 'files') }}
                </AppMenuItem>
              </AppMenu>
            </template>
          </AppDropdown>
          <input ref="file" type="file" hidden multiple accept="image/*,video/*" @change="choose" />
        </template>
        <AppSegmented v-model="mode" :options="modes" :aria-label="t(key + 'mode.label')">
          <template #default="{ option }">{{
            t(key + 'mode.' + (option === 'agent' && chat ? 'choose' : option))
          }}</template>
        </AppSegmented>
        <template v-if="making">
          <a-select
            v-if="modelOptions.length"
            class="model"
            size="small"
            :bordered="false"
            show-search
            option-filter-prop="label"
            option-label-prop="name"
            placement="topLeft"
            :dropdown-match-select-width="false"
            :aria-label="t(key + 'creator.model')"
            :options="modelOptions"
            :value="model && modelKey(model)"
            @change="settings.model = $event"
          />
          <AppButton
            v-else-if="!generation.loading"
            variant="soft"
            size="small"
            @click="generation.unavailable ? generation.refresh() : emit('models')"
            >{{ t(key + (generation.unavailable ? 'retry' : 'setModels')) }}</AppButton
          >
          <a-select
            v-if="ratioOptions.length > 1"
            v-model:value="settings.ratio"
            size="small"
            :bordered="false"
            placement="topLeft"
            :dropdown-match-select-width="false"
            :aria-label="t(key + 'creator.ratio')"
            :options="ratioOptions"
          />
          <template v-if="making === 'video' && model">
            <a-select
              v-if="frameOptions.length > 1"
              v-model:value="settings.frame"
              size="small"
              :bordered="false"
              placement="topLeft"
              :dropdown-match-select-width="false"
              :aria-label="t(key + 'creator.roles')"
              :options="frameOptions"
            />
            <a-input-number
              v-model:value="settings.duration"
              class="seconds"
              size="small"
              :controls="false"
              :bordered="false"
              :precision="0"
              :min="model.minSeconds"
              :max="model.maxSeconds"
              :placeholder="t(key + 'creator.duration')"
              :aria-label="t(key + 'creator.duration')"
              :formatter="
                (value: number | string) => (value === '' ? '' : value + t(key + 'creator.sec'))
              "
              :parser="(value: string) => value.replace(/\D/g, '')"
            />
          </template>
        </template>
        <a-select
          v-else-if="mode === 'find' && !chat && !similar && !link"
          v-model:value="findKind"
          size="small"
          :bordered="false"
          placement="topLeft"
          :dropdown-match-select-width="false"
          :aria-label="t(key + 'filter')"
          :options="kinds.map((value) => ({ label: t(key + 'filters.' + value), value }))"
        />
      </div>
      <AppButton v-if="chat" variant="text" size="small" @click="emit('decide', 'stop')">{{
        t(key + 'stop')
      }}</AppButton>
      <AppButton
        v-if="gatherable"
        variant="soft"
        shape="round"
        :disabled="!gathering && (!ready || full)"
        @click="gather"
        >{{ t(key + 'gather.' + (gathering ? 'stop' : 'start')) }}</AppButton
      >
      <AppButton
        variant="primary"
        shape="round"
        html-type="submit"
        :disabled="!ready"
        :loading="finding && mode === 'find'"
        >{{ t(key + 'verb.' + verb) }}</AppButton
      >
    </div>
  </form>
</template>

<style scoped>
.composer {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-xl);
  background: var(--color-bg-raised);
  box-shadow: var(--shadow-menu);
}
.chips,
.tools,
.options {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.chips,
.options {
  flex-wrap: wrap;
}
.chips {
  max-height: 6rem;
  overflow: auto;
}
.chip {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: var(--space-9);
  padding: var(--space-1) var(--space-1) var(--space-1) var(--space-1);
  border: 0;
  border-radius: var(--radius-md);
  background: var(--color-bg-surface-hover);
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
  cursor: pointer;
}
.chip:hover {
  background: var(--color-bg-soft-hover);
}
.chip img,
.chip video {
  width: var(--space-8);
  height: var(--space-8);
  border-radius: var(--radius-sm);
  object-fit: cover;
}
.chip b {
  font-weight: var(--font-weight-semibold);
}
.chip .note {
  max-width: 12rem;
  overflow: hidden;
  color: var(--color-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.remove {
  display: grid;
  place-items: center;
  width: var(--space-5);
  height: var(--space-5);
  border-radius: var(--radius-full);
  color: var(--color-text-muted);
}
.remove:hover {
  background: var(--color-bg-inverse);
  color: var(--color-text-inverse);
}
.composer :deep(textarea) {
  padding-inline: var(--space-1);
  resize: none;
}
.tools {
  align-items: flex-end;
}
.options {
  flex: 1;
  gap: var(--space-1);
  min-width: 0;
}
.options > :deep(.app-segmented) {
  flex-shrink: 0;
}
.options :deep(.app-segmented__item) {
  min-width: 0;
  padding-inline: var(--space-3);
}
.model {
  max-width: 8.5rem;
}
.seconds {
  width: 4rem;
}
.issue {
  padding-inline: var(--space-1);
  color: var(--color-danger-text);
  font-size: var(--font-size-sm);
}
</style>
