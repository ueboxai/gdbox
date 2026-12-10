<script setup lang="ts">
/**
 * 项目右键 →「发布试玩」：本机导出网页版、上传，给出一条能发给别人的链接。
 * 设计见 docs/云端工作台设计-2026-12-08.md 第 12 节，服务端见 apps/playtest-host。
 *
 * 三种样子：
 * - 没发布过：项目、版本、名额、手机触屏开关、发布规范，主按钮「发布」；
 * - 发布中：六步各自的状态，上传带进度；
 * - 发布过：封面、状态、版本、打开次数、国内加速、扫码试玩和链接，主按钮「复制链接」；
 *   版本记录和设置分两页，「发布新版本」展开后才出更新说明。
 *
 * 弹窗常驻在项目区里，关掉不打断正在进行的发布；再打开同一个项目接着看进度。
 */
import {
  PhArrowSquareOut,
  PhCheck,
  PhCircle,
  PhCircleNotch,
  PhCopy,
  PhGameController
} from '@phosphor-icons/vue'
import { encode } from 'uqr'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'

import type {
  PlaytestFailure,
  PlaytestGame,
  PlaytestProgress,
  PlaytestProjectState,
  PlaytestStage
} from '@core/shared/playtest'
import { playtestAPI } from '@renderer/api/playtest'
import AppAlert from '@renderer/components/AppAlert.vue'
import AppButton from '@renderer/components/AppButton.vue'
import AppCheckbox from '@renderer/components/AppCheckbox.vue'
import AppModal from '@renderer/components/AppModal.vue'
import AppProgress from '@renderer/components/AppProgress.vue'
import AppSegmented from '@renderer/components/AppSegmented.vue'
import AppSwitch from '@renderer/components/AppSwitch.vue'
import AppTag from '@renderer/components/AppTag.vue'
import type { TagTone } from '@renderer/components/AppTag.types'
import { confirmDialog } from '@renderer/utils/dialog'
import { message } from '@renderer/utils/messageManager'

const props = defineProps<{ open: boolean; projectPath: string | null; projectName: string }>()
const emit = defineEmits<{ (e: 'update:open', value: boolean): void }>()
const { t, te } = useI18n()
const router = useRouter()

const loading = ref(false)
const state = ref<PlaytestProjectState | null>(null)
const failure = ref<PlaytestFailure | null>(null)
const progress = ref<PlaytestProgress | null>(null)
const publishing = ref(false)
const acting = ref(false)
const note = ref('')
const touchControls = ref(true)
const agreed = ref(false)
/** 已发布时点了「发布新版本」：展开更新说明，主按钮换成「发布」 */
const composing = ref(false)
const tab = ref<'versions' | 'settings'>('versions')
const coverFailed = ref(false)

const connected = computed(() => (state.value?.connected ? state.value : null))
const game = computed<PlaytestGame | null>(() => connected.value?.game ?? null)
const published = computed(() => !!game.value && game.value.status !== 'empty')
/** 没同意当前版本的发布规范时要先勾选；同意过就不出现 */
const rules = computed(() =>
  connected.value?.rules && !connected.value.rules.accepted ? connected.value.rules : null
)
const live = computed(() => game.value?.versions.find((v) => v.live) ?? null)

const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`
const date = (sec: number): string => new Date(sec * 1000).toLocaleDateString()
const dateTime = (sec: number): string =>
  new Date(sec * 1000).toLocaleString(undefined, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })

async function load(): Promise<void> {
  const path = props.projectPath
  if (!path) return
  loading.value = true
  failure.value = null
  try {
    const [result, running, touch] = await Promise.all([
      playtestAPI.state(path),
      playtestAPI.running(path),
      playtestAPI.touchControls(path)
    ])
    if (path !== props.projectPath) return
    publishing.value = running
    touchControls.value = touch
    coverFailed.value = false
    if (result.ok) state.value = result.data
    else failure.value = result.error
  } finally {
    loading.value = false
  }
}

watch(
  () => [props.open, props.projectPath] as const,
  ([open]) => {
    note.value = ''
    agreed.value = false
    composing.value = false
    tab.value = 'versions'
    if (open) void load()
  }
)

let unsubscribe: (() => void) | null = null
onMounted(() => {
  unsubscribe = playtestAPI.onProgress((p) => {
    if (p.projectPath === props.projectPath) progress.value = p
  })
})
onBeforeUnmount(() => unsubscribe?.())

// ── 发布中的六步 ─────────────────────────────────────────────────────────────

const STAGES: PlaytestStage[] = ['template', 'export', 'check', 'upload', 'publish', 'mirror']
function stageState(stage: PlaytestStage): 'done' | 'active' | 'pending' {
  const current = STAGES.indexOf(progress.value?.stage ?? 'template')
  const index = STAGES.indexOf(stage)
  return index < current ? 'done' : index === current ? 'active' : 'pending'
}
const stageAmount = computed(() => {
  const p = progress.value
  return p?.total ? `${mb(p.done ?? 0)} / ${mb(p.total)}` : ''
})
const stagePercent = computed(() => {
  const p = progress.value
  return p?.total ? ((p.done ?? 0) / p.total) * 100 : null
})

// ── 已发布的信息 ─────────────────────────────────────────────────────────────

const statusTone = computed<TagTone>(() => {
  switch (game.value?.status) {
    case 'live':
      return 'success'
    case 'paused':
      return 'neutral'
    case 'suspended':
      return 'warning'
    case 'taken_down':
      return 'danger'
    default:
      return 'neutral'
  }
})

const coverUrl = computed(() =>
  game.value && !coverFailed.value ? `${game.value.url}index.cover.jpg` : null
)

/** 扫码试玩。黑块拼一条 path，纠错用 L：屏幕上的码不缺角，越疏越好对焦 */
const qr = computed(() => {
  if (!game.value || game.value.status !== 'live') return null
  const { data, size } = encode(game.value.url, { ecc: 'L', border: 2 })
  let d = ''
  data.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) d += `M${x},${y}h1v1h-1z`
    })
  )
  return { d, size }
})

const quota = computed(() =>
  connected.value
    ? t('playtest.quota', {
        used: connected.value.activeGames,
        limit: connected.value.limits.games
      })
    : ''
)
const sizeLimit = computed(() => (connected.value ? mb(connected.value.limits.bytes) : ''))

// ── 错误 ─────────────────────────────────────────────────────────────────────

function failureText(f: PlaytestFailure): string {
  const d = f.detail ?? {}
  switch (f.code) {
    case 'games_limit':
      return connected.value?.tier === 'free'
        ? t('playtest.errors.gamesLimitFree', { limit: d.limit })
        : t('playtest.errors.gamesLimit', { limit: d.limit })
    case 'too_large':
      return t('playtest.errors.tooLarge', { size: mb(d.bytes ?? 0), limit: mb(d.limit ?? 0) })
    case 'rate_limited':
      return t('playtest.errors.rateLimited', {
        minutes: Math.max(1, Math.ceil((d.retry_after ?? 60) / 60))
      })
    case 'suspended':
      return t('playtest.status.suspended', { date: date(d.delete_after ?? 0) })
    case 'taken_down':
      return t('playtest.status.takenDown', { reason: d.reason ?? '' })
    case 'unreachable':
      return t('playtest.errors.unreachable') + (d.message ? `（${d.message}）` : '')
    default: {
      const key = `playtest.errors.${f.code}`
      return te(key)
        ? t(key)
        : t('playtest.errors.unknown', { code: f.code + (d.message ? ` ${d.message}` : '') })
    }
  }
}

const failureLines = computed(() => failure.value?.detail?.lines ?? [])
const needsConnect = computed(
  () =>
    state.value?.connected === false ||
    failure.value?.code === 'not_connected' ||
    failure.value?.code === 'unauthorized'
)

/** 被停、被下架时把原因常驻在顶上，不靠一次性的报错 */
const statusAlert = computed(() => {
  const g = game.value
  if (g?.status === 'suspended')
    return t('playtest.status.suspended', { date: date(g.delete_after ?? 0) })
  if (g?.status === 'taken_down')
    return t('playtest.status.takenDown', { reason: g.takedown_reason ?? '' })
  return ''
})

// ── 动作 ─────────────────────────────────────────────────────────────────────

function connect(): void {
  emit('update:open', false)
  void router.push({ path: '/preferences', query: { tab: 'models' } })
}

const canPublish = computed(
  () =>
    !acting.value &&
    !publishing.value &&
    (!rules.value || agreed.value) &&
    (!game.value || ['live', 'paused', 'empty'].includes(game.value.status))
)

async function publish(): Promise<void> {
  const path = props.projectPath
  if (!path || !canPublish.value) return
  publishing.value = true
  failure.value = null
  progress.value = null
  try {
    if (rules.value) {
      const accepted = await playtestAPI.acceptRules(rules.value.version)
      if (!accepted.ok) {
        failure.value = accepted.error
        return
      }
    }
    const result = await playtestAPI.publish(path, props.projectName, note.value)
    if (result.ok) {
      note.value = ''
      composing.value = false
      if (path === props.projectPath) await load()
      if (!props.open || path !== props.projectPath) message.success(t('playtest.published'))
    } else if (result.error.code !== 'cancelled') {
      if (path === props.projectPath) failure.value = result.error
      else message.error(failureText(result.error))
    }
  } finally {
    publishing.value = false
    progress.value = null
  }
}

function cancel(): void {
  if (props.projectPath) void playtestAPI.cancel(props.projectPath)
}

async function copyLink(): Promise<void> {
  if (!game.value) return
  await navigator.clipboard.writeText(game.value.url)
  message.success(t('playtest.copied'))
}

function openRules(): void {
  if (rules.value) void window.api.shell.openExternal(rules.value.url)
}

function openLink(): void {
  if (game.value) void window.api.shell.openExternal(game.value.url)
}

async function act(
  run: () => Promise<
    { ok: true; data: PlaytestGame | null } | { ok: false; error: PlaytestFailure }
  >
): Promise<void> {
  acting.value = true
  failure.value = null
  try {
    const result = await run()
    if (!result.ok) failure.value = result.error
    else if (connected.value) state.value = { ...connected.value, game: result.data }
  } finally {
    acting.value = false
  }
}

const rollback = (versionId: string): Promise<void> =>
  act(() => playtestAPI.rollback(game.value!.id, versionId))

function rotate(): void {
  confirmDialog({
    title: t('playtest.rotateConfirm'),
    okText: t('playtest.rotate'),
    cancelText: t('common.cancel'),
    centered: true,
    onOk: () => act(() => playtestAPI.rotate(game.value!.id))
  })
}

const pause = (): Promise<void> => act(() => playtestAPI.pause(game.value!.id))
const resume = (): Promise<void> => act(() => playtestAPI.resume(game.value!.id))

async function setTouch(on: boolean): Promise<void> {
  touchControls.value = on
  if (props.projectPath) await playtestAPI.setTouchControls(props.projectPath, on)
}

function remove(): void {
  confirmDialog({
    title: t('playtest.deleteConfirm'),
    okText: t('playtest.delete'),
    cancelText: t('common.cancel'),
    danger: true,
    focusCancel: true,
    centered: true,
    onOk: () =>
      act(async () => {
        const result = await playtestAPI.stop(game.value!.id)
        return result.ok ? { ok: true as const, data: null } : result
        // 名额数跟着变，重读一遍
      }).then(load)
  })
}
</script>

<template>
  <AppModal
    :open="open"
    :title="t('playtest.title')"
    :width="640"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <div class="playtest">
      <p v-if="loading && !state" class="muted">…</p>

      <!-- 没连 Box Plan -->
      <div v-else-if="needsConnect" class="connect">
        <PhGameController :size="32" weight="duotone" class="connect-icon" />
        <p>
          {{
            t(
              failure?.code === 'unauthorized'
                ? 'playtest.errors.unauthorized'
                : 'playtest.needPlan'
            )
          }}
        </p>
      </div>

      <!-- 发布中 -->
      <ol v-else-if="publishing" class="steps">
        <li v-for="stage in STAGES" :key="stage" :class="`step step--${stageState(stage)}`">
          <span class="step-icon">
            <PhCheck v-if="stageState(stage) === 'done'" :size="14" weight="bold" />
            <PhCircleNotch
              v-else-if="stageState(stage) === 'active'"
              :size="16"
              class="spin"
              weight="bold"
            />
            <PhCircle v-else :size="12" />
          </span>
          <span class="step-body">
            <span class="step-name">{{ t(`playtest.step.${stage}`) }}</span>
            <template v-if="stageState(stage) === 'active' && stageAmount">
              <AppProgress
                v-if="stagePercent !== null"
                :percent="stagePercent"
                size="small"
                :show-info="false"
              />
              <span class="muted small">{{ stageAmount }}</span>
            </template>
          </span>
        </li>
      </ol>

      <template v-else>
        <AppAlert v-if="statusAlert" type="warning" :message="statusAlert" show-icon />

        <!-- 已发布：封面、信息、扫码 -->
        <section v-if="published && game" class="hero">
          <div class="cover">
            <img v-if="coverUrl" :src="coverUrl" alt="" @error="coverFailed = true" />
            <PhGameController v-else :size="36" weight="duotone" />
          </div>
          <div class="facts">
            <div class="title-row">
              <span class="title">{{ game.title }}</span>
              <AppTag :tone="statusTone" size="small">
                {{ t(`playtest.statusName.${game.status}`) }}
              </AppTag>
            </div>
            <dl class="fact-list">
              <dt>{{ t('playtest.fact.version') }}</dt>
              <dd>
                {{ live?.label || '—' }}
                <span v-if="live" class="muted">
                  · {{ dateTime(live.published_at) }} · {{ mb(live.bytes) }}</span
                >
              </dd>
              <dt>{{ t('playtest.fact.opens') }}</dt>
              <dd>
                {{ game.plays?.total ?? 0 }}
                <span class="muted">
                  · {{ t('playtest.fact.recent', { n: game.plays?.last_7_days ?? 0 }) }}
                </span>
              </dd>
              <template v-if="game.mirror">
                <dt>{{ t('playtest.fact.mirror') }}</dt>
                <dd :class="{ muted: game.mirror !== 'on' }">
                  {{ t(`playtest.mirrorState.${game.mirror}`) }}
                </dd>
              </template>
            </dl>
          </div>
          <div v-if="qr" class="qr-frame" :title="t('playtest.scan')">
            <svg
              class="qr"
              :viewBox="`0 0 ${qr.size} ${qr.size}`"
              shape-rendering="crispEdges"
              role="img"
              :aria-label="t('playtest.scan')"
            >
              <path :d="qr.d" />
            </svg>
            <span class="qr-label">{{ t('playtest.scan') }}</span>
          </div>
        </section>

        <!-- 链接 -->
        <div v-if="published && game" class="link-bar">
          <span class="link-text" :title="game.url">{{ game.url }}</span>
          <AppButton size="small" variant="text" :aria-label="t('playtest.copy')" @click="copyLink">
            <PhCopy :size="16" />
          </AppButton>
          <AppButton size="small" variant="text" :aria-label="t('playtest.open')" @click="openLink">
            <PhArrowSquareOut :size="16" />
          </AppButton>
        </div>

        <!-- 没发布过：要发布的是什么、名额 -->
        <section v-if="!published" class="hero hero--new">
          <div class="cover"><PhGameController :size="36" weight="duotone" /></div>
          <div class="facts">
            <div class="title-row">
              <span class="title">{{ projectName }}</span>
            </div>
            <dl class="fact-list">
              <dt>{{ t('playtest.fact.version') }}</dt>
              <dd>{{ connected?.projectVersion || '—' }}</dd>
              <dt>Godot</dt>
              <dd>{{ connected?.godotVersion?.split('.').slice(0, 3).join('.') || '—' }}</dd>
              <dt>{{ t('playtest.fact.quota') }}</dt>
              <dd>
                {{ quota
                }}<span class="muted">
                  · {{ t('playtest.fact.sizeLimit', { size: sizeLimit }) }}</span
                >
              </dd>
            </dl>
          </div>
        </section>

        <AppAlert v-if="failure" type="error" :message="failureText(failure)" show-icon>
          <template v-if="failureLines.length" #description>
            <pre class="lines">{{ failureLines.join('\n') }}</pre>
          </template>
        </AppAlert>

        <!-- 发布新版本时的更新说明 -->
        <textarea
          v-if="composing"
          v-model="note"
          class="note"
          rows="3"
          maxlength="500"
          :placeholder="t('playtest.notePlaceholder')"
        />

        <!-- 没发布过：发布前的两项 -->
        <div v-if="!published" class="options">
          <div class="option-row">
            <span>{{ t('playtest.touchControls') }}</span>
            <AppSwitch :checked="touchControls" size="small" @update:checked="setTouch" />
          </div>
          <AppCheckbox v-if="rules" v-model:checked="agreed">
            {{ t('playtest.rulesAgree') }}
            <a href="#" @click.prevent.stop="openRules">{{ t('playtest.rulesName') }}</a>
          </AppCheckbox>
        </div>

        <!-- 已发布：版本记录 / 设置 -->
        <template v-if="published && game && !composing">
          <AppSegmented v-model="tab" :options="['versions', 'settings'] as const">
            <template #default="{ option }">{{ t(`playtest.tab.${option}`) }}</template>
          </AppSegmented>

          <ul v-if="tab === 'versions'" class="versions">
            <li v-for="v in game.versions" :key="v.id" :class="{ current: v.live }">
              <div class="version-main">
                <span class="version-title">
                  {{ v.label || dateTime(v.published_at) }}
                  <span v-if="v.label" class="muted small">{{ dateTime(v.published_at) }}</span>
                </span>
                <span v-if="v.note" class="version-note">{{ v.note }}</span>
              </div>
              <span class="muted small">{{ mb(v.bytes) }}</span>
              <AppTag v-if="v.live" tone="info" size="small">{{ t('playtest.current') }}</AppTag>
              <AppButton
                v-else-if="game.status === 'live' || game.status === 'paused'"
                size="small"
                variant="text"
                :disabled="acting"
                @click="rollback(v.id)"
              >
                {{ t('playtest.rollback') }}
              </AppButton>
            </li>
          </ul>

          <div v-else class="settings">
            <div class="option-row">
              <span>{{ t('playtest.touchControls') }}</span>
              <AppSwitch :checked="touchControls" size="small" @update:checked="setTouch" />
            </div>
            <div class="option-row">
              <span>{{ t('playtest.fact.quota') }}</span>
              <span class="muted"
                >{{ quota }} · {{ t('playtest.fact.sizeLimit', { size: sizeLimit }) }}</span
              >
            </div>
            <div class="danger-row">
              <AppButton
                size="small"
                :disabled="acting || game.status === 'taken_down'"
                @click="rotate"
              >
                {{ t('playtest.rotate') }}
              </AppButton>
              <AppButton
                v-if="game.status === 'paused'"
                size="small"
                :disabled="acting"
                @click="resume"
              >
                {{ t('playtest.resume') }}
              </AppButton>
              <AppButton
                v-else
                size="small"
                :disabled="acting || game.status !== 'live'"
                @click="pause"
              >
                {{ t('playtest.pause') }}
              </AppButton>
              <span class="spacer" />
              <AppButton size="small" danger :disabled="acting" @click="remove">
                {{ t('playtest.delete') }}
              </AppButton>
            </div>
          </div>
        </template>
      </template>
    </div>

    <template #footer>
      <div class="footer">
        <template v-if="needsConnect">
          <AppButton variant="primary" @click="connect">{{ t('playtest.connect') }}</AppButton>
        </template>
        <template v-else-if="publishing">
          <AppButton @click="cancel">{{ t('common.cancel') }}</AppButton>
        </template>
        <template v-else-if="!published">
          <AppButton variant="primary" :disabled="!canPublish" @click="publish">
            {{ t('playtest.publish') }}
          </AppButton>
        </template>
        <template v-else-if="composing">
          <AppButton @click="composing = false">{{ t('common.cancel') }}</AppButton>
          <AppButton variant="primary" :disabled="!canPublish" @click="publish">
            {{ t('playtest.publish') }}
          </AppButton>
        </template>
        <template v-else>
          <AppButton
            v-if="game && ['live', 'paused'].includes(game.status)"
            :disabled="acting"
            @click="composing = true"
          >
            {{ t('playtest.publishNew') }}
          </AppButton>
          <AppButton
            v-if="game?.status === 'paused'"
            variant="primary"
            :disabled="acting"
            @click="resume"
          >
            {{ t('playtest.resume') }}
          </AppButton>
          <AppButton v-else variant="primary" @click="copyLink">
            {{ t('playtest.copy') }}
          </AppButton>
        </template>
      </div>
    </template>
  </AppModal>
</template>

<style scoped>
.playtest {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}

.playtest p {
  margin: 0;
}

.muted {
  color: var(--color-text-muted);
}

.small {
  font-size: var(--font-size-xs);
}

/* ── 没连 Box Plan ── */
.connect {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-6) 0;
  text-align: center;
}

.connect-icon {
  color: var(--color-text-muted);
}

/* ── 封面 + 信息 + 扫码 ── */
.hero {
  display: flex;
  gap: var(--space-4);
  align-items: stretch;
}

.cover {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 192px;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border-radius: var(--radius-md);
  background: var(--color-bg-sunken);
  color: var(--color-text-muted);
}

.cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.facts {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.title-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.title {
  overflow: hidden;
  font-size: var(--font-size-md);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fact-list {
  display: grid;
  grid-template-columns: auto 1fr;
  column-gap: var(--space-3);
  row-gap: var(--space-1);
  margin: 0;
}

.fact-list dt {
  color: var(--color-text-muted);
}

.fact-list dd {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.qr-frame {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-1);
}

.qr {
  width: 96px;
  height: 96px;
  padding: var(--space-1);
  border-radius: var(--radius-md);
  background: var(--color-text-on-solid);
  fill: var(--color-bg-overlay);
}

.qr-label {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

/* ── 链接 ── */
.link-bar {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-1) var(--space-1) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-sunken);
}

.link-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: var(--font-size-xs);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── 发布中 ── */
.steps {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: 0;
  padding: var(--space-2) 0;
  list-style: none;
}

.step {
  display: flex;
  gap: var(--space-3);
  align-items: flex-start;
}

.step-icon {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
}

.step--done .step-icon {
  background: var(--color-success-bg);
  color: var(--color-success-text);
}

.step--active .step-icon {
  color: var(--color-accent-solid);
}

.step--pending {
  color: var(--color-text-muted);
}

.step-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.step--active .step-name {
  font-weight: 600;
}

.spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* ── 选项、设置 ── */
.options,
.settings {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.option-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 28px;
}

.danger-row {
  display: flex;
  gap: var(--space-2);
  padding-top: var(--space-3);
  border-top: 1px solid var(--color-border-subtle);
}

.spacer {
  flex: 1;
}

.settings .option-row + .option-row {
  padding-top: var(--space-3);
  border-top: 1px solid var(--color-border-subtle);
}

/* ── 版本记录 ── */
.versions {
  display: flex;
  flex-direction: column;
  max-height: 220px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.versions li {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) 0;
}

.versions li + li {
  border-top: 1px solid var(--color-border-subtle);
}

.version-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.version-title {
  display: flex;
  gap: var(--space-2);
  align-items: baseline;
}

.version-note {
  overflow: hidden;
  color: var(--color-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── 输入、错误 ── */
.note {
  width: 100%;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-sunken);
  color: var(--color-text-primary);
  font-family: inherit;
  font-size: var(--font-size-sm);
  resize: vertical;
}

.lines {
  margin: var(--space-2) 0 0;
  max-height: 160px;
  overflow: auto;
  font-family: var(--font-mono);
  font-size: var(--font-size-xs);
  white-space: pre-wrap;
  word-break: break-all;
}

.footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}
</style>
