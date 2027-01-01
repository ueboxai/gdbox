<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhImage, PhX, PhPause, PhPlay, PhArrowClockwise } from '@phosphor-icons/vue'
import AppButton from '@renderer/components/AppButton.vue'
import AppModal from '@renderer/components/AppModal.vue'
import { confirmDialog } from '@renderer/utils/dialog'
import { formatFileSize } from '@renderer/utils/tool'
import { message } from '@renderer/utils/messageManager'
import { discoveryAPI, discoveryError } from '@renderer/api/assetDiscovery'
import {
  parseAssetQuery,
  removeAssetConstraint,
  type DiscoveryStatus,
  type IndexAction
} from '@core/shared/assetDiscovery'
import type { VisualPackAction, VisualPackStatus } from '@core/shared/visualPack'

const props = defineProps<{ vault: string; keyword: string; reference: string; summary: string }>()
const emit = defineEmits<{
  clear: []
  refresh: []
  pick: [file: File]
  remove: [keyword: string]
  installed: []
}>()
const { t } = useI18n()
const status = ref<DiscoveryStatus>()
const error = ref('')
const setup = ref(false)
const pack = ref<VisualPackStatus>()
const fileInput = ref<HTMLInputElement>()
const working = ref(false)
const conditions = computed(() => parseAssetQuery(props.keyword).constraints)
let timer: ReturnType<typeof setTimeout> | undefined
let active = true
let epoch = 0
async function update(action: IndexAction = 'status'): Promise<void> {
  clearTimeout(timer)
  const token = ++epoch
  working.value = true
  try {
    const next = await discoveryAPI.status(props.vault, action)
    if (!active || token !== epoch) return
    const prev = status.value
    status.value = next
    error.value = next.error ? discoveryError(next.error) : ''
    // 索引途中不重查，免得列表回到第一页；只有等着出图的以图搜图例外
    const firstImages = props.reference && prev && prev.images === 0 && next.images > 0
    if (
      firstImages ||
      (prev?.pending && next.pending === 0) ||
      action === 'disable' ||
      action === 'enable'
    ) {
      emit('refresh')
    }
    if (next.running) timer = setTimeout(() => void update(), 2000)
  } catch (e) {
    if (token === epoch) error.value = discoveryError(e)
  } finally {
    if (token === epoch) working.value = false
  }
}
const percent = computed(() =>
  pack.value ? Math.floor((pack.value.receivedBytes / pack.value.totalBytes) * 100) : 0
)
const installLabel = computed(() => {
  if (!pack.value) return ''
  const { totalBytes, receivedBytes } = pack.value
  return t(receivedBytes ? 'assetDiscovery.installResume' : 'assetDiscovery.install', {
    size: formatFileSize(totalBytes - receivedBytes)
  })
})
/** 工具栏上那个按钮的后半截：没装就提示能装，装的时候报进度 */
const visualLabel = computed(() => {
  if (pack.value?.state === 'downloading')
    return t('assetDiscovery.installPercent', { percent: percent.value })
  if (pack.value?.state === 'installing') return t('assetDiscovery.installing')
  if (status.value?.visual && status.value.installed)
    return t('assetDiscovery.imageCount', { n: status.value.images })
  if (status.value?.installed) return t('assetDiscovery.enable')
  return pack.value?.state === 'missing' ? t('assetDiscovery.installShort') : ''
})
function onPack(next: VisualPackStatus): void {
  const before = pack.value?.state
  pack.value = next
  if (before === next.state || (next.state !== 'ready' && before !== 'ready')) return
  // 装好或卸载了：索引状态和「以图搜图」入口都要跟着变
  void update()
  emit('installed')
}
async function runPack(action: VisualPackAction): Promise<void> {
  try {
    const next = await discoveryAPI.visualPack(props.vault, action)
    if (active) onPack(next)
  } catch (e) {
    error.value = discoveryError(e)
  }
}
/** 安装包近 2 GB，在后台下：弹窗马上关掉，进度在侧边栏底部（layout/components/VisualPackRow.vue） */
function install(): void {
  setup.value = false
  message.info(t('assetDiscovery.installStarted'))
  void runPack('install')
}
function uninstall(): void {
  confirmDialog({
    title: t('assetDiscovery.uninstallTitle'),
    okText: t('assetDiscovery.uninstall'),
    cancelText: t('assetDiscovery.cancel'),
    danger: true,
    onOk: () => runPack('remove')
  })
}
/** 取消下载后留在磁盘上的部分 */
function discard(): void {
  confirmDialog({
    title: t('assetDiscovery.discardTitle'),
    okText: t('assetDiscovery.discard'),
    cancelText: t('assetDiscovery.cancel'),
    danger: true,
    onOk: () => runPack('remove')
  })
}
function openSettings(): void {
  setup.value = true
  void update()
}
function onPick(): void {
  const file = fileInput.value?.files?.[0]
  if (file) emit('pick', file)
  if (fileInput.value) fileInput.value.value = ''
}
let unsubscribe: (() => void) | undefined
onMounted(() => {
  unsubscribe = discoveryAPI.onVisualPackChanged(onPack)
  void update()
  void runPack('status')
})
onBeforeUnmount(() => {
  active = false
  unsubscribe?.()
  clearTimeout(timer)
})
defineExpose({ update })
</script>

<template>
  <section class="discover" :aria-label="t('assetDiscovery.title')">
    <input
      ref="fileInput"
      hidden
      type="file"
      accept="image/png,image/jpeg,image/webp"
      @change="onPick"
    />
    <AppButton v-if="status?.installed" size="small" variant="soft" @click="fileInput?.click()">
      <PhImage />{{ t('assetDiscovery.byImage') }}
    </AppButton>
    <AppButton v-if="reference" size="small" :title="reference" @click="emit('clear')">
      <span class="reference">{{ reference }}</span
      ><PhX />
    </AppButton>
    <AppButton
      v-for="(c, i) in conditions"
      :key="i"
      size="small"
      variant="soft"
      :title="t('assetDiscovery.remove')"
      @click="emit('remove', removeAssetConstraint(keyword, i))"
    >
      {{ c.raw }}<PhX />
    </AppButton>
    <span v-if="summary" role="status">{{ summary }}</span>
    <span v-if="error" role="alert">{{ t(error) }}</span>
    <div class="right">
      <AppButton size="small" variant="text" @click="openSettings">
        {{
          status?.pending
            ? t('assetDiscovery.pending', { n: status.pending })
            : t('assetDiscovery.index')
        }}
        <template v-if="visualLabel">· {{ visualLabel }}</template>
      </AppButton>
      <AppButton
        v-if="status?.pending"
        size="small"
        variant="text"
        :disabled="working"
        :title="t(status.running ? 'assetDiscovery.pause' : 'assetDiscovery.resume')"
        @click="update(status.running ? 'pause' : 'resume')"
      >
        <PhPause v-if="status.running" /><PhPlay v-else />
      </AppButton>
    </div>
    <AppModal v-model:open="setup" :title="t('assetDiscovery.index')" hide-footer>
      <div class="settings">
        <p v-if="status">{{ t('assetDiscovery.coverage', { ...status }) }}</p>
        <p v-if="error" role="alert">{{ t(error) }}</p>
        <p v-if="pack?.error" role="alert">{{ t(`assetDiscovery.installError.${pack.error}`) }}</p>
        <div class="actions">
          <AppButton
            v-if="pack?.state === 'missing' && status && !status.installed"
            variant="primary"
            data-testid="visual-install"
            @click="install"
          >
            {{ installLabel }}
          </AppButton>
          <AppButton
            v-if="status?.visual || status?.installed"
            :disabled="working"
            variant="primary"
            @click="update(status.visual ? 'disable' : 'enable')"
          >
            {{ t(status.visual ? 'assetDiscovery.disable' : 'assetDiscovery.enable') }}
          </AppButton>
          <AppButton :disabled="working" @click="update('rebuild')"
            ><PhArrowClockwise />{{ t('assetDiscovery.rebuild') }}</AppButton
          >
          <AppButton
            v-if="pack?.state === 'ready'"
            data-testid="visual-uninstall"
            @click="uninstall"
          >
            {{ t('assetDiscovery.uninstall') }}
          </AppButton>
          <AppButton
            v-if="pack?.state === 'missing' && pack.receivedBytes"
            data-testid="visual-discard"
            @click="discard"
          >
            {{ t('assetDiscovery.discard') }}
          </AppButton>
        </div>
      </div>
    </AppModal>
  </section>
</template>
<style scoped>
.discover,
.right,
.actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.discover {
  flex-shrink: 0;
  padding: var(--space-2) var(--space-4);
  border-bottom: 1px solid var(--color-border);
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}
.right {
  margin-left: auto;
}
.reference {
  max-width: 16em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.settings {
  display: grid;
  gap: var(--space-3);
  line-height: 1.6;
}
.settings p {
  margin: 0;
}
[role='alert'] {
  color: var(--color-danger-text);
}
</style>
