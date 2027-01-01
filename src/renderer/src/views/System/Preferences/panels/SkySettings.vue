<script setup lang="ts">
/** Sky 的设置和它记住的事 */
import { computed, onMounted, ref, type WritableComputedRef } from 'vue'
import { useI18n } from 'vue-i18n'
import AppButton from '@renderer/components/AppButton.vue'
import AppSegmented from '@renderer/components/AppSegmented.vue'
import AppSwitch from '@renderer/components/AppSwitch.vue'
import { appSettingsAPI } from '@renderer/api/appSettings'
import { aiProviderAPI } from '@renderer/api/aiProvider'
import { skyAPI } from '@renderer/api/desktopVoice'
import { confirmDialog } from '@renderer/utils/dialog'
import { message } from '@renderer/utils/messageManager'
import type { ModelConfig, ProviderView } from '@core/shared/aiProvider'
import { DEFAULT_SKY_SETTINGS, type SkyMemoryView, type SkySettings } from '@core/shared/sky'

const { t } = useI18n()
const settings = ref<SkySettings>({ ...DEFAULT_SKY_SETTINGS })
const store = ref<SkyMemoryView>({ memories: [], routines: [] })
const loaded = ref(false)
const providers = ref<ProviderView[]>([])

async function loadMemory(): Promise<void> {
  try {
    store.value = await skyAPI.memory()
  } catch (error) {
    message.error((error instanceof Error && error.message) || t('profile.voice.sky.loadFailed'))
  }
}

onMounted(async () => {
  settings.value = { ...DEFAULT_SKY_SETTINGS, ...(await appSettingsAPI.getSky()) }
  loaded.value = true
  await Promise.all([
    loadMemory(),
    aiProviderAPI
      .getSettings()
      .then((view) => (providers.value = view.providers.filter(({ kind }) => kind === 'chat')))
      .catch(() => undefined)
  ])
})

async function save(work: () => Promise<void>): Promise<boolean> {
  try {
    await work()
    return true
  } catch (error) {
    message.error((error instanceof Error && error.message) || t('profile.voice.sky.saveFailed'))
    return false
  }
}

function setting<K extends keyof SkySettings>(key: K): WritableComputedRef<SkySettings[K]> {
  return computed<SkySettings[K]>({
    get: () => settings.value[key],
    set: async (value) => {
      const before = settings.value[key]
      settings.value = { ...settings.value, [key]: value }
      if (!(await save(() => appSettingsAPI.setSky({ [key]: value })))) {
        settings.value = { ...settings.value, [key]: before }
      }
    }
  })
}

const micMode = setting('micMode')
const speed = setting('speed')
const scope = setting('scope')
const showInRecording = setting('showInRecording')

const AUTO = ''
function modelChoice(key: 'lookModel' | 'workModel'): WritableComputedRef<string> {
  const stored = setting(key)
  return computed({
    get: () => (stored.value ? `${stored.value.providerId}::${stored.value.modelId}` : AUTO),
    set: (value) => {
      const [providerId, ...rest] = value.split('::')
      stored.value = value === AUTO ? null : { providerId, modelId: rest.join('::') }
    }
  })
}
const lookModel = modelChoice('lookModel')
const workModel = modelChoice('workModel')

const groups = (usable: (model: ModelConfig) => boolean): object[] =>
  providers.value.flatMap(({ id, displayName, models }) => {
    const options = models
      .filter(usable)
      .map((model) => ({ value: `${id}::${model.id}`, label: model.displayName || model.id }))
    return options.length ? [{ label: displayName, options }] : []
  })
const lookOptions = computed(() => [
  { value: AUTO, label: t('profile.voice.sky.modelAuto') },
  ...groups((model) => model.supportsVision === true)
])
const workOptions = computed(() => [
  { value: AUTO, label: t('profile.voice.sky.modelFollow') },
  ...groups((model) => model.supportsTools !== false)
])

const MIC_MODES = ['open', 'hold'] as const
const SPEEDS = ['normal', 'fast'] as const
const SCOPES = ['screen', 'editor'] as const
const label = (option: string): string =>
  t(
    {
      open: 'profile.voice.sky.micOpen',
      hold: 'profile.voice.sky.micHold',
      normal: 'profile.voice.sky.speedNormal',
      fast: 'profile.voice.sky.speedFast',
      screen: 'profile.voice.sky.scopeScreen',
      editor: 'profile.voice.sky.scopeEditor'
    }[option]!
  )

async function editMemory(id: string, text: string): Promise<void> {
  const old = store.value.memories.find((item) => item.id === id)
  if (!old || old.text === text.trim()) return
  await save(() => skyAPI.editMemory(id, text))
  await loadMemory()
}

function clearMemory(): void {
  confirmDialog({
    title: t('profile.voice.sky.clearTitle'),
    content: t('profile.voice.sky.clearContent'),
    okText: t('profile.voice.sky.clear'),
    cancelText: t('common.cancel'),
    danger: true,
    onOk: async () => {
      await save(() => skyAPI.clearMemory())
      await loadMemory()
    }
  })
}

async function forgetRoutine(name: string, project?: string): Promise<void> {
  await save(() => skyAPI.forgetRoutine(name, project))
  await loadMemory()
}
</script>

<template>
  <section class="settings-section">
    <h4 class="section-title">Sky</h4>
    <div class="row">
      <span>{{ $t('profile.voice.sky.lookModel') }}</span>
      <a-select
        v-model:value="lookModel"
        class="model"
        show-search
        option-filter-prop="label"
        :options="lookOptions"
        :aria-label="$t('profile.voice.sky.lookModel')"
      />
    </div>
    <div class="row">
      <span>{{ $t('profile.voice.sky.workModel') }}</span>
      <a-select
        v-model:value="workModel"
        class="model"
        show-search
        option-filter-prop="label"
        :options="workOptions"
        :aria-label="$t('profile.voice.sky.workModel')"
      />
    </div>
    <div class="row">
      <span>{{ $t('profile.voice.sky.mic') }}</span>
      <AppSegmented
        v-model="micMode"
        :options="MIC_MODES"
        :aria-label="$t('profile.voice.sky.mic')"
      >
        <template #default="{ option }">{{ label(option) }}</template>
      </AppSegmented>
    </div>
    <div class="row">
      <span>{{ $t('profile.voice.sky.speed') }}</span>
      <AppSegmented v-model="speed" :options="SPEEDS" :aria-label="$t('profile.voice.sky.speed')">
        <template #default="{ option }">{{ label(option) }}</template>
      </AppSegmented>
    </div>
    <div class="row">
      <span>{{ $t('profile.voice.sky.scope') }}</span>
      <AppSegmented v-model="scope" :options="SCOPES" :aria-label="$t('profile.voice.sky.scope')">
        <template #default="{ option }">{{ label(option) }}</template>
      </AppSegmented>
    </div>
    <div class="row">
      <span>{{ $t('profile.voice.sky.recording') }}</span>
      <AppSwitch
        v-model:checked="showInRecording"
        :disabled="!loaded"
        :aria-label="$t('profile.voice.sky.recording')"
      />
    </div>
    <div class="row">
      <span>{{ $t('profile.voice.sky.memory') }}</span>
      <AppButton
        v-if="store.memories.length"
        variant="text"
        size="small"
        data-testid="clear-memory"
        @click="clearMemory"
      >
        {{ $t('profile.voice.sky.clear') }}
      </AppButton>
      <span v-else class="empty">{{ $t('profile.voice.sky.memoryEmpty') }}</span>
    </div>
    <ul v-if="store.memories.length" class="items">
      <li v-for="item in store.memories" :key="item.id" class="item">
        <a-input
          :default-value="item.text"
          :aria-label="$t('profile.voice.sky.memory')"
          @blur="editMemory(item.id, ($event.target as HTMLInputElement).value)"
          @press-enter="($event.target as HTMLInputElement).blur()"
        />
        <AppButton
          variant="text"
          size="small"
          :aria-label="$t('profile.voice.sky.remove', { name: item.text })"
          @click="editMemory(item.id, '')"
        >
          {{ $t('profile.voice.terms.remove') }}
        </AppButton>
      </li>
    </ul>
    <template v-if="store.routines.length">
      <div class="row">
        <span>{{ $t('profile.voice.sky.routines') }}</span>
      </div>
      <ul class="items">
        <li
          v-for="item in store.routines"
          :key="JSON.stringify([item.project, item.name])"
          class="item"
        >
          <span class="name" :title="item.steps"
            >{{ item.name }}<template v-if="item.project"> · {{ item.project }}</template></span
          >
          <AppButton
            variant="text"
            size="small"
            :aria-label="$t('profile.voice.sky.remove', { name: item.name })"
            @click="forgetRoutine(item.name, item.project)"
          >
            {{ $t('profile.voice.terms.remove') }}
          </AppButton>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped lang="less">
.settings-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

.section-title {
  margin: 0;
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--color-border-subtle);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-primary);
  letter-spacing: 0.02em;
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}

.model {
  width: 240px;
}

.empty {
  color: var(--color-text-muted);
}

.items {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}

.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
