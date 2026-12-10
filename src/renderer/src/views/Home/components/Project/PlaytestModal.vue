<script setup lang="ts">
/**
 * 项目右键 →「发布试玩」：本机导出网页版、上传，给出一条能发给别人的链接。
 * 设计见 docs/云端工作台设计-2026-12-08.md 第 12 节，服务端见 apps/playtest-host。
 *
 * 三种样子：
 * - 没发布过：横幅（项目名）、版本 / Godot / 名额三格、手机触屏开关、发布规范，主按钮「发布」；
 * - 发布中：六步各自的状态，上传带进度；
 * - 发布过：封面横幅（标题、状态、版本叠在上面，右上角「⋯」里是换链接 / 下架 / 删除）、
 *   打开次数 / 当前版本 / 国内加速三格、链接和扫码、版本记录；主按钮「复制链接」，
 *   「发布新版本」展开后才出更新说明和触屏开关（它是导出选项，只影响下一次发布）。
 * 名额放在底栏左边。
 *
 * 弹窗常驻在项目区里，关掉不打断正在进行的发布；再打开同一个项目接着看进度。
 */
import {
  PhArrowSquareOut,
  PhArrowsClockwise,
  PhCheck,
  PhCircle,
  PhCircleNotch,
  PhCopy,
  PhDotsThree,
  PhEyeSlash,
  PhGameController,
  PhPlay,
  PhTrash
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
import AppDropdown from '@renderer/components/AppDropdown.vue'
import AppMenu from '@renderer/components/AppMenu.vue'
import AppMenuItem from '@renderer/components/AppMenuItem.vue'
import AppProgress from '@renderer/components/AppProgress.vue'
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

// 封面跟着当前版本换，带上版本号免得显示上一版的缓存
const coverUrl = computed(() => {
  if (!game.value || coverFailed.value) return null
  const version = game.value.versions.find((v) => v.live)?.id ?? ''
  return `${game.value.url}index.cover.jpg?v=${version}`
})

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
const sizeLimit = computed(() =>
  connected.value ? `${Math.round(connected.value.limits.bytes / 1024 / 1024)} MB` : ''
)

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

function onMenu(key: string): void {
  if (key === 'rotate') rotate()
  else if (key === 'pause') void pause()
  else if (key === 'resume') void resume()
  else if (key === 'delete') remove()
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
    :width="600"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <div class="playtest">
      <p v-if="loading && !state" class="muted">…</p>

      <!-- 没连 Box Plan -->
      <div v-else-if="needsConnect" class="connect">
        <PhGameController :size="40" weight="duotone" class="connect-icon" />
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
      <section v-else-if="publishing" class="publishing">
        <div class="banner banner--blank">
          <div class="banner-foot">
            <span class="banner-title">{{ game?.title || projectName }}</span>
          </div>
        </div>
        <ol class="steps">
          <li v-for="stage in STAGES" :key="stage" :class="`step step--${stageState(stage)}`">
            <span class="step-icon">
              <PhCheck v-if="stageState(stage) === 'done'" :size="12" weight="bold" />
              <PhCircleNotch
                v-else-if="stageState(stage) === 'active'"
                :size="16"
                class="spin"
                weight="bold"
              />
              <PhCircle v-else :size="8" weight="fill" />
            </span>
            <span class="step-name">{{ t(`playtest.step.${stage}`) }}</span>
            <span v-if="stageState(stage) === 'active' && stageAmount" class="step-amount">
              {{ stageAmount }}
            </span>
            <AppProgress
              v-if="stageState(stage) === 'active' && stagePercent !== null"
              class="step-bar"
              :percent="stagePercent"
              size="small"
              :show-info="false"
            />
          </li>
        </ol>
      </section>

      <template v-else>
        <!-- 横幅：发布过的是封面，没发布过的是项目名 -->
        <div class="banner" :class="{ 'banner--blank': !published || !coverUrl }">
          <template v-if="published && coverUrl">
            <img class="banner-ambient" :src="coverUrl" alt="" aria-hidden="true" />
            <img
              class="banner-image"
              :src="coverUrl"
              :alt="game?.title"
              @error="coverFailed = true"
            />
          </template>
          <PhGameController v-else class="banner-icon" :size="44" weight="duotone" />
          <div class="banner-foot">
            <div class="banner-heading">
              <span class="banner-title">{{ published ? game?.title : projectName }}</span>
              <AppTag v-if="published && game" :tone="statusTone" size="small">
                {{ t(`playtest.statusName.${game.status}`) }}
              </AppTag>
            </div>
            <span v-if="published && live" class="banner-meta">
              <template v-if="live.label">{{ live.label }} · </template
              >{{ dateTime(live.published_at) }} · {{ mb(live.bytes) }}
            </span>
          </div>
          <div v-if="published && game" class="banner-menu">
            <AppDropdown :trigger="['click']" placement="bottomRight">
              <button class="icon-button" type="button" :aria-label="t('playtest.more')">
                <PhDotsThree :size="20" weight="bold" />
              </button>
              <template #overlay>
                <AppMenu @click="(info: { key: string | number }) => onMenu(String(info.key))">
                  <AppMenuItem item-key="rotate" :disabled="acting || game.status === 'taken_down'">
                    <template #icon><PhArrowsClockwise /></template>
                    {{ t('playtest.rotate') }}
                  </AppMenuItem>
                  <AppMenuItem v-if="game.status === 'paused'" item-key="resume" :disabled="acting">
                    <template #icon><PhPlay /></template>
                    {{ t('playtest.resume') }}
                  </AppMenuItem>
                  <AppMenuItem v-else item-key="pause" :disabled="acting || game.status !== 'live'">
                    <template #icon><PhEyeSlash /></template>
                    {{ t('playtest.pause') }}
                  </AppMenuItem>
                  <AppMenuItem item-key="delete" danger :disabled="acting">
                    <template #icon><PhTrash /></template>
                    {{ t('playtest.delete') }}
                  </AppMenuItem>
                </AppMenu>
              </template>
            </AppDropdown>
          </div>
        </div>

        <AppAlert v-if="statusAlert" type="warning" :message="statusAlert" show-icon />

        <!-- 三格数字 -->
        <div class="stats">
          <template v-if="published && game">
            <div class="stat">
              <span class="stat-value">{{ game.plays?.total ?? 0 }}</span>
              <span class="stat-label">{{ t('playtest.fact.opens') }}</span>
            </div>
            <div class="stat">
              <span class="stat-value">{{ game.plays?.last_7_days ?? 0 }}</span>
              <span class="stat-label">{{ t('playtest.fact.recent') }}</span>
            </div>
            <div v-if="game.mirror" class="stat">
              <span class="stat-value" :class="{ 'stat-value--off': game.mirror !== 'on' }">
                {{ t(`playtest.mirrorState.${game.mirror}`) }}
              </span>
              <span class="stat-label">{{ t('playtest.fact.mirror') }}</span>
            </div>
          </template>
          <template v-else>
            <div class="stat">
              <span class="stat-value">{{ connected?.projectVersion || '—' }}</span>
              <span class="stat-label">{{ t('playtest.fact.version') }}</span>
            </div>
            <div class="stat">
              <span class="stat-value">
                {{ connected?.godotVersion?.split('.').slice(0, 3).join('.') || '—' }}
              </span>
              <span class="stat-label">Godot</span>
            </div>
            <div class="stat">
              <span class="stat-value">
                {{ connected ? `${connected.activeGames} / ${connected.limits.games}` : '—' }}
              </span>
              <span class="stat-label">
                {{ t('playtest.fact.quota') }}
                <span class="stat-sub"
                  >· {{ t('playtest.fact.sizeLimit', { size: sizeLimit }) }}</span
                >
              </span>
            </div>
          </template>
        </div>

        <!-- 链接和扫码 -->
        <div v-if="published && game" class="share">
          <div class="share-main">
            <span class="share-url" :title="game.url">{{ game.url }}</span>
            <div class="share-actions">
              <AppButton size="small" variant="soft" @click="copyLink">
                <template #icon><PhCopy /></template>
                {{ t('playtest.copy') }}
              </AppButton>
              <AppButton size="small" variant="text" @click="openLink">
                <template #icon><PhArrowSquareOut /></template>
                {{ t('playtest.open') }}
              </AppButton>
            </div>
          </div>
          <div v-if="qr" class="share-qr">
            <svg
              class="qr"
              :viewBox="`0 0 ${qr.size} ${qr.size}`"
              shape-rendering="crispEdges"
              role="img"
              :aria-label="t('playtest.scan')"
            >
              <path :d="qr.d" />
            </svg>
          </div>
        </div>

        <AppAlert v-if="failure" type="error" :message="failureText(failure)" show-icon>
          <template v-if="failureLines.length" #description>
            <pre class="lines">{{ failureLines.join('\n') }}</pre>
          </template>
        </AppAlert>

        <!-- 发布选项：第一次发布，或点了「发布新版本」 -->
        <div v-if="!published || composing" class="panel">
          <textarea
            v-if="composing"
            v-model="note"
            class="note"
            rows="3"
            maxlength="500"
            :placeholder="t('playtest.notePlaceholder')"
          />
          <label class="panel-row">
            <span>{{ t('playtest.touchControls') }}</span>
            <AppSwitch :checked="touchControls" size="small" @update:checked="setTouch" />
          </label>
          <div v-if="rules" class="panel-row">
            <AppCheckbox v-model:checked="agreed">
              {{ t('playtest.rulesAgree') }}
              <a href="#" class="inline-link" @click.prevent.stop="openRules">{{
                t('playtest.rulesName')
              }}</a>
            </AppCheckbox>
          </div>
        </div>

        <!-- 版本记录 -->
        <section v-if="published && game && !composing" class="history">
          <header class="section-head">
            <span>{{ t('playtest.tab.versions') }}</span>
            <span class="muted">{{ game.versions.length }}</span>
          </header>
          <ul class="versions">
            <li v-for="v in game.versions" :key="v.id" :class="{ current: v.live }">
              <span class="version-dot" />
              <div class="version-main">
                <span class="version-title">
                  {{ v.label || dateTime(v.published_at) }}
                  <span v-if="v.label" class="version-time">{{ dateTime(v.published_at) }}</span>
                </span>
                <span v-if="v.note" class="version-note">{{ v.note }}</span>
              </div>
              <span class="version-size">{{ mb(v.bytes) }}</span>
              <AppTag v-if="v.live" tone="info" size="small">{{ t('playtest.current') }}</AppTag>
              <AppButton
                v-else-if="game.status === 'live' || game.status === 'paused'"
                class="version-rollback"
                size="small"
                variant="text"
                :disabled="acting"
                @click="rollback(v.id)"
              >
                {{ t('playtest.rollback') }}
              </AppButton>
            </li>
          </ul>
        </section>
      </template>
    </div>

    <template #footer>
      <div class="footer">
        <span v-if="published && !publishing && !needsConnect" class="footer-quota">
          {{ quota }}
        </span>
        <span class="spacer" />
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

.spacer {
  flex: 1;
}

/* ── 没连 Box Plan ── */
.connect {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-8) 0 var(--space-6);
  color: var(--color-text-secondary);
  text-align: center;
}

.connect-icon {
  color: var(--color-text-muted);
}

/* ── 横幅 ── */
.banner {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 208px;
  overflow: hidden;
  border-radius: var(--radius-lg);
  background: var(--color-bg-sunken);
  isolation: isolate;
}

/* 没有封面时：一层很淡的强调色光晕，不是一块死灰 */
.banner--blank {
  background:
    radial-gradient(
      120% 90% at 20% 0%,
      color-mix(in srgb, var(--color-accent-solid) 22%, transparent),
      transparent 60%
    ),
    var(--color-bg-sunken);
}

.publishing .banner {
  height: 112px;
}

/* 截图常带黑边：后面垫一层放大、模糊的同一张图，前面完整放截图 */
.banner-ambient {
  position: absolute;
  inset: -24px;
  width: calc(100% + 48px);
  height: calc(100% + 48px);
  object-fit: cover;
  filter: blur(24px) saturate(1.2);
  opacity: 0.55;
  z-index: -2;
}

.banner-image {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  z-index: -1;
}

.banner-icon {
  color: var(--color-text-muted);
  margin-bottom: var(--space-8);
}

.banner-foot {
  position: absolute;
  inset: auto 0 0 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-8) var(--space-4) var(--space-3);
}

/* 压在截图上的字：底下垫一层暗色渐变，字用白色，深浅主题都一样 */
.banner:not(.banner--blank) .banner-foot {
  background: linear-gradient(to top, var(--color-bg-overlay), transparent);
  color: var(--color-text-on-solid);
}

.banner:not(.banner--blank) .banner-meta {
  color: color-mix(in srgb, var(--color-text-on-solid) 75%, transparent);
}

.banner-heading {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.banner-title {
  overflow: hidden;
  font-size: var(--font-size-lg);
  font-weight: 600;
  letter-spacing: -0.01em;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.banner-meta {
  font-size: var(--font-size-xs);
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.banner-menu {
  position: absolute;
  top: var(--space-2);
  right: var(--space-2);
}

.icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--color-bg-overlay) 70%, transparent);
  color: var(--color-text-on-solid);
  cursor: pointer;
  backdrop-filter: blur(8px);
  transition: background-color 0.15s ease;
}

.icon-button:hover {
  background: var(--color-bg-overlay);
}

.icon-button:focus-visible {
  outline: 2px solid var(--color-accent-solid);
  outline-offset: 2px;
}

/* ── 三格数字 ── */
.stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-2);
}

.stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  background: var(--color-bg-sunken);
}

.stat-value {
  overflow: hidden;
  font-size: var(--font-size-lg);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stat-value--off {
  color: var(--color-text-muted);
}

.stat-label {
  overflow: hidden;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stat-sub {
  color: var(--color-text-muted);
  opacity: 0.8;
}

/* ── 链接和扫码 ── */
.share {
  display: flex;
  align-items: stretch;
  gap: var(--space-3);
  padding: var(--space-3);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
}

.share-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: var(--space-3);
  padding-left: var(--space-1);
}

.share-url {
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.share-actions {
  display: flex;
  gap: var(--space-1);
}

.share-qr {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-1);
}

.qr {
  width: 76px;
  height: 76px;
  padding: 3px;
  border-radius: var(--radius-sm);
  background: var(--color-text-on-solid);
  fill: var(--n-950);
}

/* ── 发布选项 ── */
.panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-lg);
  background: var(--color-bg-sunken);
}

.panel-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 28px;
  cursor: default;
}

.inline-link {
  color: var(--color-accent-solid);
}

.note {
  width: 100%;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-surface);
  color: var(--color-text-primary);
  font-family: inherit;
  font-size: var(--font-size-sm);
  resize: vertical;
  transition: border-color 0.15s ease;
}

.note:focus {
  border-color: var(--color-accent-solid);
  outline: none;
}

/* ── 版本记录 ── */
.history {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.section-head {
  display: flex;
  gap: var(--space-2);
  font-size: var(--font-size-xs);
  font-weight: 600;
  color: var(--color-text-secondary);
}

.versions {
  display: flex;
  flex-direction: column;
  max-height: 196px;
  margin: 0;
  padding: var(--space-1) 0;
  overflow-y: auto;
  list-style: none;
  border-radius: var(--radius-lg);
  background: var(--color-bg-sunken);
}

.versions li {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 44px;
  padding: var(--space-2) var(--space-4);
}

.version-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-border);
}

.versions li.current .version-dot {
  background: var(--color-success-solid);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-success-solid) 25%, transparent);
}

.version-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.version-title {
  display: flex;
  gap: var(--space-2);
  align-items: baseline;
  font-weight: 500;
}

.version-time,
.version-size {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.version-note {
  overflow: hidden;
  font-size: var(--font-size-xs);
  color: var(--color-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.version-rollback {
  opacity: 0;
  transition: opacity 0.15s ease;
}

.versions li:hover .version-rollback,
.version-rollback:focus-visible {
  opacity: 1;
}

/* ── 发布中 ── */
.publishing {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.steps {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: var(--space-2) 0;
  list-style: none;
}

.step {
  position: relative;
  display: grid;
  grid-template-columns: 24px 1fr auto;
  align-items: center;
  column-gap: var(--space-3);
  padding: var(--space-2) 0;
}

/* 步骤之间的竖线 */
.step:not(:last-child)::after {
  content: '';
  position: absolute;
  left: 11.5px;
  top: calc(50% + 12px);
  height: calc(100% - 24px);
  width: 1px;
  background: var(--color-border-subtle);
}

.step-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  color: var(--color-text-muted);
}

.step--done .step-icon {
  background: var(--color-success-bg);
  color: var(--color-success-text);
}

.step--active .step-icon {
  color: var(--color-accent-solid);
}

.step-name {
  color: var(--color-text-muted);
}

.step--done .step-name {
  color: var(--color-text-secondary);
}

.step--active .step-name {
  color: var(--color-text-primary);
  font-weight: 600;
}

.step-amount {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.step-bar {
  grid-column: 2 / 4;
  margin-top: var(--space-1);
}

.spin {
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* ── 错误、底栏 ── */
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
  align-items: center;
  gap: var(--space-2);
}

.footer-quota {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}
</style>
