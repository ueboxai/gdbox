<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import {
  PhArrowLeft,
  PhCube,
  PhFolderOpen,
  PhMagnifyingGlass,
  PhPlus,
  PhSparkle,
  PhImages
} from '@phosphor-icons/vue'
import AppButton from '@renderer/components/AppButton.vue'
import AppSegmented from '@renderer/components/AppSegmented.vue'
import ReferenceGenerator from './ReferenceGenerator.vue'
import { useReferenceGeneration } from '@renderer/store/modules/referenceGeneration'
import ReferenceBoardCard from '@renderer/views/Assistant/components/ReferenceBoardCard.vue'
import { useAgentStreamStore } from '@renderer/store/modules/agentStream'
import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import type { AgentProcessItem } from '@renderer/views/Assistant/components/AgentProcessLog.types'
import { useReferenceWorkspace } from '@renderer/store/modules/referenceWorkspace'
import { referenceWorkspaceAPI } from '@renderer/api/referenceWorkspace'
import { prepareReferenceDraft } from '@renderer/utils/referenceDraft'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import type {
  ReferenceCandidate,
  ReferenceDecision,
  ReferenceKind
} from '@core/shared/referenceBoard'

const { t } = useI18n()
const key = 'assistant.referenceBoard.'
const router = useRouter()
const route = useRoute()
const desk = useReferenceWorkspace()
const generation = useReferenceGeneration()
const streams = useAgentStreamStore()
const messages = useChatMessagesStore()
const query = ref('')
const kind = ref<ReferenceKind>('image')
const types = ['image', 'video'] as const
const input = ref<HTMLInputElement>()
const busy = ref(false)
const notice = ref('')
const collected = ref(false)
const focused = ref(false)
const body = ref<HTMLElement>()
const activeKey = computed(() => desk.chat?.question.toolCallId ?? desk.active.id)
interface BoardQuestion {
  sid: string
  q: AgentQuestionItem
}
function boardsIn(sid: string, log: AgentProcessItem[]): BoardQuestion[] {
  return log.flatMap((entry) => {
    if (entry.type !== 'question') return []
    const q = entry.data as AgentQuestionItem
    return q.questions[0]?.referenceBoard ? [{ sid, q }] : []
  })
}
function saved(sid: string): BoardQuestion[] {
  return boardsIn(
    sid,
    messages.getMessages(sid).flatMap((m) => m.agentProcess ?? [])
  )
}
/** 还在跑的对话里的参考。独立窗口发起的那几轮，事件只到那个窗口，这边看同步过来的消息 */
const live = computed(() => [
  ...Array.from(streams.streams.entries()).flatMap(([sid, s]) => boardsIn(sid, s.agentProcess)),
  ...Object.keys(messages.messagesBySid).filter(streams.isBusyElsewhere).flatMap(saved)
])
const pending = computed(() => live.value.filter(({ q }) => !q.action))
const question = computed(() => {
  const { question: opened, sid } = desk.chat ?? {}
  if (!opened) return
  const same = ({ q }: BoardQuestion): boolean => q.toolCallId === opened.toolCallId
  const running = live.value.find(same)
  if (running) return running.q
  const q = (sid && saved(sid).find(same)?.q) || opened
  // 那一轮已经结束，没人再等这个选择：按已停止显示，免得确认了却送不出去
  return q.action ? q : { ...q, action: 'cancel' as const }
})
watch(
  [() => route.query.call, pending],
  ([call, list]) => {
    const found = list.find((entry) => entry.q.toolCallId === call)
    if (found && desk.chat?.question.toolCallId !== call) desk.openQuestion(found.q, found.sid)
    if (found) void router.replace({ name: 'ReferenceBoard' })
  },
  { immediate: true }
)
watch(activeKey, () => {
  focused.value = false
  notice.value = ''
  collected.value = false
  query.value = ''
})
watch(focused, () => {
  if (body.value) body.value.scrollTop = 0
})
onMounted(() => void desk.load())
function clearNotice(): void {
  desk.skipped = 0
  collected.value = false
  notice.value = ''
}
async function run(task: () => Promise<void>, error: string): Promise<void> {
  if (busy.value) return
  busy.value = true
  clearNotice()
  try {
    await task()
  } catch {
    notice.value = t(key + error)
  } finally {
    busy.value = false
  }
}
function search(): void {
  const term = query.value.trim()
  if (!term || desk.chat) return
  const target = desk.active
  void run(async () => {
    const result = await referenceWorkspaceAPI.run({
      action: 'search',
      query: term,
      kind: kind.value
    })
    const items = result.items ?? []
    const added = desk.add(items, target)
    if (!target.title && added && !/^https?:/i.test(term)) target.title = term.slice(0, 120)
    notice.value = t(key + 'added', { count: added, skipped: items.length - added })
  }, 'searchError')
}
function addFiles(files: FileList | null): void {
  if (!files?.length || desk.chat || focused.value || desk.loading || desk.loadError) return
  const paths = referenceWorkspaceAPI.paths(Array.from(files))
  if (input.value) input.value.value = ''
  void run(async () => {
    const count = await desk.importFiles(paths)
    if (!count && !desk.skipped) notice.value = t(key + 'importError')
  }, 'importError')
}
function collect(items: ReferenceCandidate[]): void {
  void run(async () => {
    const result = await referenceWorkspaceAPI.run({ action: 'collect', items })
    const { saved = 0, skipped = 0, links = 0 } = result
    if (!saved) throw new Error()
    collected.value = true
    notice.value = t(key + 'collected', { saved, skipped, links })
  }, 'collectError')
}
async function showVault(): Promise<void> {
  await run(async () => {
    const { openReferenceLibraryFolder } = await import(
      '@renderer/views/AIGCStudio/referenceLibraryNavigation'
    )
    const { useVaultStore } = await import('@renderer/store/modules/vaultStore')
    const { useAssetViewStore } = await import('@renderer/store/modules/assetViewStore')
    useAssetViewStore().markTreeNeedsRefresh({ parentKey: 'AIGC', createdCount: 0 })
    if (!(await openReferenceLibraryFolder(useVaultStore(), router))) throw new Error()
  }, 'vaultError')
}
function remove(id: string): void {
  desk.active.items = desk.active.items.filter((i) => i.id !== id)
  desk.active.retained = desk.active.retained?.filter((p) => p.id !== id)
  // 最后一项删掉时卡片跟着卸载，来不及告诉这里放大已经关了
  if (!desk.active.items.length) focused.value = false
  clearNotice()
}
function copy(items: ReferenceCandidate[]): void {
  const added = desk.add(items)
  clearNotice()
  notice.value = t(key + 'added', { count: added, skipped: items.length - added })
}
function backToChat(sid?: string): void {
  void router.push({ name: 'AssistantWelcome', query: sid ? { sid } : {} })
}
function generate(mode?: 'first'): void {
  generation.open(mode)
  if (body.value) body.value.scrollTop = 0
}
function compose(decision: ReferenceDecision): void {
  backToChat(prepareReferenceDraft(t(key + 'prompt.' + decision.action), desk.active, decision))
}
async function answer(value: string): Promise<void> {
  const q = question.value
  if (!q) {
    compose(JSON.parse(value))
    return
  }
  if (!q.sessionId || q.action) return
  const { answerAgentQuestion } = await import(
    '@renderer/views/Assistant/composables/agentEventDispatcher'
  )
  const sid = desk.chat?.sid
  answerAgentQuestion(q.sessionId, q.toolCallId, 'accept', [value])
  desk.select(desk.active.id)
  backToChat(sid)
}
function openAssets(): void {
  void router.push({ name: 'AssetManagement' })
}
</script>

<template>
  <main
    ref="body"
    class="desk"
    @dragover.prevent
    @drop.prevent.stop="addFiles($event.dataTransfer?.files ?? null)"
  >
    <div v-if="desk.loadError" class="line" role="alert">
      {{ t(key + 'loadError') }} <AppButton @click="desk.load">{{ t(key + 'retry') }}</AppButton>
    </div>
    <template v-else-if="!desk.loading">
      <header v-if="!focused" class="line top">
        <h2>{{ t('menu.referenceBoard') }}</h2>
        <nav :aria-label="t('menu.referenceBoard')">
          <AppButton
            v-for="{ q, sid } in pending"
            :key="q.toolCallId"
            :variant="activeKey === q.toolCallId ? 'soft' : 'text'"
            :disabled="busy"
            @click="desk.openQuestion(q, sid)"
          >
            {{ t(key + 'pending') }} · {{ q.questions[0].referenceBoard?.title }}
          </AppButton>
          <template v-if="desk.workspace.boards.length > 1 || desk.chat || pending.length">
            <AppButton
              v-for="(board, index) in desk.workspace.boards"
              :key="board.id"
              :variant="board.id === activeKey ? 'soft' : 'text'"
              :aria-pressed="board.id === activeKey"
              :disabled="busy"
              @click="desk.select(board.id)"
            >
              {{
                board.title || t(key + 'untitled') + ' ' + (desk.workspace.boards.length - index)
              }}
            </AppButton>
          </template>
        </nav>
        <AppButton
          variant="soft"
          :disabled="busy || desk.workspace.boards.length >= 100"
          @click="desk.create"
          ><template #icon><PhPlus /></template>{{ t(key + 'new') }}</AppButton
        >
      </header>
      <div v-if="desk.saveError" class="line" role="alert">
        {{ t(key + 'saveError') }} <AppButton @click="desk.save">{{ t(key + 'retry') }}</AppButton>
      </div>
      <div v-if="!focused && desk.chat" class="line">
        <AppButton variant="text" @click="backToChat(desk.chat.sid)"
          ><template #icon><PhArrowLeft /></template>{{ t(key + 'chat') }}</AppButton
        >
      </div>
      <div
        v-else-if="!focused"
        class="bar"
        :class="{ empty: !desk.active.items.length && !generation.panel.open }"
      >
        <PhImages v-if="!desk.active.items.length && !generation.panel.open" class="art" />
        <a-input
          v-model:value="desk.active.title"
          class="name"
          :maxlength="120"
          :bordered="false"
          :placeholder="t(key + 'untitled')"
          :aria-label="t(key + 'title')"
        />
        <div v-if="!generation.panel.open" class="line search">
          <AppSegmented v-model="kind" :options="types" :aria-label="t(key + 'filter')"
            ><template #default="{ option }">{{
              t(key + 'filters.' + option)
            }}</template></AppSegmented
          >
          <a-input
            v-model:value="query"
            :maxlength="2048"
            :placeholder="t(key + 'searchHint')"
            :aria-label="t(key + 'search')"
            @press-enter="search"
          />
          <AppButton
            variant="primary"
            :loading="busy"
            :disabled="!query.trim() || busy"
            @click="search"
            ><template #icon><PhMagnifyingGlass /></template>{{ t(key + 'search') }}</AppButton
          >
        </div>
        <div class="line sources">
          <AppButton variant="soft" :disabled="busy" @click="openAssets"
            ><template #icon><PhCube /></template>{{ t(key + 'fromAssets') }}</AppButton
          >
          <AppButton variant="soft" :disabled="busy" @click="input?.click()"
            ><template #icon><PhFolderOpen /></template>{{ t(key + 'local') }}</AppButton
          >
          <input
            ref="input"
            hidden
            type="file"
            accept="image/*,video/*"
            multiple
            @change="addFiles(input?.files ?? null)"
          />
          <AppButton v-if="!generation.panel.open" variant="soft" @click="generate()"
            ><template #icon><PhSparkle /></template>{{ t(key + 'generate') }}</AppButton
          >
        </div>
      </div>
      <div v-if="desk.skipped || notice" class="line info" role="status">
        {{ desk.skipped ? t(key + 'skipped', { count: desk.skipped }) : notice }}
        <AppButton v-if="collected" variant="link" @click="showVault">{{
          t(key + 'viewAssets')
        }}</AppButton>
        <AppButton variant="text" size="small" @click="clearNotice">{{
          t(key + 'dismiss')
        }}</AppButton>
      </div>
      <ReferenceGenerator
        v-if="!focused && generation.panel.open && !question?.action"
        :key="'create-' + activeKey"
      />
      <ReferenceBoardCard
        v-if="desk.view.items.length"
        :key="activeKey"
        :question="question"
        :board="desk.view"
        :busy="busy"
        :creating="generation.panel.running"
        :generator-open="generation.panel.open"
        :fresh="generation.panel.added"
        @generate="generate"
        @focus="focused = $event"
        @edit="desk.edit"
        @answer="answer"
        @remove="remove"
        @copy="copy"
        @collect="collect"
      />
    </template>
  </main>
</template>

<style scoped>
.desk {
  height: 100%;
  overflow: auto;
  padding: var(--space-5) var(--space-6);
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  color: var(--color-text-primary);
  container-type: inline-size;
}
.desk > * {
  flex-shrink: 0;
}
.line,
nav,
.bar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
nav {
  min-width: 0;
  flex: 1;
  overflow: auto;
  flex-wrap: nowrap;
}
nav :deep(.app-button) {
  max-width: 18rem;
  flex-shrink: 0;
}
nav :deep(.app-button__label) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.top {
  gap: var(--space-4);
  padding-bottom: var(--space-3);
  border-bottom: 1px solid var(--color-border);
}
h2 {
  font-size: var(--font-size-lg);
  font-weight: var(--font-weight-semibold);
  margin: 0;
  color: inherit;
}
.name.ant-input {
  padding-inline: 0;
  font-size: var(--font-size-lg);
  font-weight: var(--font-weight-semibold);
  width: 100%;
}
.search {
  flex: 1;
  flex-wrap: nowrap;
  min-width: min(100%, 26rem);
}
.search .ant-input {
  min-width: 0;
  flex: 1;
}
.bar {
  gap: var(--space-3);
}
.empty {
  margin: auto;
  max-width: 42rem;
  width: 100%;
  justify-content: center;
  padding-bottom: var(--space-8);
  row-gap: var(--space-5);
}
.empty .name {
  text-align: center;
}
.empty .search {
  flex-basis: 100%;
}
.art {
  font-size: var(--space-10);
  color: var(--color-text-muted);
}
.info {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}
[role='alert'] {
  color: var(--color-danger-text);
}
@container (max-width:34rem) {
  .search {
    flex-wrap: wrap;
  }
  .search .ant-input {
    flex-basis: 100%;
    order: -1;
  }
  .top nav {
    flex-basis: 100%;
    order: 1;
  }
  .top {
    justify-content: space-between;
  }
}
</style>
