<script setup lang="ts">
/**
 * 侧边栏底部的一行：图文搜索正在后台下载。
 *
 * 安装包近 2 GB，要下很久，所以不占弹窗也不浮在内容上；切到哪个页面都看得到，
 * 要换线路或取消时才点开。没在装、也没出错时整行不出现。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhDownloadSimple, PhWarningCircle } from '@phosphor-icons/vue'
import AppDropdown from '@renderer/components/AppDropdown.vue'
import AppMenu from '@renderer/components/AppMenu.vue'
import AppMenuItem from '@renderer/components/AppMenuItem.vue'
import AppMenuItemGroup from '@renderer/components/AppMenuItemGroup.vue'
import { discoveryAPI } from '@renderer/api/assetDiscovery'
import { formatFileSize } from '@renderer/utils/tool'
import { message } from '@renderer/utils/messageManager'
import type { VisualPackAction, VisualPackStatus } from '@core/shared/visualPack'

const { t } = useI18n()
const pack = ref<VisualPackStatus>()

const busy = computed(
  () => pack.value?.state === 'downloading' || pack.value?.state === 'installing'
)
const failed = computed(() => !busy.value && Boolean(pack.value?.error))
const percent = computed(() =>
  pack.value ? Math.floor((pack.value.receivedBytes / pack.value.totalBytes) * 100) : 0
)
const label = computed(() => {
  if (failed.value) return t('assetDiscovery.installFailed')
  return t(
    pack.value?.state === 'installing'
      ? 'assetDiscovery.installingVisual'
      : 'assetDiscovery.downloadingVisual'
  )
})
const detail = computed(() => {
  if (!pack.value) return ''
  if (failed.value) return t(`assetDiscovery.installError.${pack.value.error}`)
  if (pack.value.state === 'installing') return t('assetDiscovery.installingVisual')
  return t('assetDiscovery.installProgress', {
    received: formatFileSize(pack.value.receivedBytes),
    total: formatFileSize(pack.value.totalBytes),
    speed: formatFileSize(Math.round(pack.value.speed ?? 0))
  })
})

function onChanged(next: VisualPackStatus): void {
  const wasBusy = busy.value
  pack.value = next
  if (!wasBusy || busy.value) return
  if (next.error) message.error(t(`assetDiscovery.installError.${next.error}`))
  else if (next.state === 'ready') message.success(t('assetDiscovery.installDone'))
}
async function run(action: VisualPackAction): Promise<void> {
  // 不带资产库：接着装时沿用当初点安装的那个库
  onChanged(await discoveryAPI.visualPack('', action))
}

let unsubscribe: (() => void) | undefined
onMounted(() => {
  unsubscribe = discoveryAPI.onVisualPackChanged(onChanged)
  // 上次没下完的会在启动后自动接着下，进来时可能已经在跑了
  void run('status').catch(() => undefined)
})
onUnmounted(() => unsubscribe?.())
</script>

<template>
  <AppDropdown v-if="busy || failed" placement="topLeft">
    <button type="button" class="visual-pack-row" :class="{ failed }" data-testid="visual-pack-row">
      <PhWarningCircle v-if="failed" class="icon" aria-hidden="true" />
      <PhDownloadSimple v-else class="icon" aria-hidden="true" />
      <span class="label">{{ label }}</span>
      <span v-if="pack?.state === 'downloading'" class="percent">{{ percent }}%</span>
      <span v-if="busy" class="bar" :style="{ width: `${percent}%` }" />
    </button>
    <template #overlay>
      <AppMenu>
        <AppMenuItemGroup :title="detail">
          <AppMenuItem v-if="pack?.canSwitch" item-key="switch" @click="run('switch')">
            {{ t('assetDiscovery.switchSource') }}
          </AppMenuItem>
          <AppMenuItem
            v-if="failed && pack?.state === 'missing'"
            item-key="install"
            @click="run('install')"
          >
            {{ t('assetDiscovery.resumeDownload') }}
          </AppMenuItem>
          <AppMenuItem v-if="pack?.state !== 'installing'" item-key="cancel" @click="run('cancel')">
            {{ t(failed ? 'assetDiscovery.dismiss' : 'assetDiscovery.cancelDownload') }}
          </AppMenuItem>
        </AppMenuItemGroup>
      </AppMenu>
    </template>
  </AppDropdown>
</template>

<style scoped>
.visual-pack-row {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  height: 32px;
  padding: 0 var(--space-4);
  overflow: hidden;
  border: 0;
  background: transparent;
  color: var(--color-text-secondary);
  font: inherit;
  font-size: var(--font-size-sm);
  text-align: left;
  cursor: pointer;
}
.visual-pack-row:hover {
  background: var(--color-bg-surface-hover);
  color: var(--color-text-primary);
}
.visual-pack-row:focus-visible {
  outline: 2px solid var(--color-border-focus);
  outline-offset: -2px;
}
.visual-pack-row.failed {
  color: var(--color-danger-text);
}
.icon {
  flex: none;
}
.label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.percent {
  flex: none;
  font-variant-numeric: tabular-nums;
}
.bar {
  position: absolute;
  bottom: 0;
  left: 0;
  height: 2px;
  background: var(--color-accent-solid);
}
</style>
