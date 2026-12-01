<script setup lang="ts">
/**
 * 远程控制面板（#15）：开关、端口、配对链接、已配对设备。
 *
 * 配对链接是 `http://<局域网地址>:<端口>/?code=<配对码>`，手机打开就配上。
 * 本机有几个局域网地址就列几条，用户挑手机能连到的那个。
 */
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import type { RemoteAccessState, RemoteScope } from '@core/shared/remoteAccess'
import { remoteAPI } from '@renderer/api/remote'
import AppButton from '@renderer/components/AppButton.vue'
import AppSwitch from '@renderer/components/AppSwitch.vue'
import { message } from '@renderer/utils/messageManager'

const { t } = useI18n()

const state = ref<RemoteAccessState | null>(null)
const busy = ref(false)
const port = ref<number | null>(null)
const relayUrl = ref('')
const relaySecret = ref('')

async function apply(task: () => Promise<RemoteAccessState>): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    state.value = await task()
    port.value = state.value.port
    relayUrl.value = state.value.relay.customUrl
  } catch (error) {
    message.error(t('profile.remote.failed', { error: (error as Error).message }))
  } finally {
    busy.value = false
  }
}

const errorText = computed(() => {
  const error = state.value?.error
  if (!error) return ''
  if (error === 'EADDRINUSE') return t('profile.remote.portInUse', { port: state.value?.port })
  if (error === 'EACCES') return t('profile.remote.portDenied', { port: state.value?.port })
  return t('profile.remote.failed', { error })
})

function toggle(enabled: boolean): void {
  void apply(() => remoteAPI.setEnabled(enabled, port.value ?? undefined))
}

function applyPort(): void {
  if (!state.value?.enabled || port.value === state.value.port) return
  void apply(() => remoteAPI.setEnabled(true, port.value ?? undefined))
}

const relayStatusText = computed(() => {
  const relay = state.value?.relay
  if (!relay?.enabled) return ''
  return t(`profile.remote.relayStatus.${relay.status}`)
})

function toggleRelay(enabled: boolean): void {
  void apply(() => remoteAPI.setRelay({ enabled }))
}

function saveRelayServer(): void {
  const secret = relaySecret.value
  relaySecret.value = ''
  void apply(() =>
    remoteAPI.setRelay({
      enabled: state.value?.relay.enabled === true,
      url: relayUrl.value,
      ...(secret ? { secret } : {})
    })
  )
}

function createPairing(scope: RemoteScope): void {
  void apply(() => remoteAPI.createPairing(scope))
}

function revoke(id: string): void {
  void apply(() => remoteAPI.revokeDevice(id))
}

function links(code: string): string[] {
  const current = state.value
  if (!current) return []
  const lan = current.addresses.map((address) => `http://${address}:${current.port}/?code=${code}`)
  return current.relay.linkBase ? [...lan, `${current.relay.linkBase}&code=${code}`] : lan
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    message.success(t('profile.remote.copied'))
  } catch {
    message.error(t('profile.remote.copyFailed'))
  }
}

const formatTime = (ms: number): string => new Date(ms).toLocaleString()

onMounted(() => void apply(() => remoteAPI.state()))
</script>

<template>
  <div class="settings-content">
    <section class="settings-section">
      <h4 class="section-title">{{ $t('profile.menu.remote') }}</h4>
      <div class="settings-list">
        <div class="setting-item">
          <div class="setting-info">
            <div class="setting-label">{{ $t('profile.remote.enable') }}</div>
            <div v-if="errorText" class="setting-desc-warn">{{ errorText }}</div>
          </div>
          <AppSwitch
            :checked="state?.enabled === true"
            :disabled="busy || !state"
            :aria-label="$t('profile.remote.enable')"
            @update:checked="toggle"
          />
        </div>

        <div class="setting-item">
          <div class="setting-info">
            <div class="setting-label">{{ $t('profile.remote.port') }}</div>
          </div>
          <input
            v-model.number="port"
            class="port-input"
            type="number"
            min="1024"
            max="65535"
            :disabled="busy"
            :aria-label="$t('profile.remote.port')"
            @change="applyPort"
          />
        </div>
      </div>
    </section>

    <section class="settings-section">
      <h4 class="section-title">{{ $t('profile.remote.relay') }}</h4>
      <div class="settings-list">
        <div class="setting-item">
          <div class="setting-info">
            <div class="setting-label">{{ $t('profile.remote.relayEnable') }}</div>
            <div v-if="relayStatusText" class="setting-desc">{{ relayStatusText }}</div>
          </div>
          <AppSwitch
            :checked="state?.relay.enabled === true"
            :disabled="busy || !state"
            :aria-label="$t('profile.remote.relayEnable')"
            @update:checked="toggleRelay"
          />
        </div>

        <div class="setting-item setting-item-stack">
          <div class="setting-info relay-fields">
            <label class="setting-label" for="remote-relay-url">
              {{ $t('profile.remote.relayUrl') }}
            </label>
            <input
              id="remote-relay-url"
              v-model="relayUrl"
              class="text-input"
              type="url"
              placeholder="https://relay.example.com"
              :disabled="busy"
            />
            <template v-if="relayUrl.trim()">
              <label class="setting-label" for="remote-relay-secret">
                {{ $t('profile.remote.relaySecret') }}
              </label>
              <input
                id="remote-relay-secret"
                v-model="relaySecret"
                class="text-input"
                type="password"
                autocomplete="off"
                :placeholder="state?.relay.hasSecret ? '••••••••' : ''"
                :disabled="busy"
              />
            </template>
          </div>
          <AppButton variant="soft" :disabled="busy" @click="saveRelayServer">
            {{ $t('profile.remote.save') }}
          </AppButton>
        </div>
      </div>
    </section>

    <section v-if="state?.running" class="settings-section">
      <h4 class="section-title">{{ $t('profile.remote.pair') }}</h4>
      <div class="settings-list">
        <div class="setting-actions">
          <AppButton variant="soft" :disabled="busy" @click="createPairing('read')">
            {{ $t('profile.remote.pairRead') }}
          </AppButton>
          <AppButton variant="soft" :disabled="busy" @click="createPairing('operate')">
            {{ $t('profile.remote.pairOperate') }}
          </AppButton>
        </div>

        <div
          v-for="pairing in state.pairings"
          :key="pairing.code"
          class="setting-item setting-item-stack"
        >
          <div class="setting-info">
            <div class="setting-label">
              {{ pairing.code }} ·
              {{
                pairing.scope === 'operate'
                  ? $t('profile.remote.scopeOperate')
                  : $t('profile.remote.scopeRead')
              }}
              · {{ $t('profile.remote.expires', { time: formatTime(pairing.expiresAt) }) }}
            </div>
            <div v-for="link in links(pairing.code)" :key="link" class="link-row">
              <span class="setting-desc setting-desc-mono">{{ link }}</span>
              <AppButton variant="soft" size="small" @click="copy(link)">
                {{ $t('profile.remote.copy') }}
              </AppButton>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section v-if="state" class="settings-section">
      <h4 class="section-title">{{ $t('profile.remote.devices') }}</h4>
      <div class="settings-list">
        <div v-if="state.devices.length === 0" class="setting-desc">
          {{ $t('profile.remote.noDevices') }}
        </div>
        <div v-for="device in state.devices" :key="device.id" class="setting-item">
          <div class="setting-info">
            <div class="setting-label">
              {{ device.name }} ·
              {{
                device.scope === 'operate'
                  ? $t('profile.remote.scopeOperate')
                  : $t('profile.remote.scopeRead')
              }}
            </div>
            <div class="setting-desc">
              {{ $t('profile.remote.lastSeen', { time: formatTime(device.lastSeenAt) }) }}
            </div>
          </div>
          <AppButton variant="soft" :disabled="busy" @click="revoke(device.id)">
            {{ $t('profile.remote.revoke') }}
          </AppButton>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* 与 ProfileCli 同一套设置面板样式 */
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
  gap: var(--space-4);
}

.setting-item-stack {
  align-items: flex-start;
}

.setting-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.setting-label {
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}

.setting-desc {
  font-size: 12px;
  color: var(--color-text-muted);
}

.setting-desc-mono {
  font-family: var(--font-family-mono);
  word-break: break-all;
  user-select: text;
}

.setting-desc-warn {
  margin-top: 4px;
  font-size: 12px;
  color: var(--color-warning-text);
}

.setting-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.link-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.relay-fields {
  flex: 1;
  gap: var(--space-2);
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

.port-input {
  width: 110px;
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-sunken);
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
}
</style>
