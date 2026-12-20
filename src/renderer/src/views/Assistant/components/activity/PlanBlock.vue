<template>
  <section v-if="plan.length" class="activity-block panel-plan">
    <div class="block-head">
      <span class="block-title">{{ t('activityPanel.plan.title') }}</span>
      <span class="block-meta">{{ done }} / {{ plan.length }}</span>
    </div>
    <PlanChecklist :items="plan" :live="live" />
  </section>
</template>

<script setup lang="ts">
/** 最近一份计划。画法直接用回复里那个清单组件，两处长得一样 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { PlanItem } from '@core/shared/agentTurnReport'
import PlanChecklist from '../PlanChecklist.vue'

const props = defineProps<{
  plan: PlanItem[]
  /** 这份计划属于正在跑的那一轮：进行中那步转圈 */
  live?: boolean
}>()

const { t } = useI18n()
const done = computed(() => props.plan.filter((item) => item.status === 'completed').length)
</script>

<style scoped>
.panel-plan :deep(.plan-checklist) {
  padding: 0;
  margin: 0;
  border: none;
  gap: var(--space-1);
}

.panel-plan :deep(.plan-text) {
  overflow-wrap: anywhere;
}

.panel-plan :deep(.is-in_progress) {
  font-weight: var(--font-weight-semibold);
}
</style>
