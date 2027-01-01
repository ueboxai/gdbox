<script setup lang="ts">
/**
 * 左下角的 Box Plan 用量，点一下去设置页的套餐卡片。
 *
 * 平时只是一行「本月已用 32%」加一条细进度；快用完、今天用完、续费失败时换成提醒色和对应的话。
 * 没连接套餐时整个不出现 —— 主进程没连接时不发请求，这里也就不会联网。
 *
 * 用量随用随变：挂载时读一次，窗口重新拿到焦点、从设置页回来时再读（清单带 ETag，没变是 304）。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import AppTooltip from '@renderer/components/AppTooltip.vue'
import { creatorPlanAPI } from '@renderer/api/creatorPlan'
import {
  formatPlanResetTime,
  planQuotaEnd,
  planUsage,
  type CreatorPlanSummary
} from '@core/shared/creatorPlan'

/** 用到这个比例换提醒色 */
const WARN_PERCENT = 80
/** 焦点来回切很频繁，两次读之间至少隔这么久 */
const MIN_REFRESH_MS = 60_000

const emit = defineEmits<{ (e: 'visible', value: boolean): void }>()

const { t, locale } = useI18n()
const route = useRoute()
const router = useRouter()

const summary = ref<CreatorPlanSummary | null>(null)
let lastLoad = 0
let loading = false

async function load(force = false): Promise<void> {
  if (loading || (!force && Date.now() - lastLoad < MIN_REFRESH_MS)) return
  loading = true
  try {
    const result = await creatorPlanAPI.state()
    // 读不到（离线、授权失效）就保留上一次的数，别让这一行忽隐忽现
    if (result.ok) summary.value = result.data.connected ? result.data.summary : null
  } finally {
    loading = false
    lastLoad = Date.now()
  }
}

const usage = computed(() => (summary.value ? planUsage(summary.value.quotas) : null))

const formatTime = (iso: string): string =>
  formatPlanResetTime(iso, locale.value, {
    today: (time) => t('aiProvider.creatorPlan.time.today', { time }),
    tomorrow: (time) => t('aiProvider.creatorPlan.time.tomorrow', { time })
  })

const pastDue = computed(() => summary.value?.status === 'past_due')
const dailyUntil = computed(() => usage.value?.dailyExhaustedUntil ?? null)

const text = computed(() => {
  if (pastDue.value) return t('aiProvider.creatorPlan.status.past_due')
  if (dailyUntil.value)
    return t('aiProvider.creatorPlan.dailyDone', { time: formatTime(dailyUntil.value) })
  return usage.value ? t('aiProvider.creatorPlan.used', { percent: usage.value.usedPercent }) : ''
})

const warn = computed(
  () => pastDue.value || !!dailyUntil.value || (usage.value?.usedPercent ?? 0) >= WARN_PERCENT
)

/** 进度线只在平常状态画；提醒状态下那句话本身就够了 */
const showBar = computed(() => !!usage.value && !pastDue.value && !dailyUntil.value)

const resetTip = computed(() => {
  const end = summary.value && planQuotaEnd(summary.value)
  if (!end) return ''
  const date = new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium' }).format(
    new Date(end.at)
  )
  return end.kind === 'expires'
    ? t('aiProvider.creatorPlan.expiresOn', { date })
    : t('aiProvider.creatorPlan.resetsOn', { date })
})

const visible = computed(() => !!text.value)
watch(visible, (value) => emit('visible', value), { immediate: true })

function open(): void {
  void router.push({ path: '/preferences', query: { tab: 'models' } })
}

function onFocus(): void {
  void load()
}

// 从设置页回来：可能刚连上、断开或换了套餐
watch(
  () => route.path,
  (path, previous) => {
    if (previous === '/preferences' && path !== '/preferences') void load(true)
  }
)

onMounted(() => {
  void load(true)
  window.addEventListener('focus', onFocus)
})
onUnmounted(() => window.removeEventListener('focus', onFocus))
</script>

<template>
  <template v-if="visible">
    <!-- 侧边栏底部那条分隔线就是用量条：不另占位置 -->
    <span v-if="showBar && usage" :class="['plan-usage-meter', { warn }]" aria-hidden="true">
      <span class="plan-usage-fill" :style="{ width: `${Math.max(usage.usedPercent, 1)}%` }" />
    </span>
    <AppTooltip placement="top" :title="resetTip">
      <button type="button" :class="['plan-usage', { warn }]" @click="open">
        {{ text }}
      </button>
    </AppTooltip>
  </template>
</template>

<style scoped lang="less">
.plan-usage {
  flex: none;
  max-width: 100%;
  margin-left: auto;
  padding: 4px 0;
  overflow: hidden;
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--motion-fast) var(--easing-standard);

  &:hover {
    color: var(--color-text-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--color-border-focus);
    outline-offset: 2px;
    border-radius: var(--radius-sm);
  }

  &.warn {
    color: var(--color-warning-text);
  }
}

/* 盖在 .user-section 的上边框上，和它一样粗 */
.plan-usage-meter {
  position: absolute;
  top: -1px;
  left: 0;
  right: 0;
  height: 1px;
  pointer-events: none;
}

.plan-usage-fill {
  display: block;
  height: 100%;
  background: var(--color-accent-solid);
  transition: width 0.4s var(--easing-standard);

  .warn > & {
    background: var(--color-warning-solid);
  }
}

@media (prefers-reduced-motion: reduce) {
  .plan-usage,
  .plan-usage-fill {
    transition: none;
  }
}
</style>
