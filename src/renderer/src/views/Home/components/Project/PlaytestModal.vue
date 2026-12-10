<script setup lang="ts">
/**
 * 项目右键 →「发布试玩」：本机导出网页版、上传，给出一条能发给别人的链接。
 * 设计见 docs/云端工作台设计-2026-12-08.md 第 12 节，服务端见 apps/playtest-host。
 *
 * 弹窗常驻在项目区里，关掉不打断正在进行的发布；再打开同一个项目接着看进度。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'

import type {
  PlaytestFailure,
  PlaytestGame,
  PlaytestProgress,
  PlaytestProjectState
} from '@core/shared/playtest'
import { playtestAPI } from '@renderer/api/playtest'
import AppButton from '@renderer/components/AppButton.vue'
import AppCheckbox from '@renderer/components/AppCheckbox.vue'
import AppModal from '@renderer/components/AppModal.vue'
import AppProgress from '@renderer/components/AppProgress.vue'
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
const showMore = ref(false)
const acting = ref(false)
const note = ref('')
const touchControls = ref(true)
const agreed = ref(false)

const game = computed<PlaytestGame | null>(() => (state.value?.connected ? state.value.game : null))
/** 没同意当前版本的发布规范时要先勾选；同意过就不出现 */
const rules = computed(() =>
  state.value?.connected && state.value.rules && !state.value.rules.accepted
    ? state.value.rules
    : null
)

const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`
const date = (sec: number): string => new Date(sec * 1000).toLocaleDateString()
const dateTime = (sec: number): string => new Date(sec * 1000).toLocaleString()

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
    if (result.ok) state.value = result.data
    else failure.value = result.error
  } finally {
    loading.value = false
  }
}

watch(
  () => [props.open, props.projectPath] as const,
  ([open]) => {
    showMore.value = false
    note.value = ''
    agreed.value = false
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

const progressText = computed(() => {
  const p = progress.value
  if (!p) return t('playtest.stage.export')
  const amount = p.total ? ` ${mb(p.done ?? 0)} / ${mb(p.total)}` : ''
  return t(`playtest.stage.${p.stage}`) + amount
})
const progressPercent = computed(() => {
  const p = progress.value
  return p?.total ? ((p.done ?? 0) / p.total) * 100 : null
})

function failureText(f: PlaytestFailure): string {
  const d = f.detail ?? {}
  switch (f.code) {
    case 'games_limit':
      return state.value?.connected && state.value.tier === 'free'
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

function connect(): void {
  emit('update:open', false)
  void router.push({ path: '/preferences', query: { tab: 'models' } })
}

async function publish(): Promise<void> {
  const path = props.projectPath
  if (!path || publishing.value) return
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
      if (state.value?.connected && state.value.rules) {
        state.value = { ...state.value, rules: { ...state.value.rules, accepted: true } }
      }
    }
    const result = await playtestAPI.publish(path, props.projectName, note.value)
    if (result.ok) {
      note.value = ''
      if (state.value?.connected) state.value = { ...state.value, game: result.data }
      // 第一次发布多占一个名额，重读一遍
      if (path === props.projectPath) void load()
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
    else if (state.value?.connected) state.value = { ...state.value, game: result.data }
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

const plays = computed(() => game.value?.plays)
const quota = computed(() =>
  state.value?.connected
    ? t('playtest.quota', { used: state.value.activeGames, limit: state.value.limits.games })
    : ''
)

function stop(): void {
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
    :width="520"
    hide-footer
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <div class="playtest">
      <p v-if="loading && !state" class="muted">…</p>

      <template v-else-if="needsConnect">
        <p>
          {{
            t(
              failure?.code === 'unauthorized'
                ? 'playtest.errors.unauthorized'
                : 'playtest.needPlan'
            )
          }}
        </p>
        <div class="actions">
          <AppButton variant="primary" @click="connect">{{ t('playtest.connect') }}</AppButton>
        </div>
      </template>

      <template v-else>
        <template v-if="game && game.status !== 'empty'">
          <div class="link-row">
            <a class="link" href="#" @click.prevent="openLink">{{ game.url }}</a>
            <AppButton size="small" @click="copyLink">{{ t('playtest.copy') }}</AppButton>
          </div>
          <p v-if="plays && plays.total" class="muted">
            {{ t('playtest.plays', { total: plays.total, recent: plays.last_7_days }) }}
          </p>
          <p v-if="game.status === 'paused'" class="muted">{{ t('playtest.status.paused') }}</p>
          <p v-else-if="game.status === 'suspended'" class="error">
            {{ t('playtest.status.suspended', { date: date(game.delete_after ?? 0) }) }}
          </p>
          <p v-else-if="game.status === 'taken_down'" class="error">
            {{ t('playtest.status.takenDown', { reason: game.takedown_reason ?? '' }) }}
          </p>
        </template>

        <div v-if="publishing" class="progress">
          <span>{{ progressText }}</span>
          <AppProgress
            v-if="progressPercent !== null"
            :percent="progressPercent"
            size="small"
            :show-info="false"
          />
        </div>

        <div v-if="failure" class="error">
          <p>{{ failureText(failure) }}</p>
          <pre v-if="failureLines.length" class="lines">{{ failureLines.join('\n') }}</pre>
        </div>

        <textarea
          v-if="!publishing && game && ['live', 'paused'].includes(game.status)"
          v-model="note"
          class="note"
          rows="2"
          maxlength="500"
          :placeholder="t('playtest.notePlaceholder')"
        />

        <AppCheckbox v-if="rules && !publishing" v-model:checked="agreed">
          {{ t('playtest.rulesAgree') }}
          <a href="#" @click.prevent.stop="openRules">{{ t('playtest.rulesName') }}</a>
        </AppCheckbox>

        <div class="actions">
          <AppButton
            v-if="game && game.status !== 'empty' && !publishing"
            :disabled="acting"
            @click="showMore = !showMore"
          >
            {{ t('playtest.more') }}
          </AppButton>
          <AppButton v-if="publishing" @click="cancel">{{ t('common.cancel') }}</AppButton>
          <template v-else-if="!game || ['live', 'paused', 'empty'].includes(game.status)">
            <AppButton v-if="game?.status === 'paused'" :disabled="acting" @click="resume">
              {{ t('playtest.resume') }}
            </AppButton>
            <AppButton
              variant="primary"
              :disabled="acting || (!!rules && !agreed)"
              @click="publish"
            >
              {{
                game && game.status !== 'empty' ? t('playtest.publishNew') : t('playtest.publish')
              }}
            </AppButton>
          </template>
        </div>

        <div v-if="showMore && game" class="more">
          <ul v-if="game.versions.length" class="versions">
            <li v-for="v in game.versions" :key="v.id">
              <span class="version">
                <span>{{ v.label ? `${v.label} · ` : '' }}{{ dateTime(v.published_at) }}</span>
                <span v-if="v.note" class="muted">{{ v.note }}</span>
              </span>
              <span class="muted">{{ mb(v.bytes) }}</span>
              <span v-if="v.live" class="muted">{{ t('playtest.current') }}</span>
              <AppButton
                v-else-if="game.status === 'live' || game.status === 'paused'"
                size="small"
                :disabled="acting"
                @click="rollback(v.id)"
              >
                {{ t('playtest.rollback') }}
              </AppButton>
            </li>
          </ul>
          <AppCheckbox :checked="touchControls" @update:checked="setTouch">
            {{ t('playtest.touchControls') }}
          </AppCheckbox>
          <p v-if="quota" class="muted">{{ quota }}</p>
          <div class="more-actions">
            <AppButton
              v-if="game.status !== 'taken_down'"
              size="small"
              :disabled="acting"
              @click="rotate"
            >
              {{ t('playtest.rotate') }}
            </AppButton>
            <AppButton v-if="game.status === 'live'" size="small" :disabled="acting" @click="pause">
              {{ t('playtest.pause') }}
            </AppButton>
            <AppButton size="small" danger :disabled="acting" @click="stop">
              {{ t('playtest.delete') }}
            </AppButton>
          </div>
        </div>
      </template>
    </div>
  </AppModal>
</template>

<style scoped>
.playtest {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}

.playtest p {
  margin: 0;
}

.muted {
  color: var(--color-text-muted);
}

.link-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.link {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-accent-solid);
}

.progress {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.error {
  color: var(--color-danger-text);
}

.lines {
  margin: var(--space-2) 0 0;
  padding: var(--space-2);
  max-height: 160px;
  overflow: auto;
  border-radius: var(--radius-md);
  background: var(--color-bg-sunken);
  color: var(--color-text-primary);
  font-family: var(--font-mono);
  font-size: var(--font-size-xs);
  white-space: pre-wrap;
  word-break: break-all;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}

.more {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-3);
  border-top: 1px solid var(--color-border-subtle);
}

.versions {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.versions li {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.versions li > :first-child {
  flex: 1;
}

.version {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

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

.more-actions {
  display: flex;
  gap: var(--space-2);
}
</style>
