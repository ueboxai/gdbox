<script setup lang="ts">
/** 「语音识别」选了内置的那个时，这一行下面的模型状态：下载、改用已有的、移除 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import AppButton from '@renderer/components/AppButton.vue'
import AppProgress from '@renderer/components/AppProgress.vue'
import { builtinSttAPI } from '@renderer/api/builtinStt'
import { downloadPercent, remainingSize } from '@renderer/composables/builtinSttDownload'
import { confirmDialog } from '@renderer/utils/dialog'
import { message } from '@renderer/utils/messageManager'
import type { BuiltinSttStatus } from '@core/shared/builtinStt'

const { t } = useI18n()
const status = ref<BuiltinSttStatus | null>(null)

let unsubscribe: (() => void) | null = null
onMounted(async () => {
  unsubscribe = builtinSttAPI.onChanged((next) => {
    status.value = next
  })
  status.value = await builtinSttAPI.status()
})
onUnmounted(() => unsubscribe?.())

const downloadLabel = computed(() => {
  if (!status.value) return ''
  return t(
    status.value.receivedBytes ? 'builtinStt.resumeWithSize' : 'builtinStt.downloadWithSize',
    {
      size: remainingSize(status.value)
    }
  )
})

async function useFolder(): Promise<void> {
  const result = await builtinSttAPI.useFolder()
  if (result.ok) status.value = result.status
  else if (result.reason === 'no-model') message.warning(t('builtinStt.noModelInFolder'))
}

function remove(): void {
  // 自己的文件夹只是不再使用，里面的文件不动，不用再确认一次
  if (status.value?.folder) {
    void builtinSttAPI.remove()
    return
  }
  confirmDialog({
    title: t('builtinStt.removeTitle'),
    okText: t('builtinStt.remove'),
    cancelText: t('builtinStt.cancel'),
    danger: true,
    onOk: () => builtinSttAPI.remove()
  })
}
</script>

<template>
  <div v-if="status" class="builtin-stt" :data-state="status.state">
    <div v-if="status.error" class="error" role="alert">
      {{ $t(`builtinStt.error.${status.error}`) }}
    </div>
    <div v-if="status.folder" class="folder" :title="status.folder">{{ status.folder }}</div>
    <div class="line">
      <template v-if="status.state === 'downloading'">
        <AppProgress :percent="downloadPercent(status)" size="small" class="progress" />
        <AppButton size="small" variant="soft" @click="builtinSttAPI.cancel()">
          {{ $t('builtinStt.cancel') }}
        </AppButton>
      </template>
      <template v-else-if="status.state === 'missing'">
        <span v-if="!status.error" class="missing">{{ $t('builtinStt.missing') }}</span>
        <AppButton
          size="small"
          variant="soft"
          data-testid="builtin-stt-download"
          @click="builtinSttAPI.download()"
        >
          {{ downloadLabel }}
        </AppButton>
        <AppButton size="small" variant="soft" data-testid="builtin-stt-folder" @click="useFolder">
          {{ $t('builtinStt.useFolder') }}
        </AppButton>
      </template>
      <template v-else>
        <span v-if="!status.error" class="ready">{{ $t('builtinStt.ready') }}</span>
        <AppButton size="small" variant="soft" data-testid="builtin-stt-remove" @click="remove">
          {{ $t('builtinStt.remove') }}
        </AppButton>
      </template>
    </div>
  </div>
</template>

<style scoped>
.builtin-stt {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin-top: var(--space-2);
  font-size: var(--font-size-sm);
  line-height: 1.6;
}

.line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.progress {
  flex: 1;
  min-width: 120px;
  max-width: 240px;
}

.folder {
  overflow: hidden;
  color: var(--color-text-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ready {
  color: var(--color-success-text);
}

.missing,
.error {
  color: var(--color-danger-text);
}
</style>
