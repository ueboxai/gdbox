<script setup lang="ts">
/**
 * Box Plan 卡片 →「我的试玩」：账号下全部试玩和名额。
 *
 * 和项目右键里的「发布试玩」弹窗分工：那边按项目发布、回滚、换链接；这里不看项目，
 * 项目文件夹删了、换了电脑也能在这里下架或删除，腾出名额。
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import type { PlaytestFailure, PlaytestGame, PlaytestOverview } from '@core/shared/playtest'
import { playtestAPI } from '@renderer/api/playtest'
import AppButton from '@renderer/components/AppButton.vue'
import AppModal from '@renderer/components/AppModal.vue'
import { confirmDialog } from '@renderer/utils/dialog'
import { message } from '@renderer/utils/messageManager'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ (e: 'update:open', value: boolean): void }>()
const { t, te } = useI18n()

const overview = ref<PlaytestOverview | null>(null)
const failure = ref<PlaytestFailure | null>(null)
const acting = ref<string | null>(null)

const date = (sec: number): string => new Date(sec * 1000).toLocaleDateString()

async function load(): Promise<void> {
  const result = await playtestAPI.overview()
  if (result.ok) {
    overview.value = result.data
    failure.value = null
  } else failure.value = result.error
}

watch(
  () => props.open,
  (open) => {
    if (open) void load()
  },
  { immediate: true }
)

const quota = computed(() => {
  const o = overview.value
  if (!o) return ''
  const used = o.games.filter((g) => g.status !== 'suspended').length
  return t('playtest.quota', { used, limit: o.limits.games })
})

function statusText(game: PlaytestGame): string {
  if (game.status === 'paused') return t('playtest.status.paused')
  if (game.status === 'suspended')
    return t('playtest.status.suspended', { date: date(game.delete_after ?? 0) })
  if (game.status === 'taken_down')
    return t('playtest.status.takenDown', { reason: game.takedown_reason ?? '' })
  return ''
}

function failureText(f: PlaytestFailure): string {
  const key = `playtest.errors.${f.code}`
  return te(key) ? t(key) : t('playtest.errors.unknown', { code: f.code })
}

async function act(
  game: PlaytestGame,
  run: () => Promise<{ ok: boolean; error?: PlaytestFailure }>
): Promise<void> {
  acting.value = game.id
  try {
    const result = await run()
    if (!result.ok && result.error) message.error(failureText(result.error))
    await load()
  } finally {
    acting.value = null
  }
}

const pause = (game: PlaytestGame): Promise<void> => act(game, () => playtestAPI.pause(game.id))
const resume = (game: PlaytestGame): Promise<void> => act(game, () => playtestAPI.resume(game.id))

function openLink(game: PlaytestGame): void {
  void window.api.shell.openExternal(game.url)
}

async function copy(game: PlaytestGame): Promise<void> {
  await navigator.clipboard.writeText(game.url)
  message.success(t('playtest.copied'))
}

function remove(game: PlaytestGame): void {
  confirmDialog({
    title: t('playtest.deleteConfirm'),
    okText: t('playtest.delete'),
    cancelText: t('common.cancel'),
    danger: true,
    focusCancel: true,
    centered: true,
    onOk: () => act(game, () => playtestAPI.stop(game.id))
  })
}
</script>

<template>
  <AppModal
    :open="open"
    :title="t('playtest.listTitle')"
    :width="600"
    hide-footer
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <div class="list">
      <p v-if="failure" class="error">{{ failureText(failure) }}</p>
      <template v-else-if="overview">
        <p class="muted">{{ quota }}</p>
        <p v-if="!overview.games.length" class="muted">{{ t('playtest.listEmpty') }}</p>
        <ul v-else class="games">
          <li v-for="game in overview.games" :key="game.id">
            <div class="info">
              <span class="name">{{ game.title }}</span>
              <a class="link" href="#" @click.prevent="openLink(game)">{{ game.url }}</a>
              <span v-if="statusText(game)" class="muted">{{ statusText(game) }}</span>
              <span v-if="game.plays?.total" class="muted">
                {{
                  t('playtest.plays', {
                    total: game.plays.total,
                    recent: game.plays.last_7_days
                  })
                }}
              </span>
            </div>
            <div class="row-actions">
              <AppButton size="small" @click="copy(game)">{{ t('playtest.copy') }}</AppButton>
              <AppButton
                v-if="game.status === 'live'"
                size="small"
                :disabled="acting === game.id"
                @click="pause(game)"
              >
                {{ t('playtest.pause') }}
              </AppButton>
              <AppButton
                v-else-if="game.status === 'paused'"
                size="small"
                :disabled="acting === game.id"
                @click="resume(game)"
              >
                {{ t('playtest.resume') }}
              </AppButton>
              <AppButton size="small" danger :disabled="acting === game.id" @click="remove(game)">
                {{ t('playtest.delete') }}
              </AppButton>
            </div>
          </li>
        </ul>
      </template>
      <p v-else class="muted">…</p>
    </div>
  </AppModal>
</template>

<style scoped>
.list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}

.list p {
  margin: 0;
}

.muted {
  color: var(--color-text-muted);
}

.error {
  color: var(--color-danger-text);
}

.games {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.games li {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) 0;
  border-top: 1px solid var(--color-border-subtle);
}

.info {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.name {
  font-weight: 600;
}

.link {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-accent-solid);
}

.row-actions {
  display: flex;
  gap: var(--space-2);
}
</style>
