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

const game = computed<PlaytestGame | null>(() => (state.value?.connected ? state.value.game : null))

const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`
const date = (sec: number): string => new Date(sec * 1000).toLocaleDateString()
const dateTime = (sec: number): string => new Date(sec * 1000).toLocaleString()

async function load(): Promise<void> {
  const path = props.projectPath
  if (!path) return
  loading.value = true
  failure.value = null
  try {
    const [result, running] = await Promise.all([
      playtestAPI.state(path),
      playtestAPI.running(path)
    ])
    if (path !== props.projectPath) return
    publishing.value = running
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
    const result = await playtestAPI.publish(path, props.projectName)
    if (result.ok) {
      if (state.value?.connected) state.value = { ...state.value, game: result.data }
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

function stop(): void {
  confirmDialog({
    title: t('playtest.stopConfirm'),
    okText: t('playtest.stop'),
    cancelText: t('common.cancel'),
    danger: true,
    focusCancel: true,
    centered: true,
    onOk: () =>
      act(async () => {
        const result = await playtestAPI.stop(game.value!.id)
        return result.ok ? { ok: true as const, data: null } : result
      })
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
          <p v-if="game.status === 'suspended'" class="error">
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

        <div class="actions">
          <AppButton
            v-if="game && game.status !== 'empty' && !publishing"
            :disabled="acting"
            @click="showMore = !showMore"
          >
            {{ t('playtest.more') }}
          </AppButton>
          <AppButton v-if="publishing" @click="cancel">{{ t('common.cancel') }}</AppButton>
          <AppButton
            v-else-if="!game || game.status === 'live' || game.status === 'empty'"
            variant="primary"
            :disabled="acting"
            @click="publish"
          >
            {{ game && game.status === 'live' ? t('playtest.publishNew') : t('playtest.publish') }}
          </AppButton>
        </div>

        <div v-if="showMore && game" class="more">
          <ul v-if="game.versions.length" class="versions">
            <li v-for="v in game.versions" :key="v.id">
              <span>{{ dateTime(v.published_at) }}</span>
              <span class="muted">{{ mb(v.bytes) }}</span>
              <span v-if="v.live" class="muted">{{ t('playtest.current') }}</span>
              <AppButton
                v-else-if="game.status === 'live'"
                size="small"
                :disabled="acting"
                @click="rollback(v.id)"
              >
                {{ t('playtest.rollback') }}
              </AppButton>
            </li>
          </ul>
          <div class="more-actions">
            <AppButton
              v-if="game.status !== 'taken_down'"
              size="small"
              :disabled="acting"
              @click="rotate"
            >
              {{ t('playtest.rotate') }}
            </AppButton>
            <AppButton size="small" danger :disabled="acting" @click="stop">
              {{ t('playtest.stop') }}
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

.more-actions {
  display: flex;
  gap: var(--space-2);
}
</style>
