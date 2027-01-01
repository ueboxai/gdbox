<template>
  <aside
    ref="panelRef"
    class="activity-panel"
    :class="{ floating }"
    :style="!floating && width !== undefined ? { width: `${width}px` } : undefined"
    :aria-label="t('activityPanel.toggle')"
  >
    <div
      v-if="!floating"
      class="panel-resizer"
      :class="{ 'is-dragging': dragging }"
      role="separator"
      aria-orientation="vertical"
      :aria-label="t('activityPanel.resize')"
      :aria-valuemin="minWidth"
      :aria-valuemax="maxWidth"
      :aria-valuenow="width"
      tabindex="0"
      @pointerdown="start"
      @keydown="keydown"
      @dblclick="reset"
    />
    <div class="panel-scroll">
      <section class="activity-block">
        <div class="block-head">
          <span class="block-title">{{ t('activityPanel.project.title') }}</span>
        </div>
        <SessionProjectChip
          variant="row"
          :chat-sid="chatSid"
          :pending-project-name="pendingProjectName"
          placement="bottom"
        />
      </section>

      <PlanBlock :plan="activity.plan" :live="running && activity.planIsLatest" />

      <ContextBlock
        :key="chatSid"
        :chat-sid="chatSid"
        :running="running"
        :freshable="freshable"
        :empty="empty"
        @side-question="emit('side-question')"
        @fresh-context="emit('fresh-context')"
      />

      <SessionTailBlocks :key="`results-${chatSid}`" :activity="activity" :running="running" />
    </div>
  </aside>
</template>

<script setup lang="ts">
/**
 * 对话页的活动面板：这条对话的状态放在一列里。
 *
 * 计划下方固定放上下文摘要，改动和产出再多也不会把用量挤到后面。空块自己隐藏。
 * 固定成一列还是悬浮由外面（Welcome）按宽度定；固定时左边线可以拖。
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ChatMessage } from '@renderer/store/modules/chatMessages'
import { collectSessionActivity } from '../../composables/sessionActivity'
import {
  ACTIVITY_PANEL_MIN_WIDTH,
  ACTIVITY_PANEL_WIDTH,
  CHAT_MIN_WIDTH
} from '../../composables/useActivityLayout'
import { usePaneResize } from '../../composables/usePaneResize'
import SessionProjectChip from '../SessionProjectChip.vue'
import ContextBlock from './ContextBlock.vue'
import PlanBlock from './PlanBlock.vue'
import SessionTailBlocks from './SessionTailBlocks.vue'

const props = defineProps<{
  chatSid?: string
  pendingProjectName?: string
  /** 这条对话的消息：计划、改动、产出从这里汇总 */
  messages?: ChatMessage[]
  running?: boolean
  freshable?: boolean
  empty?: boolean
  /** 放不下时浮在聊天区右侧 */
  floating?: boolean
  /** 右侧内嵌页面占掉的宽度，算最宽能拖到多少时要扣掉 */
  embeddedWidth?: number
}>()

const emit = defineEmits<{
  (e: 'side-question'): void
  (e: 'fresh-context'): void
  (e: 'resizing', value: boolean): void
}>()

const { t } = useI18n()

const panelRef = ref<HTMLElement | null>(null)
const { width, minWidth, maxWidth, dragging, start, reset, keydown } = usePaneResize(
  'activity',
  panelRef,
  computed(() => !props.floating),
  (available) => ({
    min: ACTIVITY_PANEL_MIN_WIDTH,
    max: Math.max(ACTIVITY_PANEL_WIDTH, available - (props.embeddedWidth ?? 0) - CHAT_MIN_WIDTH),
    fallback: ACTIVITY_PANEL_WIDTH
  })
)
watch(dragging, (value) => emit('resizing', value), { flush: 'sync' })

const activity = computed(() => collectSessionActivity(props.messages ?? []))
</script>

<style scoped lang="less">
.activity-panel {
  position: relative;
  display: flex;
  flex: none;
  flex-direction: column;
  width: 300px;
  height: 100%;
  border-left: 1px solid var(--color-border-subtle);
  background: var(--color-bg-surface);
  color: var(--color-text-primary);

  // 放不下时：贴在聊天区右边的浮框，聊天区和右侧内嵌页面都不让宽度
  &.floating {
    position: absolute;
    z-index: 20;
    top: 52px;
    height: auto;
    overflow: hidden;
    // 底下留出输入框那一截：浮框盖住发送按钮和模型选择，这一轮就没法发了
    max-height: calc(100% - 210px);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-xl);
    background: var(--color-bg-raised);
    box-shadow: var(--shadow-menu);
  }
}

.panel-scroll {
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
}

// 放在面板里侧：伸到外面会盖住聊天区的滚动条
.panel-resizer {
  position: absolute;
  z-index: 1;
  inset-block: 0;
  left: 0;
  width: var(--space-2);
  cursor: col-resize;
  touch-action: none;
  user-select: none;

  &:hover,
  &:focus-visible,
  &.is-dragging {
    border-left: var(--space-1) solid var(--color-border-strong);
    outline: none;
  }
}

:deep(.activity-block) {
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--color-separator);

  &:last-child {
    border-bottom: none;
  }
}

:deep(.block-head) {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: var(--space-2);
}

:deep(.block-meta) {
  font-size: var(--font-size-sm);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-secondary);
}

:deep(.block-title) {
  font-size: var(--font-size-base);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
}
</style>
