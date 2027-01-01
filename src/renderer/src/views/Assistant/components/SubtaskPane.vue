<template>
  <!-- 右侧面板的一个页签：一路子任务从头到尾做了什么，样子和主对话一致 -->
  <article class="subtask-pane">
    <header class="subtask-head">
      <h3 class="subtask-title">
        {{ lane.title || t('assistant.agentProcess.subtask.untitled') }}
      </h3>
      <span class="subtask-meta">{{ meta }}</span>
    </header>
    <div ref="bodyRef" class="subtask-body" @scroll.passive="trackBottom">
      <details v-if="lane.prompt" class="subtask-brief">
        <summary>{{ t('assistant.agentProcess.subtask.brief') }}</summary>
        <pre>{{ lane.prompt }}</pre>
      </details>
      <template v-for="block in blocks" :key="block.key">
        <AgentStepGroup v-if="block.kind === 'steps'" :parts="block.parts" flat />
        <MarkdownRenderer v-else-if="block.kind === 'text'" :content="block.text" />
      </template>
      <p v-if="blocks.length === 0 && running" class="subtask-note">
        {{ t('assistant.agentProcess.subtask.noSteps') }}
      </p>
      <p v-if="lane.status === 'failed' && lane.summary" class="subtask-note is-failed">
        {{ lane.summary }}
      </p>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { groupTimelineSteps, splitAgentTimeline } from '../composables/agentTimeline'
import { formatTokenCount } from '../composables/tokenUsageFormat'
import AgentStepGroup from './AgentStepGroup.vue'
import { formatStepDuration } from './agentStepLabels'
import type { SubtaskLane } from './agentSubtasks'
import MarkdownRenderer from './MarkdownRenderer.vue'

const props = defineProps<{ lane: SubtaskLane }>()
const { t } = useI18n()

const running = computed(() => props.lane.status === 'running')

const blocks = computed(() => groupTimelineSteps(splitAgentTimeline(props.lane.items)))

const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
watch(
  running,
  (value) => {
    clearInterval(timer)
    if (value) timer = setInterval(() => (now.value = Date.now()), 1000)
  },
  { immediate: true }
)
onUnmounted(() => clearInterval(timer))

const meta = computed(() => {
  const { lane } = props
  return [
    t(`assistant.agentProcess.subtask.${lane.status}`),
    lane.steps > 0 ? t('assistant.agentProcess.subtask.steps', { count: lane.steps }) : '',
    formatStepDuration((lane.endedAt ?? now.value) - lane.startedAt, t),
    lane.model,
    lane.tokens > 0
      ? t('assistant.agentProcess.subtask.tokens', { count: formatTokenCount(lane.tokens) })
      : ''
  ]
    .filter(Boolean)
    .join(' · ')
})

// 停在底部时跟着新内容走；用户往上翻了就不动
const bodyRef = ref<HTMLElement | null>(null)
let atBottom = true
function trackBottom(): void {
  const el = bodyRef.value
  if (el) atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40
}
function followBottom(): void {
  if (bodyRef.value && atBottom && running.value) {
    bodyRef.value.scrollTop = bodyRef.value.scrollHeight
  }
}
onMounted(followBottom)
watch(blocks, () => void nextTick(followBottom))
</script>

<style scoped>
.subtask-pane {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--color-text-primary);
}
.subtask-head {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3);
  border-bottom: 1px solid var(--color-border-subtle);
}
.subtask-title {
  margin: 0;
  font-size: var(--font-size-md);
  font-weight: 600;
}
.subtask-meta {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}
.subtask-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--space-3);
}
.subtask-brief {
  margin-bottom: var(--space-3);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}
.subtask-brief summary {
  cursor: pointer;
}
.subtask-brief pre {
  margin: var(--space-2) 0 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  background: var(--color-bg-soft);
  font-family: inherit;
  white-space: pre-wrap;
  word-break: break-word;
}
.subtask-note {
  margin: 0;
  color: var(--color-text-secondary);
}
.subtask-note.is-failed {
  color: var(--color-warning-text);
}
</style>
