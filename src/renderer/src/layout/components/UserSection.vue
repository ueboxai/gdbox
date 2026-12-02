<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { PhGear } from '@phosphor-icons/vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import AppTooltip from '@renderer/components/AppTooltip.vue'
import UpdateBadge from './UpdateBadge.vue'
import PlanUsageChip from './PlanUsageChip.vue'

const props = defineProps<{ collapsed: boolean }>()
const router = useRouter()
const { t } = useI18n()
const appVersion = ref<string>('...')
/** 连了 Box Plan 时这一行让给用量，版本号收进齿轮的悬停提示 */
const planShown = ref(false)

onMounted(async () => {
  try {
    const info = await window.api.system.getInfo()
    appVersion.value = info?.appVersion || 'unknown'
  } catch (error) {
    console.error('Failed to load app version:', error)
    appVersion.value = 'unknown'
  }
})

function handleGoPreferences(): void {
  router.push('/preferences')
}
</script>

<template>
  <div :class="['user-section', { collapsed: props.collapsed }]">
    <AppTooltip placement="top" :title="planShown && !props.collapsed ? `v${appVersion}` : ''">
      <button
        type="button"
        :class="[
          'preferences-shortcut',
          { collapsed: props.collapsed, compact: planShown && !props.collapsed }
        ]"
        :aria-label="t('common.preferences')"
        @click="handleGoPreferences"
      >
        <PhGear :size="22" class="preferences-icon" aria-hidden="true" />
        <span v-if="!props.collapsed && !planShown" class="version">v{{ appVersion }}</span>
      </button>
    </AppTooltip>
    <PlanUsageChip v-if="!props.collapsed" @visible="planShown = $event" />
    <!-- 更新角标贴在这一行的最右边；按钮不能套按钮，所以和设置入口并排 -->
    <UpdateBadge v-if="!props.collapsed" />
  </div>
</template>

<style scoped lang="less">
.user-section {
  /* 套餐用量线贴着上边框画 */
  position: relative;
  flex: none;
  width: 100%;
  margin-top: auto;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  border-top: 1px solid var(--color-border-subtle);

  &:not(.collapsed) {
    padding-right: 12px;
  }
}

.preferences-shortcut {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 36px;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 9px 15px;
  border: 0;
  background: transparent;
  color: var(--color-text-secondary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    background-color var(--motion-fast) var(--easing-standard),
    color var(--motion-fast) var(--easing-standard);

  &:hover {
    background: var(--color-bg-surface-hover);
    color: var(--color-text-primary);
  }

  &:active {
    background: var(--color-bg-surface-hover);
  }

  &:focus-visible {
    outline: 2px solid var(--color-border-focus);
    outline-offset: -2px;
  }

  &.collapsed {
    justify-content: center;
    padding-inline: 0;
  }

  /* 只剩齿轮：不再撑满整行，把位置让给用量 */
  &.compact {
    flex: none;
  }

  .preferences-icon {
    flex: none;
  }

  .version {
    min-width: 0;
    overflow: hidden;
    color: inherit;
    font-size: 14px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

@media (prefers-reduced-motion: reduce) {
  .preferences-shortcut {
    transition: none;
  }
}
</style>
