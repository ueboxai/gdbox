<script setup lang="ts">
/**
 * 精简界面的「添加服务商」：先挑一家，再填地址和密钥（官方服务商只填密钥），点连接。
 *
 * 顺序按用户实际在用的：Box Plan（没连时）> 中转站 > 订阅服务 > 本机 > 国内 > 国际 > 自建网关 > 语音识别。
 * 语音识别也列在这里：输入框的语音输入没配模型时会把人带到这一页。
 * Box Plan 不在这里连，点了交回设置页顶部的套餐卡片去走它自己的登录。
 *
 * 中转站走主进程 relayConnect：拉模型列表、按端点类型拆来源、给空着的角色挑模型。
 * 拉不到列表时就地改问一个模型 ID。官方服务商走原来的草稿：测通了才存，存了自动绑主模型。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import AppButton from '@renderer/components/AppButton.vue'
import AppModal from '@renderer/components/AppModal.vue'
import { message } from '@renderer/utils/messageManager'
import { aiProviderAPI } from '@renderer/api/aiProvider'
import { isPlanProvider } from '@core/shared/creatorPlan'
import { isBuiltinProvider, type CatalogEntry } from '@core/shared/aiProvider'
import { TAB_SECTIONS, isLocalEntry, sectionOf, type SectionKey } from './providerCatalogSections'
import type { AiProvidersState } from './useAiProviders'
import { describeProbeFailure } from './probeCopy'
import { catalogLogoUrl, logoFallbackText } from './providerLogos'
import { splitRelayPaste } from './simpleModelConfig'

const props = defineProps<{ open: boolean; state: AiProvidersState }>()
const emit = defineEmits<{
  'update:open': [value: boolean]
  added: [providerIds: string[]]
  plan: []
}>()

const { t } = useI18n()

type Step = 'pick' | 'relay' | 'official'
const step = ref<Step>('pick')
const keyword = ref('')
const entry = ref<CatalogEntry | null>(null)
const baseUrl = ref('')
const apiKey = ref('')
const modelId = ref('')
const needsModelId = ref(false)
const busy = ref(false)
const error = ref('')

/** 设备码登录（Kimi）要把那串码给用户看，否则浏览器那边输不了、这边一直等 */
const devicePrompt = ref<{ userCode: string; verificationUri: string } | null>(null)
const authorizing = computed(() => props.state.authorizing.value)

let stopDeviceCode: (() => void) | null = null
onMounted(() => {
  // 订阅失败不能抛：onMounted 里抛出会卡住整个界面的更新（见 ApiKeyField.vue）
  try {
    stopDeviceCode =
      window.api.aiProvider.onOAuthDeviceCode?.((prompt) => {
        devicePrompt.value = prompt
      }) ?? null
  } catch (error) {
    console.error('[AI 助手] 设备码事件订阅失败:', error)
  }
})
onUnmounted(() => {
  stopDeviceCode?.()
  if (authorizing.value) void props.state.cancelOAuth()
})

/** 等浏览器登录时关弹窗、点返回、点取消，都是放弃这次登录 */
async function cancelLogin(): Promise<void> {
  devicePrompt.value = null
  if (authorizing.value) await props.state.cancelOAuth()
}

watch(
  () => props.open,
  (open) => {
    if (!open) {
      void cancelLogin()
      return
    }
    step.value = 'pick'
    keyword.value = ''
    reset()
  }
)

function reset(): void {
  entry.value = null
  baseUrl.value = ''
  apiKey.value = ''
  modelId.value = ''
  needsModelId.value = false
  error.value = ''
}

const officialEntries = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return props.state.catalog.value.filter(
    (item) =>
      (item.kind === 'chat' || item.kind === 'stt') &&
      !isBuiltinProvider(item.id) &&
      !isPlanProvider(item.id) &&
      (!q || item.displayName.toLowerCase().includes(q) || item.id.includes(q))
  )
})

/** 按完整目录的分区分组（订阅服务排第一），分区标题和完整界面用同一套 */
const officialGroups = computed(() =>
  [...TAB_SECTIONS.chat, 'stt' as const]
    .map((key: SectionKey) => ({
      key,
      entries: officialEntries.value.filter((item) => sectionOf(item) === key)
    }))
    .filter((group) => group.entries.length > 0)
)

function matches(...names: string[]): boolean {
  const q = keyword.value.trim().toLowerCase()
  return !q || names.some((name) => name.toLowerCase().includes(q))
}

const relayVisible = computed(() => matches(t('aiProvider.simple.relay'), 'relay'))

/** 已经连了 Box Plan 就不再列：它在设置页顶部有自己的卡片 */
const planVisible = computed(
  () =>
    !props.state.providers.value.some((provider) => isPlanProvider(provider.id)) &&
    matches(t('aiProvider.creatorPlan.title'), t('aiProvider.simple.planKeyword'))
)

function pickPlan(): void {
  emit('plan')
}

function pickRelay(): void {
  reset()
  step.value = 'relay'
}

function pickOfficial(item: CatalogEntry): void {
  reset()
  entry.value = item
  if (isLocalEntry(item)) baseUrl.value = item.baseUrl
  step.value = 'official'
}

/** 只有测连通、保存这种几秒就完的不让打断；等浏览器登录随时可以放弃 */
const locked = computed(() => busy.value && !authorizing.value)

function back(): void {
  if (locked.value) return
  void cancelLogin()
  reset()
  step.value = 'pick'
}

function close(): void {
  if (locked.value) return
  void cancelLogin()
  emit('update:open', false)
}

/** 粘贴一段同时带地址和密钥的文字：两栏一起填 */
function handlePaste(event: ClipboardEvent): void {
  const parts = splitRelayPaste(event.clipboardData?.getData('text') ?? '')
  if (!parts) return
  event.preventDefault()
  baseUrl.value = parts.baseUrl
  apiKey.value = parts.apiKey
}

const canConnect = computed(() => {
  if (busy.value) return false
  if (step.value === 'relay') {
    return !!baseUrl.value.trim() && (!needsModelId.value || !!modelId.value.trim())
  }
  if (step.value === 'official' && entry.value && isLocalEntry(entry.value)) {
    return !!baseUrl.value.trim()
  }
  if (step.value === 'official' && entry.value?.requiresApiKey && !entry.value.supportsOAuth) {
    return !!apiKey.value.trim()
  }
  return true
})

async function connectRelay(): Promise<void> {
  busy.value = true
  error.value = ''
  try {
    const result = await aiProviderAPI.relayConnect({
      baseUrl: baseUrl.value.trim(),
      apiKey: apiKey.value.trim(),
      ...(needsModelId.value ? { modelId: modelId.value.trim() } : {})
    })
    if (!result.ok) {
      if (result.needsModelId && !needsModelId.value) {
        needsModelId.value = true
        return
      }
      error.value =
        result.error.code === 'unreachable' && !/^https?:\/\//i.test(baseUrl.value.trim())
          ? t('aiProvider.simple.baseUrlInvalid')
          : describeProbeFailure(result.error)
      return
    }
    emit('added', result.data.providerIds)
  } finally {
    busy.value = false
  }
}

async function connectOfficial(): Promise<void> {
  const item = entry.value
  if (!item) return
  busy.value = true
  error.value = ''
  try {
    props.state.startCreate(item)
    const draft = props.state.draft.value
    if (!draft) return

    if (item.supportsOAuth) {
      devicePrompt.value = null
      const login = await props.state.oauthLogin(item.oauthProvider ?? item.id)
      devicePrompt.value = null
      if (!login.ok) {
        if (!login.cancelled) error.value = login.error || t('aiProvider.probe.unknown')
        return
      }
      if (!login.saved) {
        const saved = await props.state.save()
        if (!saved.ok) {
          error.value = saved.error || t('aiProvider.messages.saveFailed')
          return
        }
      }
      const provider = props.state.providers.value.find((p) => p.id === draft.id)
      if (!props.state.roles.value.chat && provider?.models[0]) {
        await props.state.setRole('chat', {
          providerId: provider.id,
          modelId: provider.models[0].id
        })
      }
      emit('added', [draft.id])
      return
    }

    draft.apiKeyInput = apiKey.value.trim()
    if (isLocalEntry(item)) draft.baseUrl = baseUrl.value.trim()
    const firstModel = draft.models[0]?.id
    if (firstModel) {
      const probe = await props.state.test(firstModel)
      if (!probe.ok) {
        error.value = describeProbeFailure(probe.error)
        return
      }
    } else {
      // Ollama 这类本机服务和网关，目录里没有预置模型：现问它有哪些。
      // 地址、密钥不对也在这一步看出来，不存一个用不了的空壳
      const listed = await props.state.importModels()
      if (!listed.ok || draft.models.length === 0) {
        error.value = describeProbeFailure(listed.error ?? { code: 'listEmpty' })
        return
      }
    }
    const saved = await props.state.save()
    if (!saved.ok) {
      error.value = saved.error || t('aiProvider.messages.saveFailed')
      return
    }
    // 添加语音识别就是为了用它，不用再去「默认模型」里选一遍；已经选了别家的不动
    if (item.kind === 'stt' && firstModel && !props.state.roles.value.stt) {
      await props.state.setRole('stt', { providerId: draft.id, modelId: firstModel })
    }
    emit('added', [draft.id])
  } finally {
    busy.value = false
  }
}

function connect(): void {
  if (!canConnect.value) return
  void (step.value === 'relay' ? connectRelay() : connectOfficial())
}

async function copyCode(): Promise<void> {
  if (!devicePrompt.value) return
  await navigator.clipboard.writeText(devicePrompt.value.userCode)
  message.success(t('aiProvider.messages.codeCopied'))
}

const connectLabel = computed(() => {
  if (step.value === 'official' && entry.value?.supportsOAuth) {
    return busy.value ? t('aiProvider.simple.loggingIn') : t('aiProvider.simple.login')
  }
  return busy.value ? t('aiProvider.simple.connecting') : t('aiProvider.simple.connect')
})
</script>

<template>
  <AppModal
    :open="open"
    hide-footer
    :width="560"
    centered
    destroy-on-close
    @cancel="close"
    @update:open="!$event && close()"
  >
    <template #title>
      <span v-if="step === 'pick'">{{ $t('aiProvider.simple.addTitle') }}</span>
      <span v-else class="title-step">
        <button
          type="button"
          class="title-back"
          :disabled="locked"
          :aria-label="$t('aiProvider.simple.back')"
          @click="back"
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path
              d="M10 3 5 8l5 5"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
        <img
          v-if="entry && catalogLogoUrl(entry.id)"
          :src="catalogLogoUrl(entry.id)"
          class="logo mono"
          alt=""
          aria-hidden="true"
        />
        <span>{{ step === 'relay' ? $t('aiProvider.simple.relay') : entry?.displayName }}</span>
      </span>
    </template>

    <div v-if="step === 'pick'" class="pick">
      <input
        v-model="keyword"
        type="text"
        class="field-input"
        :placeholder="$t('aiProvider.simple.searchPlaceholder')"
      />
      <div class="list-scroll">
        <button
          v-if="planVisible"
          type="button"
          class="row relay"
          data-testid="pick-plan"
          @click="pickPlan"
        >
          <span class="logo tile">
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path
                d="M2.5 5.5 8 2.5l5.5 3v5L8 13.5l-5.5-3zM2.5 5.5 8 8.5l5.5-3M8 8.5v5"
                fill="none"
                stroke="currentColor"
                stroke-width="1.4"
                stroke-linejoin="round"
              />
            </svg>
          </span>
          <span class="row-name">{{ $t('aiProvider.creatorPlan.title') }}</span>
          <svg class="chevron" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path
              d="m6 3 5 5-5 5"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
        <button
          v-if="relayVisible"
          type="button"
          class="row relay"
          data-testid="pick-relay"
          @click="pickRelay"
        >
          <span class="logo tile">
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path
                d="M6.5 9.5 9.5 6.5M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 0 1 4.5 9l1-1"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
              />
            </svg>
          </span>
          <span class="row-name">{{ $t('aiProvider.simple.relay') }}</span>
          <svg class="chevron" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path
              d="m6 3 5 5-5 5"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
        <template v-for="group in officialGroups" :key="group.key">
          <div class="group-title" :data-section="group.key">
            {{ $t(`aiProvider.catalog.group.${group.key}`) }}
          </div>
          <div class="grid">
            <button
              v-for="item in group.entries"
              :key="item.id"
              type="button"
              class="row"
              :data-entry-id="item.id"
              :title="item.displayName"
              @click="pickOfficial(item)"
            >
              <img
                v-if="catalogLogoUrl(item.id)"
                :src="catalogLogoUrl(item.id)"
                class="logo mono"
                alt=""
                aria-hidden="true"
              />
              <span v-else class="logo tile">{{ logoFallbackText(item.displayName) }}</span>
              <span class="row-name">{{ item.displayName }}</span>
            </button>
          </div>
        </template>
        <div v-if="!officialGroups.length && !relayVisible && !planVisible" class="empty">
          {{ $t('aiProvider.simple.noMatch') }}
        </div>
      </div>
    </div>

    <form v-else class="form" @submit.prevent="connect">
      <template v-if="step === 'relay'">
        <template v-if="needsModelId">
          <div class="keyline">{{ baseUrl }}</div>
          <div class="notice">{{ $t('aiProvider.simple.needModelId') }}</div>
          <label class="field">
            <span class="field-label">{{ $t('aiProvider.simple.modelId') }}</span>
            <input
              v-model="modelId"
              type="text"
              class="field-input"
              placeholder="claude-opus-5-5"
              data-testid="relay-model-id"
            />
          </label>
        </template>
        <template v-else>
          <label class="field">
            <span class="field-label">{{ $t('aiProvider.simple.baseUrl') }}</span>
            <input
              v-model="baseUrl"
              type="text"
              class="field-input"
              placeholder="https://api.example.com"
              data-testid="relay-base-url"
              @paste="handlePaste"
            />
          </label>
          <label class="field">
            <span class="field-label">{{ $t('aiProvider.simple.apiKey') }}</span>
            <input
              v-model="apiKey"
              type="password"
              class="field-input"
              placeholder="sk-..."
              autocomplete="off"
              data-testid="relay-api-key"
              @paste="handlePaste"
            />
          </label>
        </template>
      </template>

      <label v-if="step === 'official' && entry && isLocalEntry(entry)" class="field">
        <span class="field-label field-label-row">
          {{ $t('aiProvider.simple.baseUrl') }}
          <a
            v-if="entry.apiKeyUrl"
            class="link"
            :href="entry.apiKeyUrl"
            target="_blank"
            rel="noreferrer"
          >
            {{ $t('aiProvider.simple.installGuide') }} ↗
          </a>
        </span>
        <input
          v-model="baseUrl"
          type="text"
          class="field-input"
          :placeholder="entry.baseUrl"
          data-testid="local-base-url"
        />
      </label>
      <template v-if="entry && !entry.supportsOAuth && entry.requiresApiKey">
        <label class="field">
          <span class="field-label field-label-row">
            {{ $t('aiProvider.simple.apiKey') }}
            <a
              v-if="entry.apiKeyUrl"
              class="link"
              :href="entry.apiKeyUrl"
              target="_blank"
              rel="noreferrer"
            >
              {{ $t('aiProvider.simple.getKey') }} ↗
            </a>
          </span>
          <input
            v-model="apiKey"
            type="password"
            class="field-input"
            placeholder="sk-..."
            autocomplete="off"
          />
        </label>
      </template>

      <div v-if="devicePrompt" class="device">
        <span>{{ $t('aiProvider.device.desc') }}</span>
        <button type="button" class="device-code" @click="copyCode">
          {{ devicePrompt.userCode }}
        </button>
        <code class="keyline">{{ devicePrompt.verificationUri }}</code>
      </div>

      <div v-if="error" class="error" role="alert">{{ error }}</div>
      <div class="actions">
        <AppButton
          v-if="authorizing"
          variant="default"
          data-testid="cancel-login"
          @click="cancelLogin"
        >
          {{ $t('aiProvider.simple.cancel') }}
        </AppButton>
        <AppButton variant="primary" html-type="submit" :loading="busy" :disabled="!canConnect">
          {{ connectLabel }}
        </AppButton>
      </div>
    </form>
  </AppModal>
</template>

<style scoped>
.pick,
.form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.field-label-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.field-input {
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg-sunken);
  color: var(--color-text-primary);
  font: inherit;
  outline: none;
}

.field-input:focus {
  border-color: var(--color-accent-border);
}

.list-scroll {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 420px;
  margin: 0 -8px;
  padding: 0 8px;
  overflow-x: hidden;
  overflow-y: auto;
}

.group-title {
  margin: 12px 0 4px;
  padding: 0 10px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px 8px;
}

.row {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  min-width: 0;
  height: 40px;
  padding: 0 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--color-text-primary);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.row:hover,
.row:focus-visible {
  background: var(--color-bg-surface-hover);
  outline: none;
}

.row.relay {
  height: 48px;
  border: 1px solid var(--color-border);
  font-weight: 600;
}

.row.relay:hover {
  border-color: var(--color-accent-border);
}

.row-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chevron {
  flex: none;
  color: var(--color-text-muted);
}

.logo {
  flex: none;
  width: 20px;
  height: 20px;
  object-fit: contain;
}

/* 厂商图标是单色字形：按明暗主题校成黑 / 白（同 ProviderCatalogModal 的写法和坑） */
.logo.mono {
  filter: brightness(0);
}

[data-theme='dark'] .logo.mono {
  filter: brightness(0) invert(1);
}

.logo.tile {
  display: grid;
  place-items: center;
  border-radius: 6px;
  background: var(--color-bg-surface-hover);
  color: var(--color-text-secondary);
  font-size: 11px;
  font-weight: 600;
}

.empty {
  padding: 24px 0;
  text-align: center;
  font-size: 13px;
  color: var(--color-text-muted);
}

.title-step {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.title-back {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  margin-left: -4px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.title-back:hover:not(:disabled) {
  background: var(--color-bg-surface-hover);
  color: var(--color-text-primary);
}

.keyline {
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  color: var(--color-text-secondary);
}

.notice {
  font-size: 12px;
  color: var(--color-warning-text);
}

.link {
  font-size: 12px;
  color: var(--color-accent-text);
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.device {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
  color: var(--color-text-secondary);
}

.device-code {
  padding: 6px 14px;
  border: 1px dashed var(--color-border);
  border-radius: 8px;
  background: var(--color-bg-sunken);
  color: var(--color-text-primary);
  font-family: var(--font-mono, monospace);
  font-size: 18px;
  letter-spacing: 2px;
  cursor: pointer;
}

.error {
  font-size: 12px;
  line-height: 1.6;
  color: var(--color-danger-text);
  white-space: pre-wrap;
}
</style>
