<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowLeft, PhCaretDown, PhPencilSimple, PhPlus, PhTrash } from '@phosphor-icons/vue'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import { REFERENCE_BOARDS_MAX, type ReferenceBoard } from '@core/shared/referenceBoard'
import AppButton from '@renderer/components/AppButton.vue'
import AppDropdown from '@renderer/components/AppDropdown.vue'
import { useReferenceGather } from '@renderer/store/modules/referenceGather'
import { useReferenceWorkspace } from '@renderer/store/modules/referenceWorkspace'
import { pictureOf } from './media'

/** 左上角：当前是哪一块，点开换一块 */
const props = defineProps<{ pending: { sid: string; q: AgentQuestionItem }[] }>()
const emit = defineEmits<{ back: []; removed: [title: string, undo: () => boolean] }>()
const { t } = useI18n()
const key = 'assistant.referenceBoard.'
const desk = useReferenceWorkspace()
const gather = useReferenceGather()
const open = ref(false)
const renaming = ref(false)
const input = ref<{ focus: () => void; select: () => void }>()

function cover(board: ReferenceBoard): string | undefined {
  for (const item of board.items) {
    const url = pictureOf(item)
    if (url) return `url("${url}")`
  }
  return undefined
}
const nameOf = (board: ReferenceBoard): string => board.title || t(key + 'untitled')
async function rename(id?: string): Promise<void> {
  if (id) desk.select(id)
  open.value = false
  renaming.value = true
  await nextTick()
  input.value?.focus()
  input.value?.select()
}
function create(): void {
  desk.create()
  void rename()
}
function remove(id: string): void {
  const board = desk.workspace.boards.find((b) => b.id === id)
  const title = board ? nameOf(board) : ''
  gather.stop(id)
  const undo = desk.drop(id)
  if (undo) emit('removed', title, undo)
}
const waiting = (): boolean =>
  props.pending.some(({ q }) => q.toolCallId !== desk.chat?.question.toolCallId)
</script>

<template>
  <div class="boards">
    <AppButton
      v-if="desk.chat"
      variant="soft"
      :aria-label="t(key + 'chat')"
      :title="t(key + 'chat')"
      @click="emit('back')"
    >
      <template #icon><PhArrowLeft /></template>
    </AppButton>
    <a-input
      v-if="renaming"
      ref="input"
      v-model:value="desk.active.title"
      class="rename"
      :maxlength="120"
      :placeholder="t(key + 'untitled')"
      :aria-label="t(key + 'title')"
      @press-enter="renaming = false"
      @keydown.esc.stop="renaming = false"
      @blur="renaming = false"
    />
    <AppDropdown v-else v-model:open="open">
      <AppButton variant="soft" class="current">
        {{ nameOf(desk.view) }}
        <i v-if="waiting()" class="dot" :title="t(key + 'pending')" />
        <PhCaretDown />
      </AppButton>
      <template #overlay>
        <div class="list">
          <button
            v-for="{ sid, q } in pending"
            :key="q.toolCallId"
            type="button"
            class="row"
            :class="{ on: desk.key === q.toolCallId }"
            @click="desk.openQuestion(q, sid)"
          >
            <span
              class="cover"
              :style="{ backgroundImage: cover(q.questions[0].referenceBoard!) }"
            />
            <span class="name">{{ nameOf(q.questions[0].referenceBoard!) }}</span>
            <span class="tag">{{ t(key + 'pending') }}</span>
          </button>
          <div
            v-for="board in desk.workspace.boards"
            :key="board.id"
            class="row"
            :class="{ on: desk.key === board.id }"
            role="button"
            tabindex="0"
            @click="desk.select(board.id)"
            @keydown.enter.self="(desk.select(board.id), (open = false))"
          >
            <span class="cover" :style="{ backgroundImage: cover(board) }" />
            <span class="name">{{ nameOf(board) }}</span>
            <span class="count">{{ board.items.length }}</span>
            <span class="actions">
              <AppButton
                variant="text"
                size="small"
                :aria-label="t(key + 'rename')"
                :title="t(key + 'rename')"
                @click.stop="rename(board.id)"
                ><template #icon><PhPencilSimple /></template
              ></AppButton>
              <AppButton
                variant="text"
                size="small"
                :aria-label="t(key + 'removeBoard')"
                :title="t(key + 'removeBoard')"
                @click.stop="remove(board.id)"
                ><template #icon><PhTrash /></template
              ></AppButton>
            </span>
          </div>
          <button
            type="button"
            class="row new"
            :disabled="desk.workspace.boards.length >= REFERENCE_BOARDS_MAX"
            @click="create"
          >
            <PhPlus />{{ t(key + 'new') }}
          </button>
        </div>
      </template>
    </AppDropdown>
  </div>
</template>

<style scoped>
.boards {
  position: absolute;
  top: var(--space-3);
  left: var(--space-4);
  display: flex;
  gap: var(--space-2);
}
.current {
  font-weight: var(--font-weight-semibold);
}
.current :deep(.app-button__label) {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  max-width: 16rem;
  overflow: hidden;
}
.dot {
  flex-shrink: 0;
  width: var(--space-2);
  height: var(--space-2);
  border-radius: var(--radius-full);
  background: var(--color-warning-solid);
}
.rename {
  width: 15rem;
}
.list {
  width: 19rem;
  max-height: min(28rem, 70vh);
  overflow: auto;
  padding: var(--space-1);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-xl);
  background: var(--color-bg-raised);
  box-shadow: var(--shadow-menu);
}
.row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-height: var(--space-9);
  padding: var(--space-1) var(--space-2);
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--color-text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.row:hover,
.row.on,
.row:focus-visible {
  background: var(--color-bg-surface-hover);
}
.row:disabled {
  color: var(--color-text-disabled);
  cursor: default;
}
.new {
  margin-top: var(--space-1);
  padding-left: var(--space-3);
}
.cover {
  flex-shrink: 0;
  width: var(--space-10);
  height: var(--space-8);
  border-radius: var(--radius-xs);
  background: var(--color-bg-page) center / cover;
}
.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.count {
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}
.actions {
  display: none;
}
.row:hover .actions,
.row:focus-within .actions {
  display: flex;
}
.row:hover .count,
.row:focus-within .count {
  display: none;
}
.tag {
  padding: 1px var(--space-2);
  border-radius: var(--radius-full);
  background: var(--color-warning-bg);
  color: var(--color-warning-text);
  font-size: var(--font-size-xs);
}
</style>
