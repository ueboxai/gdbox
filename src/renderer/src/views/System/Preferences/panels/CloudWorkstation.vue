<script setup lang="ts">
/**
 * 设置 → 云端工作台：连服务器、管工作台和已登录的设备。
 * 设计见 docs/云端工作台设计-2026-12-08.md 第 10 节。官方服务器接上账号登录后再加入口。
 */
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import {
  WORKSTATION_PERMISSIONS,
  type WorkstationPermission,
  type WorkstationState,
  type WorkstationView
} from '@core/shared/workstation'
import { workstationAPI } from '@renderer/api/workstation'
import AppButton from '@renderer/components/AppButton.vue'
import { confirmDialog } from '@renderer/utils/dialog'

const { t, te } = useI18n()

const state = ref<WorkstationState | null>(null)
const busy = ref(false)
const serverUrl = ref('')
const invite = ref('')

const PERMISSION_LABEL: Record<WorkstationPermission, string> = {
  ask: 'assistantInputComposer.approval.askLabel',
  'auto-edit': 'assistantInputComposer.approval.autoEditLabel',
  yolo: 'assistantInputComposer.approval.yoloLabel'
}
const permissionOptions = computed(() =>
  WORKSTATION_PERMISSIONS.map((value) => ({ value, label: t(PERMISSION_LABEL[value]) }))
)

const errorText = computed(() => {
  const code = state.value?.error
  if (!code) return ''
  const key = `profile.workstation.errors.${code}`
  return te(key) ? t(key) : code
})

async function apply(task: () => Promise<WorkstationState>): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    state.value = await task()
  } finally {
    busy.value = false
  }
}

async function connect(): Promise<void> {
  await apply(() => workstationAPI.connect(serverUrl.value, invite.value))
  if (state.value?.connected) invite.value = ''
}

function disconnect(): void {
  void apply(() => workstationAPI.disconnect())
}

function setPermission(item: WorkstationView, permission: WorkstationPermission): void {
  void apply(() => workstationAPI.setPermission(item.id, permission))
}

function remove(item: WorkstationView): void {
  confirmDialog({
    title: t('profile.workstation.removeTitle', { name: item.name }),
    content: t('profile.workstation.removeContent'),
    okText: t('profile.workstation.remove'),
    focusCancel: true,
    onOk: () => apply(() => workstationAPI.remove(item.id))
  })
}

function revoke(id: string): void {
  void apply(() => workstationAPI.revokeDevice(id))
}

onMounted(() => {
  void apply(() => workstationAPI.state())
})
</script>

<template>
  <div class="settings-content">
    <section class="settings-section">
      <h4 class="section-title">{{ $t('profile.menu.workstation') }}</h4>
      <div v-if="state && !state.connected" class="settings-list">
        <div class="setting-item setting-item-stack">
          <div class="setting-info connect-fields">
            <label class="setting-label" for="workstation-server">
              {{ $t('profile.workstation.serverUrl') }}
            </label>
            <input
              id="workstation-server"
              v-model="serverUrl"
              class="text-input"
              type="url"
              placeholder="https://workstation.example.com"
              :disabled="busy"
            />
            <label class="setting-label" for="workstation-invite">
              {{ $t('profile.workstation.invite') }}
            </label>
            <input
              id="workstation-invite"
              v-model="invite"
              class="text-input"
              type="password"
              autocomplete="off"
              :disabled="busy"
              @keyup.enter="connect"
            />
            <div v-if="errorText" class="setting-desc-warn">{{ errorText }}</div>
          </div>
          <AppButton
            variant="soft"
            :disabled="busy || !serverUrl.trim() || !invite.trim()"
            @click="connect"
          >
            {{ $t('profile.workstation.connect') }}
          </AppButton>
        </div>
      </div>
      <div v-else-if="state" class="settings-list">
        <div class="setting-item">
          <div class="setting-info">
            <div class="setting-label">{{ state.serverUrl }}</div>
            <div v-if="errorText" class="setting-desc-warn">{{ errorText }}</div>
          </div>
          <AppButton variant="soft" :disabled="busy" @click="disconnect">
            {{ $t('profile.workstation.disconnect') }}
          </AppButton>
        </div>
      </div>
    </section>

    <section v-if="state?.connected && state.workstations.length" class="settings-section">
      <h4 class="section-title">{{ $t('profile.workstation.workstations') }}</h4>
      <div class="settings-list">
        <div v-for="item in state.workstations" :key="item.id" class="setting-item">
          <div class="setting-info">
            <div class="setting-label">{{ item.name }}</div>
            <div class="setting-desc">{{ $t(`profile.workstation.state.${item.state}`) }}</div>
            <div v-if="item.permission === 'yolo'" class="setting-desc-warn">
              {{ $t('profile.workstation.noApprovals') }}
            </div>
          </div>
          <a-select
            class="permission-select"
            :value="item.permission"
            :options="permissionOptions"
            :disabled="busy"
            :aria-label="$t('profile.workstation.permission')"
            @change="(value: WorkstationPermission) => setPermission(item, value)"
          />
          <AppButton variant="soft" :disabled="busy" @click="remove(item)">
            {{ $t('profile.workstation.remove') }}
          </AppButton>
        </div>
      </div>
    </section>

    <section v-if="state?.connected && state.devices.length" class="settings-section">
      <h4 class="section-title">{{ $t('profile.workstation.devices') }}</h4>
      <div class="settings-list">
        <div v-for="device in state.devices" :key="device.id" class="setting-item">
          <div class="setting-info">
            <div class="setting-label">
              {{ device.name }}
              <span v-if="device.current" class="setting-desc">
                · {{ $t('profile.workstation.thisDevice') }}
              </span>
            </div>
          </div>
          <AppButton
            v-if="!device.current"
            variant="soft"
            :disabled="busy"
            @click="revoke(device.id)"
          >
            {{ $t('profile.workstation.revoke') }}
          </AppButton>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* 与 RemoteAccess 同一套设置面板样式 */
.settings-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-10);
}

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

.settings-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

.setting-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-6);
}

.setting-item-stack {
  align-items: flex-end;
}

.setting-info {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
  flex: 1;
}

.connect-fields {
  gap: var(--space-3);
}

.setting-label {
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}

.setting-desc {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.setting-desc-warn {
  font-size: var(--font-size-xs);
  color: var(--color-warning-text);
}

.text-input {
  width: 100%;
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-sunken);
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
}

.permission-select {
  width: calc(var(--space-24) * 2);
}
</style>
