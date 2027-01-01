<template>
  <section v-if="usage" class="activity-block context-block" :class="{ high }">
    <div class="block-head">
      <span class="block-title">{{ t('activityPanel.context.title') }}</span>
      <strong class="percent">{{ formatWindowPercent(view.used, view.window) }}</strong>
    </div>

    <div class="bar" :class="{ focus: hot !== null }" aria-hidden="true">
      <template v-if="expanded && segments.length">
        <div
          v-for="segment in segments"
          :key="segment.key"
          class="seg"
          :class="{ hot: hot === segment.key }"
          :style="{ width: widthOf(segment.tokens), background: colorOf(segment.key) }"
        />
      </template>
      <template v-else-if="view.groups.length">
        <div
          v-for="group in view.groups"
          :key="group.key"
          class="seg"
          :class="`usage-${group.key}`"
          :style="{ width: widthOf(group.tokens) }"
        />
      </template>
      <div v-else class="seg used-plain" :style="{ width: widthOf(view.used) }" />
      <div class="seg" :class="{ hot: hot === 'free' }" :style="{ width: widthOf(view.free) }" />
      <div
        class="seg buffer"
        :class="{ hot: hot === 'buffer' }"
        :style="{ width: widthOf(Math.min(view.buffer, view.window - view.used)) }"
      />
    </div>

    <div class="summary">
      <div class="summary-row used-line">
        <span>{{ t('activityPanel.context.used') }}</span>
        <span>{{ t('assistant.tokenUsage.label', { total: usedTotal }) }}</span>
      </div>
      <div v-for="group in view.groups" :key="group.key" class="summary-row">
        <span>
          <span v-if="!expanded" class="dot" :class="`usage-${group.key}`" />
          {{ t(`activityPanel.context.${group.key}Group`) }}
        </span>
        <span>{{ formatTokenCount(group.tokens) }}</span>
      </div>
      <div class="summary-row remaining">
        <span role="status">
          <PhWarningCircle v-if="high" aria-hidden="true" />
          {{ remainingLabel }}
        </span>
        <span v-if="!high || view.free">{{ formatTokenCount(view.free) }}</span>
      </div>
      <div v-if="!onCodex && autoCompact !== undefined" class="summary-row threshold">
        <span>{{ t('activityPanel.context.threshold') }}</span>
        <AppDropdown placement="bottomRight">
          <AppButton
            variant="soft"
            size="small"
            :aria-label="`${t('activityPanel.context.threshold')} ${thresholdLabel(autoCompact)}`"
          >
            {{ thresholdLabel(autoCompact) }}
            <PhCaretDown class="threshold-arrow" aria-hidden="true" />
          </AppButton>
          <template #overlay>
            <AppMenu :selected-keys="[autoCompact]">
              <AppMenuItem
                v-for="option in AUTO_COMPACT_OPTIONS"
                :key="option"
                :item-key="option"
                @click="changeAutoCompact(option)"
              >
                {{ thresholdLabel(option) }}
              </AppMenuItem>
            </AppMenu>
          </template>
        </AppDropdown>
      </div>
    </div>

    <div class="actions">
      <AppButton
        v-if="!onCodex"
        variant="soft"
        size="small"
        :disabled="running || compacting"
        @click="compact"
      >
        {{
          compacting ? t('activityPanel.context.compacting') : t('activityPanel.context.compact')
        }}
      </AppButton>
      <AppButton
        v-if="freshable"
        variant="soft"
        size="small"
        :disabled="running || empty"
        @click="emit('fresh-context')"
      >
        {{ t('activityPanel.context.fresh') }}
      </AppButton>
      <AppButton
        v-if="!onCodex"
        variant="soft"
        size="small"
        :disabled="empty"
        @click="emit('side-question')"
      >
        {{ t('assistant.sideQuestion.open') }}
      </AppButton>
    </div>

    <AppButton
      v-if="!onCodex"
      class="details-toggle"
      variant="text"
      size="small"
      :aria-expanded="expanded"
      @click="toggleDetails"
    >
      <template #icon><PhCaretRight class="caret" aria-hidden="true" /></template>
      {{
        expanded ? t('activityPanel.context.hideDetails') : t('activityPanel.context.showDetails')
      }}
    </AppButton>

    <div v-if="expanded" class="breakdown" @mouseleave="hot = null">
      <template v-for="group in view.groups" :key="group.key">
        <div class="row group-head" @mouseenter="hot = null">
          <span class="name">{{ t(`activityPanel.context.${group.key}Group`) }}</span>
          <span class="num">{{ formatTokenCount(group.tokens) }}</span>
          <span class="pct">{{ formatWindowPercent(group.tokens, view.window) }}</span>
        </div>
        <div
          v-for="row in group.rows"
          :key="row.key"
          class="row"
          :class="{ hot: hot === row.key }"
          @mouseenter="hot = row.key"
        >
          <span class="name">
            <span class="dot" :style="{ background: colorOf(row.key) }" />
            {{ t(`activityPanel.context.part.${row.key}`) }}
          </span>
          <span class="num">{{ formatTokenCount(row.tokens) }}</span>
          <span class="pct">{{ formatWindowPercent(row.tokens, view.window) }}</span>
        </div>
      </template>

      <div class="divider" />
      <div class="row dim" :class="{ hot: hot === 'buffer' }" @mouseenter="hot = 'buffer'">
        <span class="name"
          ><span class="dot dot-buffer" />{{ t('activityPanel.context.buffer') }}</span
        >
        <span class="num">{{ formatTokenCount(view.buffer) }}</span>
        <span class="pct">{{ formatWindowPercent(view.buffer, view.window) }}</span>
      </div>
      <div class="row dim" :class="{ hot: hot === 'free' }" @mouseenter="hot = 'free'">
        <span class="name"><span class="dot dot-free" />{{ t('activityPanel.context.free') }}</span>
        <span class="num">{{ formatTokenCount(view.free) }}</span>
        <span class="pct">{{ formatWindowPercent(view.free, view.window) }}</span>
      </div>
    </div>

    <template v-if="expanded && (view.deferred.builtin || view.deferred.mcp)">
      <div class="divider" />
      <div class="deferred-title">{{ t('activityPanel.context.deferredTitle') }}</div>
      <div v-if="view.deferred.builtin" class="row dim">
        <span class="name"
          ><span class="dot dot-none" />{{ t('activityPanel.context.deferredBuiltin') }}</span
        >
        <span class="num">{{ formatTokenCount(view.deferred.builtin) }}</span>
        <span class="pct">—</span>
      </div>
      <div v-if="view.deferred.mcp" class="row dim">
        <span class="name"
          ><span class="dot dot-none" />{{ t('activityPanel.context.deferredMcp') }}</span
        >
        <span class="num">{{ formatTokenCount(view.deferred.mcp) }}</span>
        <span class="pct">—</span>
      </div>
    </template>

    <template v-if="expanded && hasLists">
      <div class="divider" />

      <div v-if="view.lists.builtin.length" class="list" :class="{ open: opened.has('builtin') }">
        <button
          type="button"
          class="list-head"
          :aria-expanded="opened.has('builtin')"
          @click="toggle('builtin')"
        >
          <PhCaretRight class="caret" />
          <span>{{ t('activityPanel.context.list.builtin') }}</span>
          <span class="count">{{ builtinCount }}</span>
        </button>
        <div v-if="opened.has('builtin')" class="list-body">
          <div v-for="item in view.lists.builtin" :key="item.category" class="item">
            <span class="label">
              {{ t(`profile.tools.category.${item.category}`)
              }}<span class="sub">{{ item.tools }}</span>
            </span>
            <span class="num">{{ formatTokenCount(item.tokens) }}</span>
          </div>
          <AppButton variant="link" size="small" class="settings-link" @click="openToolSettings">
            {{ t('activityPanel.context.toolSettings') }}
          </AppButton>
        </div>
      </div>

      <div v-if="view.lists.mcp.length" class="list" :class="{ open: opened.has('mcp') }">
        <button
          type="button"
          class="list-head"
          :aria-expanded="opened.has('mcp')"
          @click="toggle('mcp')"
        >
          <PhCaretRight class="caret" />
          <span>{{ t('activityPanel.context.list.mcp') }}</span>
          <span class="count">{{ mcpCount }}</span>
        </button>
        <div v-if="opened.has('mcp')" class="list-body">
          <div
            v-for="server in view.lists.mcp"
            :key="server.server"
            class="list"
            :class="{ open: opened.has(`mcp:${server.server}`) }"
          >
            <button
              type="button"
              class="item item-toggle"
              :aria-expanded="opened.has(`mcp:${server.server}`)"
              @click="toggle(`mcp:${server.server}`)"
            >
              <PhCaretRight class="caret" />
              <span class="label">{{ server.server }}</span>
              <span class="num">{{ formatTokenCount(server.tokens) }}</span>
            </button>
            <div v-if="opened.has(`mcp:${server.server}`)" class="list-body">
              <div v-for="tool in server.tools" :key="tool.name" class="item muted">
                <span class="label mono">{{ tool.name }}</span>
                <span class="num">{{ formatTokenCount(tool.tokens) }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div v-if="view.lists.skills.length" class="list" :class="{ open: opened.has('skills') }">
        <button
          type="button"
          class="list-head"
          :aria-expanded="opened.has('skills')"
          @click="toggle('skills')"
        >
          <PhCaretRight class="caret" />
          <span>{{ t('activityPanel.context.list.skills') }}</span>
          <span class="count">{{ view.lists.skills.length }}</span>
        </button>
        <div v-if="opened.has('skills')" class="list-body">
          <div v-for="skill in view.lists.skills" :key="skill.name" class="item">
            <span class="label">{{ skill.name }}</span>
            <span class="num">{{ formatTokenCount(skill.tokens) }}</span>
          </div>
        </div>
      </div>

      <div v-if="view.lists.injected.length" class="list" :class="{ open: opened.has('injected') }">
        <button
          type="button"
          class="list-head"
          :aria-expanded="opened.has('injected')"
          @click="toggle('injected')"
        >
          <PhCaretRight class="caret" />
          <span>{{ t('activityPanel.context.list.injected') }}</span>
          <span class="count">{{ view.lists.injected.length }}</span>
        </button>
        <div v-if="opened.has('injected')" class="list-body">
          <div v-for="item in view.lists.injected" :key="item.key" class="item">
            <span class="label">{{ t(`activityPanel.context.injected.${item.key}`) }}</span>
            <span class="num">{{ formatTokenCount(item.tokens) }}</span>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
/** 上下文摘要和明细共用同一次用量上报。任务执行时仍可以侧边提问。 */
import { computed, onMounted, ref, toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { PhCaretDown, PhCaretRight, PhWarningCircle } from '@phosphor-icons/vue'
import AppButton from '@renderer/components/AppButton.vue'
import AppDropdown from '@renderer/components/AppDropdown.vue'
import AppMenu from '@renderer/components/AppMenu.vue'
import AppMenuItem from '@renderer/components/AppMenuItem.vue'
import { appSettingsAPI } from '@renderer/api/appSettings'
import { message } from '@renderer/utils/messageManager'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import { isCodexHarness } from '@core/shared/codexHarness'
import type { ContextPartKey } from '@core/shared/contextComposition'
import { AUTO_COMPACT_OPTIONS, type AutoCompactTokens } from '@core/shared/autoCompact'
import { useContextUsage } from '../../composables/useContextUsage'
import { formatTokenCount } from '../../composables/tokenUsageFormat'
import { buildContextBreakdown, formatWindowPercent } from '../../composables/contextBreakdown'

const props = defineProps<{
  chatSid?: string
  running?: boolean
  freshable?: boolean
  empty?: boolean
}>()

const emit = defineEmits<{
  (e: 'side-question'): void
  (e: 'fresh-context'): void
}>()

const { t } = useI18n()
const router = useRouter()
const store = useChatSessionsStore()
/** Codex 自己决定何时压缩，它的历史也不能借给侧边提问 */
const onCodex = computed(() => isCodexHarness(store.getModel(props.chatSid ?? '')))
const { usage, high, compacting, compact } = useContextUsage(toRef(props, 'chatSid'))

const composition = computed(() =>
  props.chatSid ? store.getContextComposition(props.chatSid) : undefined
)

const view = computed(() =>
  buildContextBreakdown(usage.value ?? { tokens: 0, contextWindow: 0 }, composition.value)
)

const usedTotal = computed(
  () => `${formatTokenCount(view.value.used)} / ${formatTokenCount(view.value.window)}`
)
const remainingLabel = computed(() => {
  // Codex 不报自己什么时候压缩，只能说还剩多少
  if (onCodex.value) return t('activityPanel.context.free')
  if (!high.value) return t('activityPanel.context.remaining')
  return view.value.free ? t('activityPanel.context.nearLimit') : t('activityPanel.context.atLimit')
})

/** 设置读回来之前不显示这一行，免得先闪一下「自动」 */
const autoCompact = ref<AutoCompactTokens>()
onMounted(async () => {
  try {
    autoCompact.value = await appSettingsAPI.getAutoCompactTokens()
  } catch (error) {
    console.error('读取自动压缩阈值失败:', error)
  }
})

function thresholdLabel(option: AutoCompactTokens): string {
  return t(`activityPanel.context.thresholdOption.${option}`)
}

async function changeAutoCompact(option: AutoCompactTokens): Promise<void> {
  try {
    await appSettingsAPI.setAutoCompactTokens(option)
    autoCompact.value = option
    store.applyAutoCompactSetting(option)
  } catch {
    message.error(t('activityPanel.context.thresholdFailed'))
  }
}

/** 进度条上的已用段：对话内容在前、固定内容在后，和表的顺序一致 */
const segments = computed(() => view.value.groups.flatMap((group) => group.rows))

const builtinCount = computed(() =>
  view.value.lists.builtin.reduce((sum, item) => sum + item.tools, 0)
)
const mcpCount = computed(() =>
  view.value.lists.mcp.reduce((sum, server) => sum + server.tools.length, 0)
)
const hasLists = computed(() => {
  const lists = view.value.lists
  return Boolean(
    lists.builtin.length || lists.mcp.length || lists.skills.length || lists.injected.length
  )
})

/** 鼠标停在哪一行：进度条上只亮那一段 */
const hot = ref<string | null>(null)
const detailsOpen = ref(false)
// 构成是盒子拼请求时算的，Codex 的对话没有
const expanded = computed(() => detailsOpen.value && !onCodex.value)

function toggleDetails(): void {
  detailsOpen.value = !detailsOpen.value
  hot.value = null
}

const opened = ref(new Set<string>())
function toggle(id: string): void {
  const next = new Set(opened.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  opened.value = next
}

const COLORS: Record<ContextPartKey, string> = {
  messages: 'var(--color-series-messages)',
  toolResults: 'var(--color-series-tool-results)',
  injected: 'var(--color-series-injected)',
  images: 'var(--color-series-images)',
  mcpTools: 'var(--color-series-mcp-tools)',
  mcpInstructions: 'var(--color-series-mcp-instructions)',
  builtinTools: 'var(--color-series-fixed-1)',
  system: 'var(--color-series-fixed-2)',
  skills: 'var(--color-series-fixed-3)',
  instructions: 'var(--color-series-fixed-4)'
}

function colorOf(key: ContextPartKey): string {
  return COLORS[key]
}

function widthOf(tokens: number): string {
  const window = view.value.window
  return window > 0 ? `${(Math.max(0, tokens) / window) * 100}%` : '0%'
}

function openToolSettings(): void {
  void router.push({ path: '/preferences', query: { tab: 'tools' } })
}
</script>

<style scoped lang="less">
.context-block {
  font-variant-numeric: tabular-nums;
}

.percent {
  font-size: var(--font-size-base);
  font-weight: var(--font-weight-semibold);
}

.summary {
  display: grid;
  gap: var(--space-1);
  font-size: var(--font-size-sm);
}

.summary-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  line-height: var(--line-height-relaxed);

  > :first-child {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--color-text-secondary);
  }
}

.threshold-arrow {
  margin-left: var(--space-1);
}

.high {
  .percent,
  .remaining,
  .remaining > :first-child {
    color: var(--color-warning-text);
  }
}

.usage-dialog {
  background: var(--color-series-messages);
}

.usage-fixed {
  background: var(--color-series-fixed-1);
}

.bar {
  display: flex;
  height: var(--space-2);
  margin-bottom: var(--space-2);
  overflow: hidden;
  border-radius: var(--radius-full);
  background: var(--color-separator);
}

.seg {
  height: 100%;
  transition: opacity var(--motion-fast);
}

.used-plain {
  background: var(--color-text-secondary);
}

.buffer {
  background: repeating-linear-gradient(
    135deg,
    color-mix(in srgb, var(--color-text-muted) 35%, transparent) 0 3px,
    transparent 3px 6px
  );
}

.bar.focus .seg:not(.hot) {
  opacity: 0.25;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin: var(--space-3) 0 var(--space-2);

  :deep(.app-button) {
    flex: auto;
    padding-inline: var(--space-1);
  }
}

.details-toggle {
  justify-content: flex-start;
  width: calc(100% + var(--space-4));
  margin-inline: calc(-1 * var(--space-2));
  color: var(--color-text-secondary);
}

.details-toggle[aria-expanded='true'] .caret {
  transform: rotate(90deg);
}

.deferred-title {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  margin-bottom: var(--space-1);
}

.row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 4em 4em;
  column-gap: var(--space-1);
  align-items: center;
  margin: 0 calc(-1 * var(--space-2));
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-sm);
  font-size: var(--font-size-sm);

  &.hot {
    background: var(--color-bg-surface-hover);
  }

  &.dim .name {
    color: var(--color-text-secondary);
  }
}

.group-head {
  margin-top: var(--space-2);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
}

.name {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--color-text-primary);
}

.num,
.pct {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.num {
  color: var(--color-text-secondary);
}

.row:not(.group-head) .pct {
  color: var(--color-text-muted);
}

.dot {
  flex: none;
  width: var(--space-2);
  height: var(--space-2);
  border-radius: 2px;
}

.dot-buffer {
  background: repeating-linear-gradient(135deg, var(--color-text-muted) 0 2px, transparent 2px 4px);
  outline: 1px solid var(--color-border-strong);
  outline-offset: -1px;
}

.dot-free {
  outline: 1px solid var(--color-border-strong);
  outline-offset: -1px;
}

.dot-none {
  visibility: hidden;
}

.divider {
  height: 1px;
  margin: 6px 0;
  background: var(--color-separator);
}

.list-head,
.item-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 4px 0;
  border: none;
  background: none;
  font: inherit;
  font-size: 13px;
  color: var(--color-text-primary);
  text-align: left;
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--color-border-focus);
    outline-offset: 1px;
  }
}

.caret {
  flex: none;
  font-size: 12px;
  color: var(--color-text-muted);
  transition: transform var(--motion-fast);
}

.list.open > .list-head > .caret,
.list.open > .item-toggle > .caret {
  transform: rotate(90deg);
}

.count {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-secondary);
}

.list-body {
  padding-left: 18px;
}

.item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 0;
  font-size: 13px;
  color: var(--color-text-secondary);

  .label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &.muted {
    color: var(--color-text-muted);
  }
}

.item-toggle {
  color: var(--color-text-secondary);
}

.sub {
  margin-left: 4px;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-muted);
}

.mono {
  font-family: var(--font-family-mono);
  font-size: 11px;
}

.settings-link {
  margin-top: 2px;
  padding: 0;
}
</style>
