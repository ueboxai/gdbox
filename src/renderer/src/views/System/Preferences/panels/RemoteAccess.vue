<script setup lang="ts">
/**
 * 远程控制面板（#15）：一个开关 + 一张配对二维码，手机上的 Rebox 扫一下就连上。
 *
 * 二维码里是一条链接，同时带本机所有局域网地址和中转（Box Plan 用户），手机自己挑能通的那条。
 * 码用掉或过期就自动换新的。端口、中转、自建中转收在「高级」里。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { encode } from 'uqr'

import {
  buildPairingLink,
  REBOX_APP_URL,
  type RemoteAccessState,
  type RemoteScope
} from '@core/shared/remoteAccess'
import { remoteAPI } from '@renderer/api/remote'
import AppButton from '@renderer/components/AppButton.vue'
import AppSegmented from '@renderer/components/AppSegmented.vue'
import AppSwitch from '@renderer/components/AppSwitch.vue'
import { message } from '@renderer/utils/messageManager'
import { formatFileSize } from '@renderer/utils/tool'

const { t } = useI18n()
const router = useRouter()

const POLL_MS = 3000
/** 离过期不到这么久的码不再拿来显示，免得扫的时候刚好失效 */
const FRESH_MS = 60_000

const state = ref<RemoteAccessState | null>(null)
const busy = ref(false)
const scope = ref<RemoteScope>('operate')
const port = ref<number | null>(null)
const relayUrl = ref('')
const relaySecret = ref('')
const now = ref(Date.now())
let creating = false
let timer: ReturnType<typeof setInterval> | null = null

async function apply(task: () => Promise<RemoteAccessState>): Promise<RemoteAccessState | null> {
  if (busy.value) return null
  busy.value = true
  try {
    const next = await task()
    noticeNewDevices(next)
    state.value = next
    port.value = next.port
    relayUrl.value = next.relay.customUrl
    return next
  } catch (error) {
    message.error(t('profile.remote.failed', { error: (error as Error).message }))
    return null
  } finally {
    busy.value = false
  }
}

/** 有新设备配上了：说一声，二维码随后换新 */
function noticeNewDevices(next: RemoteAccessState): void {
  const before = state.value
  if (!before) return
  const known = new Set(before.devices.map((device) => device.id))
  for (const device of next.devices) {
    if (!known.has(device.id)) message.success(t('profile.remote.paired', { name: device.name }))
  }
}

const on = computed(() => Boolean(state.value?.enabled || state.value?.relay.enabled))

const errorText = computed(() => {
  const error = state.value?.error
  if (!error) return ''
  if (error === 'EADDRINUSE') return t('profile.remote.portInUse', { port: state.value?.port })
  if (error === 'EACCES') return t('profile.remote.portDenied', { port: state.value?.port })
  return t('profile.remote.failed', { error })
})

async function toggle(enabled: boolean): Promise<void> {
  const next = await apply(() => remoteAPI.setEnabled(enabled, port.value ?? undefined))
  if (!next) return
  if (enabled && !next.relay.enabled) {
    // 顺带开中转，在外面也能连。没连 Box Plan 时中转先等着，连上后主进程自己连
    await apply(() => remoteAPI.setRelay({ enabled: true }))
  } else if (!enabled && next.relay.enabled) {
    await apply(() => remoteAPI.setRelay({ enabled: false }))
  }
}

/** 当前要显示的配对码：同一权限、还新鲜的里最新的一个 */
const pairing = computed(() => {
  const list = state.value?.pairings ?? []
  return list
    .filter((item) => item.scope === scope.value && item.expiresAt - now.value > FRESH_MS)
    .sort((a, b) => b.expiresAt - a.expiresAt)[0]
})

const link = computed(() =>
  state.value && pairing.value ? buildPairingLink(state.value, pairing.value.code) : null
)

const canLink = computed(() => {
  const current = state.value
  if (!current) return false
  return Boolean(current.relay.linkBase) || (current.running && current.addresses.length > 0)
})

/**
 * 二维码的黑块拼成一条 path；底色和块色都走主题里不随深浅色变的那两个。
 * 纠错用 L：屏幕上的码不会脏、不会缺角，纠错越高码越密，手机越难对上焦。
 */
const qr = computed(() => {
  if (!link.value) return null
  const { data, size } = encode(link.value, { ecc: 'L', border: 2 })
  let d = ''
  data.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) d += `M${x},${y}h1v1h-1z`
    })
  )
  return { d, size }
})

async function ensurePairing(): Promise<void> {
  if (!on.value || !canLink.value || pairing.value || creating) return
  creating = true
  try {
    await apply(() => remoteAPI.createPairing(scope.value))
  } finally {
    creating = false
  }
}

watch([on, canLink, pairing, scope], () => void ensurePairing())

const lanReady = computed(() =>
  Boolean(state.value?.enabled && state.value.running && state.value.addresses.length)
)
const relayShown = computed(() => state.value?.relay.enabled === true)
/**
 * 「外网」走不通时旁边给出下一步：没连 Box Plan 去连接；中转不收（没订阅）去购买；关着就开启。
 * 免费账号收不收是中转的配置，这里只看中转的回复，不自己按订阅状态拦。
 */
const plan = computed(() => state.value?.relay.account)
const relayNext = computed<'connect' | 'purchase' | 'enable' | null>(() => {
  const relay = state.value?.relay
  if (!relay || relay.status === 'online' || relay.status === 'connecting') return null
  if (relay.customUrl) return relay.enabled ? null : 'enable'
  // 还不知道 Box Plan 连没连：先不给按钮，免得给错
  if (!plan.value && !relay.enabled) return null
  if (relay.status === 'noPlan' || (!relay.enabled && plan.value?.connected === false))
    return 'connect'
  if (relay.status === 'unauthorized' && plan.value?.subscribed === false)
    return plan.value.manageUrl ? 'purchase' : null
  return relay.enabled ? null : 'enable'
})

function relayAction(): void {
  if (relayNext.value === 'connect') {
    // 先把中转记成要开：连上 Box Plan 后主进程会自己连上。不走 apply：轮询正占着 busy 时会被丢掉
    if (!state.value?.relay.enabled)
      remoteAPI
        .setRelay({ enabled: true })
        .catch((error: Error) =>
          message.error(t('profile.remote.failed', { error: error.message }))
        )
    void router.push({ path: '/preferences', query: { tab: 'models' } })
  } else if (relayNext.value === 'purchase' && plan.value?.manageUrl)
    void remoteAPI.openAppPage(plan.value.manageUrl)
  else if (relayNext.value === 'enable') toggleRelay(true)
}

const relayOnline = computed(() => state.value?.relay.status === 'online')
const relayProblem = computed(() => {
  const status = state.value?.relay.status
  if (!relayShown.value || !status || status === 'online' || status === 'connecting') return ''
  return t(`profile.remote.relayStatus.${status}`)
})

/** 中转档位和本月流量，例如「免费版 · 本月 120 MB / 1 GB」 */
const relayPlan = computed(() => {
  const relay = state.value?.relay
  if (!relayShown.value || !relay?.tier) return ''
  return t('profile.remote.relayPlan', {
    tier: t(`profile.remote.tier.${relay.tier}`),
    used: formatFileSize(relay.used ?? 0),
    limit: formatFileSize(relay.limit ?? 0)
  })
})
const upgradeUrl = computed(() => (relayShown.value ? state.value?.relay.upgradeUrl : undefined))

function applyPort(): void {
  if (!state.value?.enabled || port.value === state.value.port) return
  void apply(() => remoteAPI.setEnabled(true, port.value ?? undefined))
}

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

function revoke(id: string): void {
  void apply(() => remoteAPI.revokeDevice(id))
}

async function copyLink(): Promise<void> {
  if (!link.value) return
  try {
    await navigator.clipboard.writeText(link.value)
    message.success(t('profile.remote.copied'))
  } catch {
    message.error(t('profile.remote.copyFailed'))
  }
}

const formatTime = (ms: number): string => new Date(ms).toLocaleString()

/**
 * 开着的时候隔几秒刷一次：看码有没有被用掉、有没有新设备、中转连上没有。
 * 码过期也是在这一拍发现的，watch 那次补码会撞上这里的请求被 busy 挡掉，所以刷完再补一次。
 */
async function tick(): Promise<void> {
  now.value = Date.now()
  if (!on.value || busy.value) return
  await apply(() => remoteAPI.state())
  await ensurePairing()
}

onMounted(() => {
  void apply(() => remoteAPI.state())
  timer = setInterval(() => void tick(), POLL_MS)
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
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
            :checked="on"
            :disabled="busy || !state"
            :aria-label="$t('profile.remote.enable')"
            @update:checked="toggle"
          />
        </div>

        <div v-if="on" class="pair-card">
          <div class="qr-frame">
            <svg
              v-if="qr"
              class="qr"
              :viewBox="`0 0 ${qr.size} ${qr.size}`"
              shape-rendering="crispEdges"
              role="img"
              :aria-label="$t('profile.remote.scan')"
            >
              <path :d="qr.d" />
            </svg>
            <div v-else class="qr-empty">
              {{ canLink ? '' : $t('profile.remote.noNetwork') }}
            </div>
          </div>

          <div class="pair-side">
            <div class="pair-title">{{ $t('profile.remote.scan') }}</div>
            <AppSegmented
              v-model="scope"
              :options="['operate', 'read'] as const"
              :aria-label="$t('profile.remote.scope')"
            >
              <template #default="{ option }">
                {{
                  option === 'operate'
                    ? $t('profile.remote.scopeOperate')
                    : $t('profile.remote.scopeRead')
                }}
              </template>
            </AppSegmented>

            <div class="routes">
              <span class="route" :class="{ ready: lanReady }">
                <span class="dot" />{{ $t('profile.remote.routeLan') }}
              </span>
              <span class="route" :class="{ ready: relayOnline }">
                <span class="dot" />{{ $t('profile.remote.routeRelay') }}
              </span>
              <AppButton
                v-if="relayNext"
                variant="text"
                size="small"
                :disabled="busy"
                @click="relayAction"
              >
                {{ $t(`profile.remote.relayNext.${relayNext}`) }}
              </AppButton>
            </div>
            <div v-if="relayProblem && !relayNext" class="setting-desc">
              {{ relayProblem }}
            </div>
            <div v-if="relayPlan" class="setting-desc plan-line">
              <span>{{ relayPlan }}</span>
              <AppButton
                v-if="upgradeUrl"
                variant="text"
                size="small"
                @click="remoteAPI.openAppPage(upgradeUrl)"
              >
                {{ $t('profile.remote.upgrade') }}
              </AppButton>
            </div>

            <div class="pair-actions">
              <AppButton variant="soft" size="small" :disabled="!link" @click="copyLink">
                {{ $t('profile.remote.copyLink') }}
              </AppButton>
              <AppButton variant="text" size="small" @click="remoteAPI.openAppPage(REBOX_APP_URL)">
                {{ $t('profile.remote.getApp') }}
              </AppButton>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section v-if="state && state.devices.length > 0" class="settings-section">
      <h4 class="section-title">{{ $t('profile.remote.devices') }}</h4>
      <div class="settings-list">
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

    <details v-if="state" class="advanced">
      <summary class="section-title">{{ $t('profile.remote.advanced') }}</summary>
      <div class="settings-list">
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

        <div class="setting-item">
          <div class="setting-info">
            <div class="setting-label">{{ $t('profile.remote.relayEnable') }}</div>
            <div v-if="state.relay.enabled" class="setting-desc">
              {{ $t(`profile.remote.relayStatus.${state.relay.status}`) }}
            </div>
          </div>
          <AppSwitch
            :checked="state.relay.enabled"
            :disabled="busy"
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
                :placeholder="state.relay.hasSecret ? '••••••••' : ''"
                :disabled="busy"
              />
            </template>
          </div>
          <AppButton variant="soft" :disabled="busy" @click="saveRelayServer">
            {{ $t('profile.remote.save') }}
          </AppButton>
        </div>
      </div>
    </details>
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

.pair-card {
  display: flex;
  align-items: center;
  gap: var(--space-10);
  padding: var(--space-8);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-card);
  background: var(--color-bg-surface);
}

/* 二维码要在两种主题下都是白底深块，扫码器才认得稳 */
.qr-frame {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: calc(var(--space-24) * 2);
  height: calc(var(--space-24) * 2);
  border-radius: var(--radius-lg);
  background: var(--color-text-on-solid);
}

.qr {
  width: 100%;
  height: 100%;
  fill: var(--color-bg-overlay);
}

.qr-empty {
  padding: var(--space-6);
  font-size: var(--font-size-xs);
  color: var(--color-text-secondary);
  text-align: center;
}

.pair-side {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-6);
  min-width: 0;
}

.pair-title {
  font-size: var(--font-size-md);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-primary);
}

.routes {
  display: flex;
  align-items: center;
  gap: var(--space-6);
}

.route {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.route .dot {
  width: var(--space-3);
  height: var(--space-3);
  border-radius: var(--radius-full);
  background: var(--color-text-muted);
}

.route.ready {
  color: var(--color-text-secondary);
}

.route.ready .dot {
  background: var(--color-success-solid);
}

.pair-actions {
  display: flex;
  gap: var(--space-3);
}

.advanced > summary {
  cursor: pointer;
  list-style: none;
  margin-bottom: var(--space-6);
  color: var(--color-text-secondary);
}

.advanced > summary::-webkit-details-marker {
  display: none;
}

.port-input {
  width: calc(var(--space-24) + var(--space-10));
}

.plan-line {
  display: flex;
  align-items: center;
  gap: 8px;
}

.relay-fields {
  gap: var(--space-3);
}

.text-input {
  width: 100%;
}

.text-input,
.port-input {
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-sunken);
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
}
</style>
