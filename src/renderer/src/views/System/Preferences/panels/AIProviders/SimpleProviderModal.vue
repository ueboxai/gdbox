<script setup lang="ts">
/**
 * 精简界面里点开一张服务商卡片：看模型和它们的状态、换密钥、删除。
 *
 * 一张卡片可能是同一个中转站拆出来的好几个来源（见 simpleModelConfig.ts），
 * 模型按用途分组列在一起。列表只看状态、没有开关：模型连上就都能选，用到时才测。
 * 要逐项改参数去高级界面。
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import AppButton from '@renderer/components/AppButton.vue'
import AppModal from '@renderer/components/AppModal.vue'
import { aiProviderAPI } from '@renderer/api/aiProvider'
import { confirmDialog } from '@renderer/utils/dialog'
import { message } from '@renderer/utils/messageManager'
import type { ModelCheckupView, ModelRole, ProviderKind } from '@core/shared/aiProvider'
import type { AiProvidersState } from './useAiProviders'
import { describeProbeFailure } from './probeCopy'
import { Z_CONFIRM } from './modalLayers'
import { checkupState, findCheckup, type SourceGroup } from './simpleModelConfig'
import { useModelConfigMode } from './useModelConfigMode'

const props = defineProps<{
  group: SourceGroup | null
  state: AiProvidersState
  checkups: ModelCheckupView[]
}>()
const emit = defineEmits<{ close: []; changed: [] }>()

const { t } = useI18n()
const { setMode } = useModelConfigMode()

const search = ref('')
const editingKey = ref(false)
const newKey = ref('')
const keyBusy = ref(false)
const keyError = ref('')

watch(
  () => props.group?.key,
  () => {
    search.value = ''
    editingKey.value = false
    newKey.value = ''
    keyError.value = ''
  }
)

const oauth = computed(() => props.group?.providers.some((p) => p.apiKey.kind === 'oauth') ?? false)
const keyless = computed(
  () => props.group?.providers.every((p) => p.apiKey.kind === 'none') ?? false
)
const hasKey = computed(
  () => props.group?.providers.every((p) => p.apiKey.kind === 'none' || p.apiKey.hasKey) ?? false
)

interface Row {
  providerId: string
  modelId: string
  name: string
  kind: ProviderKind
  tags: ModelRole[]
}

const KIND_ORDER: ProviderKind[] = ['chat', 'image', 'embedding']
const TAGGED_ROLES: ModelRole[] = ['chat', 'image', 'embedding', 'vision', 'summary', 'video']

const rows = computed<Row[]>(() => {
  const group = props.group
  if (!group) return []
  const roles = props.state.roles.value
  return group.providers.flatMap((provider) =>
    provider.models.map((model) => ({
      providerId: provider.id,
      modelId: model.id,
      name: model.displayName || model.id,
      kind: provider.kind,
      tags: TAGGED_ROLES.filter(
        (role) => roles[role]?.providerId === provider.id && roles[role]?.modelId === model.id
      )
    }))
  )
})

const sections = computed(() => {
  const q = search.value.trim().toLowerCase()
  const matched = rows.value.filter(
    (row) => !q || row.name.toLowerCase().includes(q) || row.modelId.toLowerCase().includes(q)
  )
  const kinds = [...new Set(rows.value.map((row) => row.kind))].sort((a, b) => rank(a) - rank(b))
  return kinds
    .map((kind) => ({
      kind,
      rows: matched
        .filter((row) => row.kind === kind)
        // 在用的排前面，其余按名称
        .sort(
          (a, b) =>
            Number(b.tags.length > 0) - Number(a.tags.length > 0) || a.name.localeCompare(b.name)
        )
    }))
    .filter((section) => section.rows.length > 0)
})

function rank(kind: ProviderKind): number {
  const at = KIND_ORDER.indexOf(kind)
  return at < 0 ? KIND_ORDER.length : at
}

function kindLabel(kind: ProviderKind): string {
  if (kind === 'video') return t('aiProvider.field.kinds.video')
  return KIND_ORDER.includes(kind)
    ? t(`aiProvider.simple.groups.${kind}`)
    : t('aiProvider.simple.groups.other')
}

function statusOf(row: Row): 'ok' | 'notools' | 'fail' | null {
  if (row.kind !== 'chat') return null
  return checkupState(findCheckup(props.checkups, row.providerId, row.modelId))
}

function failureOf(row: Row): string {
  const checkup = findCheckup(props.checkups, row.providerId, row.modelId)
  return checkup?.failure ? describeProbeFailure(checkup.failure) : ''
}

async function changeKey(): Promise<void> {
  const group = props.group
  const key = newKey.value.trim()
  if (!group || !key) return
  keyBusy.value = true
  keyError.value = ''
  try {
    if (group.relayRoot) {
      let result = await aiProviderAPI.relayConnect({ baseUrl: group.relayRoot, apiKey: key })
      // 这个中转站拉不到列表（当初是填模型 ID 配的）：拿现有的一个模型来验
      if (!result.ok && result.needsModelId && rows.value[0]) {
        result = await aiProviderAPI.relayConnect({
          baseUrl: group.relayRoot,
          apiKey: key,
          modelId: rows.value[0].modelId
        })
      }
      if (!result.ok) {
        keyError.value = `${describeProbeFailure(result.error)}${t('aiProvider.simple.keyStillOld')}`
        return
      }
    } else {
      const provider = group.providers[0]
      props.state.selectProvider(provider.id)
      const draft = props.state.draft.value
      if (!draft) return
      draft.apiKeyInput = key
      if (provider.models[0]) {
        const probe = await props.state.test(provider.models[0].id)
        if (!probe.ok) {
          // 草稿里还留着没测通的密钥，换回存着的那份：不然进高级设置点保存会把它存进去
          props.state.selectProvider(provider.id)
          keyError.value = `${describeProbeFailure(probe.error)}${t('aiProvider.simple.keyStillOld')}`
          return
        }
      }
      const saved = await props.state.save()
      if (!saved.ok) {
        keyError.value = saved.error || t('aiProvider.messages.saveFailed')
        return
      }
    }
    await props.state.load()
    editingKey.value = false
    newKey.value = ''
    message.success(t('aiProvider.simple.keyUpdated'))
    emit('changed')
  } finally {
    keyBusy.value = false
  }
}

function remove(): void {
  const group = props.group
  if (!group) return
  const ids = new Set(group.providers.map((p) => p.id))
  const roles = props.state.roles.value
  const lost = (Object.keys(roles) as ModelRole[])
    .filter((role) => role !== 'agent' && roles[role] && ids.has(roles[role]!.providerId))
    .map((role) => t(`aiProvider.roles.${role}`))
  confirmDialog({
    title: t('aiProvider.simple.deleteTitle', { name: group.name }),
    content: lost.length
      ? t('aiProvider.simple.deleteRoles', { roles: lost.join('、') })
      : undefined,
    okText: t('aiProvider.delete.ok'),
    cancelText: t('aiProvider.delete.cancel'),
    danger: true,
    focusCancel: true,
    zIndex: Z_CONFIRM,
    onOk: async () => {
      for (const provider of group.providers) {
        const result = await props.state.remove(provider.id)
        if (!result.ok) {
          message.error(result.error || t('aiProvider.messages.deleteFailed'))
          return
        }
      }
      emit('close')
    }
  })
}

function openAdvanced(): void {
  emit('close')
  setMode('advanced')
}
</script>

<template>
  <AppModal
    :open="group !== null"
    :title="group?.name ?? ''"
    hide-footer
    :width="640"
    centered
    @cancel="emit('close')"
    @update:open="!$event && emit('close')"
  >
    <div v-if="group" class="body">
      <div v-if="oauth" class="keyline">{{ $t('aiProvider.simple.loggedIn') }}</div>
      <template v-else-if="!keyless">
        <div v-if="!editingKey" class="keyline">
          <code v-if="group.relayRoot">{{ group.relayRoot }}</code>
          <span>{{ $t('aiProvider.simple.apiKey') }}</span>
          <span :class="hasKey ? 'ok' : 'warn'">
            {{ hasKey ? $t('aiProvider.list.keyReady') : $t('aiProvider.list.keyMissing') }}
          </span>
          <button type="button" class="link" @click="editingKey = true">
            {{ $t('aiProvider.simple.changeKey') }}
          </button>
        </div>
        <form v-else class="key-edit" @submit.prevent="changeKey">
          <span class="field-label">{{ $t('aiProvider.simple.newKey') }}</span>
          <div class="inline">
            <input
              v-model="newKey"
              type="password"
              class="field-input"
              autocomplete="off"
              data-testid="new-key"
            />
            <AppButton
              variant="primary"
              html-type="submit"
              :loading="keyBusy"
              :disabled="!newKey.trim()"
            >
              {{ keyBusy ? $t('aiProvider.simple.connecting') : $t('aiProvider.simple.connect') }}
            </AppButton>
            <AppButton :disabled="keyBusy" @click="editingKey = false">{{
              $t('aiProvider.simple.cancel')
            }}</AppButton>
          </div>
          <div v-if="keyError" class="error" role="alert">{{ keyError }}</div>
        </form>
      </template>

      <input
        v-if="rows.length > 10"
        v-model="search"
        type="text"
        class="field-input"
        :placeholder="$t('aiProvider.simple.searchModels')"
      />

      <div class="sections">
        <div v-for="section in sections" :key="section.kind" class="section">
          <div v-if="sections.length > 1 || section.kind !== 'chat'" class="section-title">
            {{ kindLabel(section.kind) }}
          </div>
          <div class="models">
            <div
              v-for="row in section.rows"
              :key="`${row.providerId}::${row.modelId}`"
              class="model-row"
              :title="row.modelId"
            >
              <span class="model-name">{{ row.name }}</span>
              <span v-for="tag in row.tags" :key="tag" class="tag">{{
                $t(`aiProvider.roles.${tag}`)
              }}</span>
              <span class="spacer" />
              <span
                v-if="statusOf(row)"
                class="status"
                :class="statusOf(row)"
                :title="failureOf(row)"
              >
                {{ $t(`aiProvider.simple.status.${statusOf(row)}`) }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div class="footer">
        <button type="button" class="link muted" @click="openAdvanced">
          {{ $t('aiProvider.simple.advancedLink') }}
        </button>
        <button type="button" class="link danger" @click="remove">
          {{ $t('aiProvider.simple.delete') }}
        </button>
      </div>
    </div>
  </AppModal>
</template>

<style scoped>
.body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.keyline {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.keyline code {
  color: var(--color-text-primary);
  font-family: var(--font-mono, monospace);
}

.keyline .ok {
  color: var(--color-success-text);
}

.keyline .warn {
  color: var(--color-danger-text);
}

.key-edit {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  font-size: 12px;
  color: var(--color-text-muted);
}

.inline {
  display: flex;
  align-items: center;
  gap: 8px;
}

.field-input {
  flex: 1;
  height: 34px;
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

.sections {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: 420px;
  overflow: auto;
}

.section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.section-title {
  font-size: 12px;
  color: var(--color-text-muted);
}

.models {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  overflow: hidden;
}

.model-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  padding: 6px 12px;
  font-size: 13px;
  color: var(--color-text-primary);
}

.model-row + .model-row {
  border-top: 1px solid var(--color-border-subtle);
}

.model-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tag {
  flex: none;
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 11px;
  background: var(--color-accent-bg);
  color: var(--color-accent-text);
}

.spacer {
  flex: 1;
}

.status {
  flex: none;
  font-size: 12px;
}

.status.ok {
  color: var(--color-success-text);
}

.status.notools {
  color: var(--color-warning-text);
}

.status.fail {
  color: var(--color-danger-text);
}

.footer {
  display: flex;
  justify-content: space-between;
}

.link {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-accent-text);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.link.muted {
  color: var(--color-text-muted);
}

.link.danger {
  color: var(--color-danger-text);
}

.error {
  font-size: 12px;
  line-height: 1.6;
  color: var(--color-danger-text);
  white-space: pre-wrap;
}
</style>
