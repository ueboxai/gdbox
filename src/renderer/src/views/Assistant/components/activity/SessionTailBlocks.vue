<template>
  <section v-if="activity.changes.length" class="activity-block">
    <div class="block-head">
      <span class="block-title">{{ t('activityPanel.changes.title') }}</span>
      <span v-if="hiddenFailures" class="failure">
        {{ t('assistant.changes.partialFailed', { count: hiddenFailures }) }}
      </span>
      <AppButton
        v-if="activity.changes.length > PREVIEW_LIMIT"
        variant="text"
        size="small"
        :aria-expanded="showChanges"
        @click="showChanges = !showChanges"
      >
        {{
          showChanges
            ? t('activityPanel.collapse')
            : t('activityPanel.showAll', { count: activity.changes.length })
        }}
      </AppButton>
      <span v-else class="block-meta">{{ activity.changes.length }}</span>
    </div>
    <template v-for="{ group, stat, failure } in changeRows" :key="group.key">
      <button
        v-if="stat"
        type="button"
        class="line clickable"
        :title="group.target"
        @click="review(group.target)"
      >
        <PhFile class="line-icon" />
        <span class="grow">{{ basenameOf(group.target) }}</span>
        <span v-if="failure" class="failure">{{ failure }}</span>
        <span class="added">+{{ stat.added }}</span>
        <span class="removed">−{{ stat.removed }}</span>
      </button>
      <div v-else class="line" :title="group.target">
        <PhFile v-if="group.local" class="line-icon" />
        <PhCube v-else class="line-icon" />
        <span class="grow">{{ nameOf(group) }}</span>
        <span v-if="failure" class="failure">{{ failure }}</span>
        <span v-else-if="group.kind" class="meta">{{
          t(`assistant.changes.kinds.${group.kind}`)
        }}</span>
      </div>
    </template>
  </section>

  <!-- 产出：生成的图、视频、模型、音频。点开用系统默认程序打开 -->
  <section v-if="activity.outputs.length" class="activity-block">
    <div class="block-head">
      <span class="block-title">{{ t('activityPanel.outputs.title') }}</span>
      <AppButton
        v-if="activity.outputs.length > PREVIEW_LIMIT"
        variant="text"
        size="small"
        :aria-expanded="showOutputs"
        @click="showOutputs = !showOutputs"
      >
        {{
          showOutputs
            ? t('activityPanel.collapse')
            : t('activityPanel.showAll', { count: activity.outputs.length })
        }}
      </AppButton>
      <span v-else class="block-meta">{{ activity.outputs.length }}</span>
    </div>
    <button
      v-for="output in showOutputs ? activity.outputs : activity.outputs.slice(-PREVIEW_LIMIT)"
      :key="output.path"
      type="button"
      class="line clickable"
      :title="output.path"
      @click="openOutput(output.path)"
    >
      <PhImage v-if="output.kind === 'image'" class="line-icon" />
      <PhFilmStrip v-else-if="output.kind === 'video'" class="line-icon" />
      <PhCube v-else-if="output.kind === 'model'" class="line-icon" />
      <PhMusicNotes v-else class="line-icon" />
      <span class="grow">{{ basenameOf(output.path) }}</span>
    </button>
  </section>

  <!-- 连接：每个 MCP server 一行。状态和设置 → MCP 里那份是同一份 -->
  <section v-if="servers.length" class="activity-block">
    <div class="block-head">
      <span class="block-title">{{ t('activityPanel.connections.title') }}</span>
    </div>
    <div v-for="server in servers" :key="server.id" class="line">
      <span class="state-dot" :class="stateOf(server)" />
      <span class="grow">{{ server.id }}</span>
      <span class="meta">{{ metaOf(server) }}</span>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCube, PhFile, PhFilmStrip, PhImage, PhMusicNotes } from '@phosphor-icons/vue'
import AppButton from '@renderer/components/AppButton.vue'
import { mcpClientAPI } from '@renderer/api/mcp'
import { message } from '@renderer/utils/messageManager'
import { fileDiff } from '@core/shared/fileChange'
import { useFileReview } from '../../composables/useFileReview'
import { changeLabelKey, type ChangeGroup } from '../../composables/changeSummary'
import { basenameOf, type SessionActivity } from '../../composables/sessionActivity'

const props = defineProps<{ activity: SessionActivity; running?: boolean }>()
const { t } = useI18n()
const openReview = useFileReview()

type ServerStatus = Awaited<ReturnType<typeof mcpClientAPI.getSettings>>['statuses'][number]
const servers = ref<ServerStatus[]>([])

async function loadServers(): Promise<void> {
  try {
    const result = await mcpClientAPI.getSettings()
    servers.value = result.statuses ?? []
  } catch {
    // 读不到就不显示这一块，不在面板上报错：MCP 设置页有完整的错误
    servers.value = []
  }
}

onMounted(loadServers)
watch(
  () => props.running,
  (running, was) => {
    if (was && !running) void loadServers()
  }
)

function stateOf(server: ServerStatus): string {
  if (server.disabled) return 'off'
  return server.connected ? 'on' : 'bad'
}

function metaOf(server: ServerStatus): string {
  if (server.disabled) return t('activityPanel.connections.disabled')
  if (!server.connected) return t('activityPanel.connections.disconnected')
  return t('activityPanel.connections.tools', { count: server.toolCount })
}

// 长清单只预览末尾几项，给后面的块留位置。收起时仍提醒被折叠的失败步骤。
const PREVIEW_LIMIT = 5
const showChanges = ref(false)
const showOutputs = ref(false)
const hiddenFailures = computed(() =>
  showChanges.value
    ? 0
    : props.activity.changes
        .slice(0, -PREVIEW_LIMIT)
        .reduce((count, group) => count + group.failedCount, 0)
)
const changeRows = computed(() => {
  const groups = props.activity.changes
  return (showChanges.value ? groups : groups.slice(-PREVIEW_LIMIT)).map((group) => ({
    group,
    stat: group.local && openReview ? diffStat(group.target) : undefined,
    failure: failureLabel(group)
  }))
})

function failureLabel(group: ChangeGroup): string {
  if (!group.failedCount) return ''
  return group.failedCount === group.stepCount
    ? t('assistant.changes.failed')
    : t('assistant.changes.partialFailed', { count: group.failedCount })
}

function nameOf(group: ChangeGroup): string {
  if (group.target) return basenameOf(group.target)
  const step = group.steps[0]
  return step ? t(changeLabelKey(step.toolName)) : ''
}

function pathKey(value: string): string {
  const normalized = value.replace(/\\/g, '/')
  return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized
}

function diffsFor(path: string): SessionActivity['fileDiffs'] {
  return props.activity.fileDiffs.filter((change) => pathKey(change.path) === pathKey(path))
}

function diffStat(path: string): { added: number; removed: number } | undefined {
  const diffs = diffsFor(path)
  if (!diffs.length) return undefined
  let added = 0
  let removed = 0
  for (const change of diffs) {
    for (const row of fileDiff(change.before, change.after)) {
      if (row.kind === 'add') added++
      else if (row.kind === 'remove') removed++
    }
  }
  return { added, removed }
}

function review(path: string): void {
  const diffs = diffsFor(path)
  if (diffs.length) openReview?.(diffs, path)
}

async function openOutput(path: string): Promise<void> {
  const result = /^https?:/i.test(path)
    ? await window.api.shell.openExternal(path)
    : await window.api.shell.openPath(path)
  if (!result.success) message.warning(result.error || path)
}
</script>

<style scoped lang="less">
.line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  padding: var(--space-1) 0;
  font-size: 13px;
  color: var(--color-text-primary);
}

.line.clickable {
  width: calc(100% + var(--space-4));
  margin: 0 calc(-1 * var(--space-2));
  padding: var(--space-1) var(--space-2);
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;

  &:hover {
    background: var(--color-bg-surface-hover);
  }

  &:focus-visible {
    outline: 2px solid var(--color-border-focus);
    outline-offset: -2px;
  }
}

.line-icon {
  flex: none;
  font-size: var(--font-size-md);
  color: var(--color-text-secondary);
}

.grow {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meta {
  flex: none;
  font-size: var(--font-size-sm);
  color: var(--color-text-muted);
}

.added {
  font-size: var(--font-size-sm);
  font-variant-numeric: tabular-nums;
  color: var(--color-success-text);
}

.failure,
.removed {
  font-size: var(--font-size-sm);
  font-variant-numeric: tabular-nums;
  color: var(--color-danger-text);
}

// 连上用强调色 —— 绿点留给「任务完成」（同工程胶囊的约定）
.state-dot {
  flex: none;
  width: var(--space-2);
  height: var(--space-2);
  border-radius: 50%;
  background: var(--color-text-muted);

  &.on {
    background: var(--color-accent-text);
  }

  &.bad {
    background: var(--color-danger-solid);
  }
}
</style>
