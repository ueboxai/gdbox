<script setup lang="ts">
/**
 * 设置「模型」页的精简界面（默认）。原来那套逐项可改的在 AIProviderSettings.vue，页头右上角切换。
 *
 * 只问用户知道的：用哪家、密钥、（中转站）地址。用途、协议、规格由主进程按中转站给的端点类型
 * 和内置目录定；空着的角色连接时自动挑模型配好（见主进程 relaySetup.ts）。
 * 换主模型时先体检选中的那个（能调工具才换），结论和团队页共用一份缓存。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import AppModal from '@renderer/components/AppModal.vue'
import { message } from '@renderer/utils/messageManager'
import { aiProviderAPI } from '@renderer/api/aiProvider'
import { isPlanProvider } from '@core/shared/creatorPlan'
import {
  isBuiltinProvider,
  bindingSeesImages,
  MODEL_ROLES,
  modelLabelWithBadge,
  type ModelCheckupView,
  type ModelRole,
  type ProviderLinkPreview
} from '@core/shared/aiProvider'
import { BUILTIN_STT_PROVIDER_ID } from '@core/shared/builtinStt'
import BuiltinSttModels from './BuiltinSttModels.vue'
import CreatorPlanCard from './CreatorPlanCard.vue'
import SimpleAddProviderModal from './SimpleAddProviderModal.vue'
import SimpleProviderModal from './SimpleProviderModal.vue'
import {
  filterModelOptionsForRole,
  modelOptionLabel,
  useAiProviders,
  type ModelOption
} from './useAiProviders'
import { useLocalServices } from './useLocalServices'
import { describeProbeFailure } from './probeCopy'
import { modelSwitchBlocker } from './modelSwitchCheck'
import {
  checkupState,
  findCheckup,
  groupSources,
  hostOf,
  isRelayProvider,
  type SourceGroup
} from './simpleModelConfig'

const { t } = useI18n()
const state = useAiProviders()
const { catalog, providers, roles, encryptionAvailable } = state

const checkups = ref<ModelCheckupView[]>([])
const showAdd = ref(false)
const openGroupKey = ref<string | null>(null)
const showOtherRoles = ref(false)
const planCard = ref<InstanceType<typeof CreatorPlanCard> | null>(null)
const planCardEl = ref<HTMLElement | null>(null)

async function refreshCheckups(): Promise<void> {
  checkups.value = await aiProviderAPI.checkups().catch(() => [])
}

const localServices = useLocalServices(providers)
const initialLoading = computed(() => state.loading.value && state.settings.value === null)

// ==================== 服务商卡片 ====================

const groups = computed(() => groupSources(providers.value, isPlanProvider))
const openGroup = computed<SourceGroup | null>(
  () => groups.value.find((group) => group.key === openGroupKey.value) ?? null
)

function modelCount(group: SourceGroup): number {
  return group.providers.reduce((sum, provider) => sum + provider.models.length, 0)
}

function keyMissing(group: SourceGroup): boolean {
  return group.providers.some((provider) => {
    const key = provider.apiKey
    if (key.kind === 'none') {
      return catalog.value.some((entry) => entry.requiresApiKey && provider.id.startsWith(entry.id))
    }
    return !key.hasKey
  })
}

/** 本机服务没启动的那几家要标出来，否则用到的时候才报连接失败 */
function serviceDown(group: SourceGroup): boolean {
  return group.providers.some((provider) => localServices.value[provider.id] === false)
}

async function handleAdded(providerIds: string[]): Promise<void> {
  showAdd.value = false
  await Promise.all([state.load(), refreshCheckups()])
  const group = groups.value.find((item) => item.providers.some((p) => providerIds.includes(p.id)))
  if (
    !roles.value.video &&
    group?.providers.some((p) => providerIds.includes(p.id) && p.videoApi === 'relay-video')
  ) {
    showOtherRoles.value = true
  }
  if (group) openGroupKey.value = group.key
}

/** 添加弹窗里选了 Box Plan：关掉弹窗，回到页顶的套餐卡片开始连接 */
function handlePickPlan(): void {
  showAdd.value = false
  planCardEl.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  planCard.value?.startConnect()
}

// ==================== 默认模型 ====================

const MAIN_ROLES: readonly ModelRole[] = ['chat', 'image', 'embedding']
const OTHER_ROLES: readonly ModelRole[] = MODEL_ROLES.filter(
  (role) => role !== 'agent' && !MAIN_ROLES.includes(role)
)
/** 空着时用主模型顶上的角色：下拉框里的空值写「同主模型」，不写「未设置」 */
const FOLLOWS_CHAT: readonly ModelRole[] = ['vision', 'summary']
/** 空值写「同主模型」的角色。子任务空着也是跟主对话，但改主模型时不跟着改绑定 */
const SAME_AS_MAIN_WHEN_EMPTY: readonly ModelRole[] = [...FOLLOWS_CHAT, 'subtask']

interface RoleOption extends ModelOption {
  label: string
  disabled?: boolean
}

interface RoleGroup {
  id: string
  name: string
  options: RoleOption[]
}

const modelGroups = computed<RoleGroup[]>(() => {
  const merged = new Map<string, RoleGroup>()
  for (const provider of [
    ...providers.value,
    ...catalog.value.filter((entry) => isBuiltinProvider(entry.id))
  ]) {
    // 中转站拆出来的几个来源在这里是同一家：按地址叫名字、合成一组，不露出内部的拆分
    const sourceName = isRelayProvider(provider) ? hostOf(provider.baseUrl) : provider.displayName
    const key = isRelayProvider(provider) ? `relay:${sourceName}` : provider.id
    const group = merged.get(key) ?? { id: key, name: sourceName, options: [] }
    merged.set(key, group)
    for (const model of provider.models) {
      const name = modelLabelWithBadge(model.displayName || model.id, model.badge)
      group.options.push({
        value: `${provider.id}::${model.id}`,
        label: modelOptionLabel(sourceName, name),
        kind: provider.kind,
        supportsVision: model.supportsVision === true,
        allowedRoles: model.allowedRoles
      })
    }
  }
  return [...merged.values()]
})

function parseValue(value: string): { providerId: string; modelId: string } {
  const [providerId, ...rest] = value.split('::')
  return { providerId, modelId: rest.join('::') }
}

/** 主模型的候选里，测过用不了的置灰并写明原因 */
function groupsForRole(role: ModelRole): RoleGroup[] {
  return modelGroups.value
    .map((group) => ({
      ...group,
      options: filterModelOptionsForRole(group.options, role).map((option) => {
        if (role !== 'chat') return option
        const { providerId, modelId } = parseValue(option.value)
        const verdict = checkupState(findCheckup(checkups.value, providerId, modelId))
        if (verdict === 'fail')
          return {
            ...option,
            label: option.label + t('aiProvider.simple.optionFail'),
            disabled: true
          }
        if (verdict === 'notools')
          return {
            ...option,
            label: option.label + t('aiProvider.simple.optionNoTools'),
            disabled: true
          }
        return option
      })
    }))
    .filter((group) => group.options.length > 0)
}

/** null 而不是 undefined：ant-design-vue 把 undefined 当非受控，存不上也照样显示选中值 */
function roleValue(role: ModelRole): string | null {
  const binding = roles.value[role]
  return binding ? `${binding.providerId}::${binding.modelId}` : null
}

function modelName(providerId: string, modelId: string): string {
  const provider = providers.value.find((item) => item.id === providerId)
  const model = provider?.models.find((item) => item.id === modelId)
  return model?.displayName || modelId
}

/** 每个角色那一行下面的状态：正在体检选中的模型，或者没换成的原因 */
const pending = ref<Partial<Record<ModelRole, { checking?: string; error?: string }>>>({})

async function bindRole(
  role: ModelRole,
  binding: { providerId: string; modelId: string } | null
): Promise<void> {
  // 跟着主模型走的角色原来和主模型绑的是同一个，就一起换；视觉要选中的模型看得懂图才跟
  const targets: ModelRole[] = [role]
  if (role === 'chat') {
    const before = roles.value.chat
    for (const follower of FOLLOWS_CHAT) {
      const current = roles.value[follower]
      const following =
        before && current?.providerId === before.providerId && current.modelId === before.modelId
      if (!following) continue
      if (
        follower === 'vision' &&
        binding &&
        !bindingSeesImages({ roles: roles.value, providers: providers.value }, binding)
      )
        continue
      targets.push(follower)
    }
  }
  const result = await state.setRole(targets, binding)
  if (!result.ok) message.error(result.error || t('aiProvider.messages.saveFailed'))
}

async function handleRoleChange(role: ModelRole, value: string | undefined): Promise<void> {
  pending.value = { ...pending.value, [role]: undefined }
  if (!value) return bindRole(role, null)
  const binding = parseValue(value)
  if (role !== 'chat') return bindRole(role, binding)

  const name = modelName(binding.providerId, binding.modelId)
  pending.value = { ...pending.value, chat: { checking: name } }
  const blocker = await modelSwitchBlocker(binding.providerId, binding.modelId, name)
  await refreshCheckups()
  if (blocker) {
    pending.value = { ...pending.value, chat: { error: blocker } }
    return
  }
  pending.value = { ...pending.value, chat: undefined }
  await bindRole('chat', binding)
}

// ==================== 中转站网页「聊天 → UEBox」带来的 Key ====================
// 和高级界面同一条路（见 AIProviderSettings.vue）：精简界面开着时也要接得住

const linkPreview = ref<ProviderLinkPreview | null>(null)
const linkApplying = ref(false)

async function openProviderLink(): Promise<void> {
  const result = await window.api.aiProvider.linkPreview()
  if (!result) return
  if (!result.ok) {
    message.error(describeProbeFailure(result.error))
    await window.api.aiProvider.linkDismiss()
    return
  }
  linkPreview.value = result.data
}

async function applyProviderLink(): Promise<void> {
  linkApplying.value = true
  const result = await window.api.aiProvider.linkApply()
  linkApplying.value = false
  linkPreview.value = null
  if (!result.ok) {
    message.error(result.error)
    return
  }
  await state.load()
  message.success(t('aiProvider.link.added'))
}

function cancelProviderLink(): void {
  linkPreview.value = null
  void window.api.aiProvider.linkDismiss()
}

let unsubscribeLink: (() => void) | null = null
onMounted(async () => {
  unsubscribeLink = window.api.aiProvider.onLink(() => void openProviderLink())
  await Promise.all([state.load(), refreshCheckups()])
  await openProviderLink()
})
onUnmounted(() => unsubscribeLink?.())
</script>

<template>
  <section class="settings-section">
    <div v-if="!initialLoading && !encryptionAvailable" class="provider-banner warning">
      {{ $t('aiProvider.banner.noEncryption') }}
    </div>

    <div ref="planCardEl" class="settings-subsection first">
      <CreatorPlanCard ref="planCard" @changed="state.load()" />
    </div>

    <div class="settings-subsection">
      <div class="subsection-title">{{ $t('aiProvider.sources.title') }}</div>
      <div class="source-grid">
        <template v-if="initialLoading">
          <div
            v-for="i in 2"
            :key="`skeleton-${i}`"
            class="source-card source-card-loading"
            aria-hidden="true"
          >
            <a-skeleton active :title="{ width: '60%' }" :paragraph="{ rows: 1, width: ['45%'] }" />
          </div>
        </template>
        <template v-else>
          <button
            v-for="group in groups"
            :key="group.key"
            type="button"
            class="source-card"
            :data-group-key="group.key"
            @click="openGroupKey = group.key"
          >
            <span class="source-name">{{ group.name }}</span>
            <span class="source-meta">
              <span>{{ $t('aiProvider.list.modelCount', { count: modelCount(group) }) }}</span>
              <span v-if="keyMissing(group)" class="source-key warn">{{
                $t('aiProvider.list.keyMissing')
              }}</span>
              <span v-else-if="serviceDown(group)" class="source-key warn">{{
                $t('aiProvider.list.serviceDown')
              }}</span>
            </span>
          </button>
        </template>
        <button
          type="button"
          class="source-card source-add"
          data-testid="simple-add"
          @click="showAdd = true"
        >
          {{ $t('aiProvider.simple.addProvider') }}
        </button>
      </div>
    </div>

    <div class="settings-subsection">
      <div class="subsection-title">{{ $t('aiProvider.roles.title') }}</div>
      <div class="role-list">
        <div
          v-for="role in showOtherRoles ? [...MAIN_ROLES, ...OTHER_ROLES] : MAIN_ROLES"
          :key="role"
          class="setting-item"
          :data-role="role"
        >
          <div class="setting-info">
            <div class="setting-label">{{ $t(`aiProvider.roles.${role}`) }}</div>
            <div v-if="pending[role]?.checking" class="role-status checking">
              {{ $t('aiProvider.simple.checking', { model: pending[role]?.checking }) }}
            </div>
            <div v-else-if="pending[role]?.error" class="role-status error">
              {{ pending[role]?.error }}
            </div>
            <BuiltinSttModels
              v-if="role === 'stt' && roles.stt?.providerId === BUILTIN_STT_PROVIDER_ID"
            />
          </div>
          <a-skeleton-button
            v-if="initialLoading"
            active
            block
            class="compact-select"
            aria-hidden="true"
          />
          <a-select
            v-else
            :value="roleValue(role)"
            class="compact-select"
            allow-clear
            show-search
            option-filter-prop="label"
            :disabled="!!pending[role]?.checking"
            :placeholder="
              SAME_AS_MAIN_WHEN_EMPTY.includes(role)
                ? $t('aiProvider.simple.sameAsMain')
                : $t('aiProvider.roles.unset')
            "
            :aria-label="$t(`aiProvider.roles.${role}`)"
            @change="(value: string | undefined) => handleRoleChange(role, value)"
          >
            <a-select-opt-group
              v-for="group in groupsForRole(role)"
              :key="group.id"
              :label="group.name"
            >
              <a-select-option
                v-for="option in group.options"
                :key="option.value"
                :value="option.value"
                :label="option.label"
                :disabled="option.disabled"
              >
                {{ option.label }}
              </a-select-option>
            </a-select-opt-group>
          </a-select>
        </div>
      </div>
      <button type="button" class="fold-head" @click="showOtherRoles = !showOtherRoles">
        <span class="fold-arrow" :class="{ open: showOtherRoles }">›</span>
        {{ $t('aiProvider.simple.otherRoles') }}
      </button>
    </div>

    <SimpleAddProviderModal
      v-model:open="showAdd"
      :state="state"
      @added="handleAdded"
      @plan="handlePickPlan"
    />
    <SimpleProviderModal
      :group="openGroup"
      :state="state"
      :checkups="checkups"
      @close="openGroupKey = null"
      @changed="refreshCheckups"
    />

    <AppModal
      :open="linkPreview !== null"
      :title="$t('aiProvider.link.title')"
      :ok-text="$t('aiProvider.link.add')"
      :confirm-loading="linkApplying"
      centered
      @ok="applyProviderLink"
      @cancel="cancelProviderLink"
    >
      <div v-if="linkPreview" class="link-groups">
        <div v-for="group in linkPreview.groups" :key="group.providerId" class="link-group">
          <span>{{ group.displayName }}</span>
          <span class="link-group-meta">{{
            $t('aiProvider.link.models', { count: group.models.length })
          }}</span>
        </div>
      </div>
    </AppModal>
  </section>
</template>

<style scoped>
.settings-section {
  display: block;
}

.settings-subsection {
  margin-top: 24px;
}

.settings-subsection.first {
  margin-top: 0;
}

.subsection-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text-primary);
  margin-bottom: 4px;
}

.source-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 10px;
  margin-top: 12px;
}

.source-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-bg-surface);
  text-align: left;
  cursor: pointer;
  transition: all 0.15s ease;
}

.source-card:hover {
  border-color: var(--color-accent-border);
  background: var(--color-accent-bg);
}

.source-card-loading {
  cursor: default;
}

.source-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.source-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--color-text-muted);
}

.source-key.warn {
  color: var(--color-danger-text);
}

.source-add {
  align-items: center;
  justify-content: center;
  border-style: dashed;
  color: var(--color-text-muted);
  font-size: 12px;
}

.role-list {
  margin-top: 12px;
}

.setting-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 0;
}

.setting-item + .setting-item {
  border-top: 1px solid var(--color-border-subtle);
}

.setting-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-width: 0;
}

.setting-label {
  font-size: 13px;
  color: var(--color-text-primary);
}

.role-status {
  font-size: 12px;
  line-height: 1.6;
}

.role-status.checking {
  color: var(--color-text-muted);
}

.role-status.error {
  color: var(--color-danger-text);
}

.compact-select {
  flex: none;
  width: 360px;
}

.fold-head {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.fold-head:hover {
  color: var(--color-text-secondary);
}

.fold-arrow {
  display: inline-block;
  transition: transform 0.15s ease;
}

.fold-arrow.open {
  transform: rotate(90deg);
}

.provider-banner {
  padding: 10px 12px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.6;
  margin-bottom: 12px;
}

.provider-banner.warning {
  background: var(--color-warning-bg);
  color: var(--color-warning-text);
}

.link-groups {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.link-group {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}

.link-group-meta {
  color: var(--color-text-secondary);
}

@media (max-width: 768px) {
  .setting-item {
    align-items: stretch;
    flex-direction: column;
  }

  .compact-select {
    width: 100%;
  }
}
</style>
