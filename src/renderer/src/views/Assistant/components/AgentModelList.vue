<template>
  <div class="agent-model-list">
    <div v-if="hasTabs || searchable" class="list-head">
      <AppSegmented
        v-if="hasTabs"
        :model-value="tab"
        :options="TABS"
        :aria-label="t('assistantInputComposer.model.runner')"
        @update:model-value="switchTab"
      >
        <template #default="{ option }">{{ tabLabel(option) }}</template>
      </AppSegmented>
      <input
        v-if="searchable"
        v-model="query"
        class="list-search"
        type="search"
        :placeholder="t('assistantInputComposer.model.search')"
        :aria-label="t('assistantInputComposer.model.search')"
      />
    </div>
    <div ref="scrollEl" class="list-body">
      <div v-for="group in shownGroups" :key="group.providerId" class="group" role="group">
        <div v-if="tab === 'box'" class="group-title">{{ group.providerName }}</div>
        <button
          v-for="option in group.options"
          :key="option.key"
          type="button"
          class="option agent-model-option"
          :class="{ active: option.key === selectedKey, unusable: verdictOf(option) }"
          role="menuitemradio"
          :aria-checked="option.key === selectedKey"
          :title="option.description"
          @click="emit('select', option)"
        >
          <span class="option-name">{{ option.modelName }}</span>
          <span v-if="verdictOf(option)" class="option-verdict">
            {{
              verdictOf(option) === 'fail'
                ? t('aiProvider.simple.optionFail')
                : t('aiProvider.simple.optionNoTools')
            }}
          </span>
          <span v-if="option.badge" class="option-badge">{{ option.badge }}</span>
          <span v-if="showsId(option)" class="option-id">{{ option.modelId }}</span>
          <PhCheck v-if="option.key === selectedKey" class="option-check" />
        </button>
      </div>
      <div v-if="shownGroups.length === 0" class="list-empty" role="status">
        {{ t('assistantInputComposer.model.noMatch') }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 输入框模型下拉里的清单：模型多了能搜，装了 Codex 时分成两栏。
 *
 * 分栏是因为 Codex 是「换谁来干活」，和换个模型不是一回事；混在一张表里它排在
 * 所有来源后面，接了几家中转的人要滑过两百多行才看得到。
 */
import { computed, nextTick, onMounted, ref } from 'vue'
import { PhCheck } from '@phosphor-icons/vue'
import { useI18n } from 'vue-i18n'

import { CODEX_HARNESS_PROVIDER_ID } from '@core/shared/codexHarness'
import AppSegmented from '@renderer/components/AppSegmented.vue'

import {
  filterModelGroups,
  type AgentModelGroup,
  type AgentModelOption
} from '../composables/agentModelSelection'

type Tab = 'box' | 'codex'
const TABS: readonly Tab[] = ['box', 'codex']
/** 一屏放得下就不出搜索框 */
const SEARCH_FROM = 12

const props = defineProps<{
  groups: AgentModelGroup[]
  selectedKey: string | null
  verdictOf: (option: AgentModelOption) => 'fail' | 'notools' | null
}>()
const emit = defineEmits<{ select: [option: AgentModelOption] }>()
const { t } = useI18n()

const isCodexGroup = (group: AgentModelGroup): boolean =>
  group.providerId === CODEX_HARNESS_PROVIDER_ID
const codexSelected = computed(() =>
  props.groups.some(
    (group) => isCodexGroup(group) && group.options.some((item) => item.key === props.selectedKey)
  )
)
const hasTabs = computed(
  () => props.groups.some(isCodexGroup) && props.groups.some((group) => !isCodexGroup(group))
)
/** 用户点过的那一栏。没点过就跟着选中的模型走 */
const picked = ref<Tab | null>(null)
const tab = computed<Tab>(() => {
  if (!hasTabs.value) return props.groups.some(isCodexGroup) ? 'codex' : 'box'
  return picked.value ?? (codexSelected.value ? 'codex' : 'box')
})
const tabGroups = computed(() =>
  props.groups.filter((group) => isCodexGroup(group) === (tab.value === 'codex'))
)

const query = ref('')
const searchable = computed(
  () => tabGroups.value.reduce((sum, group) => sum + group.options.length, 0) > SEARCH_FROM
)
const shownGroups = computed(() =>
  searchable.value ? filterModelGroups(tabGroups.value, query.value) : tabGroups.value
)

function tabLabel(option: Tab): string {
  return option === 'codex' ? 'Codex' : t('assistantInputComposer.model.boxRunner')
}

/** 只差大小写和连字符的 id 不重复写一遍 */
function showsId(option: AgentModelOption): boolean {
  const plain = (text: string): string => text.toLowerCase().replace(/[\s_-]+/g, '-')
  return !props.verdictOf(option) && plain(option.modelName) !== plain(option.modelId)
}

const scrollEl = ref<HTMLElement | null>(null)
async function revealSelected(): Promise<void> {
  await nextTick()
  const row = scrollEl.value?.querySelector<HTMLElement>('.option.active')
  if (row && scrollEl.value) {
    scrollEl.value.scrollTop = row.offsetTop - scrollEl.value.clientHeight / 2
  }
}
function switchTab(next: Tab): void {
  picked.value = next
  query.value = ''
  void revealSelected()
}
onMounted(revealSelected)
</script>

<style scoped>
.agent-model-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.list-head {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-1) var(--space-2);
}

.list-head :deep(.app-segmented__item) {
  flex: 1;
}

.list-search {
  width: 100%;
  height: var(--space-8);
  padding: 0 var(--space-3);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-primary);
  font: inherit;
  font-size: var(--font-size-sm);
}

.list-search::placeholder {
  color: var(--color-text-muted);
}

.list-search:focus {
  border-color: var(--color-border-focus);
  outline: none;
}

.list-body {
  position: relative;
  min-height: 0;
  overflow-y: auto;
}

.group + .group {
  margin-top: var(--space-1);
  padding-top: var(--space-1);
  border-top: 1px solid var(--color-border-subtle);
}

.group-title {
  padding: var(--space-1) var(--space-3);
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  line-height: 1.4;
}

.option {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: var(--space-2) var(--space-3);
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--motion-fast) var(--easing-standard);
}

.option:hover {
  background: var(--color-bg-surface-hover);
}

.option:focus-visible {
  outline: 2px solid var(--color-border-focus);
  outline-offset: -2px;
}

.option.active {
  background: var(--color-bg-selected);
}

.option-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-sm);
  font-weight: 500;
}

/* 有标签或「用不了」的原因时紧跟名字，空白让给它后面 */
.option-name:has(+ .option-badge),
.option-name:has(+ .option-verdict) {
  flex: 0 1 auto;
}

/* 套餐清单给的标签（如「Beta」），样式同侧栏的 beta-tag */
.option-badge {
  flex: none;
  margin-right: auto;
  padding: 1px 6px;
  font-size: 10px;
  font-weight: 600;
  line-height: 14px;
  color: var(--color-text-secondary);
  background: var(--color-bg-surface-hover);
  border: 1px solid var(--color-border-strong);
  border-radius: 4px;
}

.option.unusable .option-name {
  color: var(--color-text-muted);
}

.option-verdict {
  flex: none;
  margin-right: auto;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.option-id {
  max-inline-size: 20ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-muted);
  font-family: var(--font-mono, monospace);
  font-size: var(--font-size-xs);
}

.option-check {
  flex: none;
  color: var(--color-accent-text);
}

.list-empty {
  padding: var(--space-3);
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}
</style>
