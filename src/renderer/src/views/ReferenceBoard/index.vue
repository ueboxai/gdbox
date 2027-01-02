<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import type {
  ReferenceCandidate,
  ReferenceClip,
  ReferenceDecision,
  ReferenceMark
} from '@core/shared/referenceBoard'
import { agentV3API } from '@renderer/api/agentV3'
import { referenceWorkspaceAPI } from '@renderer/api/referenceWorkspace'
import AppButton from '@renderer/components/AppButton.vue'
import { useAgentStreamStore } from '@renderer/store/modules/agentStream'
import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import { useReferenceFind } from '@renderer/store/modules/referenceFind'
import { BOARD_LIMIT, useReferenceWorkspace } from '@renderer/store/modules/referenceWorkspace'
import { message } from '@renderer/utils/messageManager'
import { prepareReferenceDraft } from '@renderer/utils/referenceDraft'
import type { AgentProcessItem } from '@renderer/views/Assistant/components/AgentProcessLog.types'
import BoardCanvas from './BoardCanvas.vue'
import BoardMenu from './BoardMenu.vue'
import BoardWeb from './BoardWeb.vue'

const { t } = useI18n()
const key = 'assistant.referenceBoard.'
const router = useRouter()
const route = useRoute()
const desk = useReferenceWorkspace()
const streams = useAgentStreamStore()
const messages = useChatMessagesStore()
const find = useReferenceFind()
const canvas = ref<InstanceType<typeof BoardCanvas>>()
const pane = ref<InstanceType<typeof BoardWeb>>()

// ---- 对话里等着确认的参考 ----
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
    const match = list.find((entry) => entry.q.toolCallId === call)
    if (match && desk.chat?.question.toolCallId !== call) desk.openQuestion(match.q, match.sid)
    if (match) void router.replace({ name: 'ReferenceBoard' })
  },
  { immediate: true }
)
function toChat(sid?: string): void {
  void router.push({ name: 'AssistantWelcome', query: sid ? { sid } : {} })
}
async function answer(decision: ReferenceDecision): Promise<void> {
  const q = question.value
  if (!q?.sessionId || q.action) return
  const { answerAgentQuestion } = await import(
    '@renderer/views/Assistant/composables/agentEventDispatcher'
  )
  const sid = desk.chat?.sid
  answerAgentQuestion(q.sessionId, q.toolCallId, 'accept', [JSON.stringify(decision)])
  desk.select(desk.active.id)
  toChat(sid)
}
function toAgent(decision: ReferenceDecision, tags: string[]): void {
  toChat(prepareReferenceDraft(desk.active, decision, tags, t))
}

// ---- 提示 ----
interface Notice {
  text: string
  label?: string
  run?: () => void
}
const notice = ref<Notice>()
let noticeTimer: ReturnType<typeof setTimeout> | undefined
function say(text: string, run?: () => void, label = t(key + 'undo')): void {
  clearTimeout(noticeTimer)
  notice.value = { text, run, label }
  noticeTimer = setTimeout(() => (notice.value = undefined), 5000)
}
function act(): void {
  const run = notice.value?.run
  notice.value = undefined
  run?.()
}
function onRemoved(title: string, undo: () => boolean): void {
  const restore = (): void => {
    if (!undo()) say(t(key + 'boardsFull'), restore)
  }
  say(t(key + 'boardRemoved', { title }), restore)
}

// ---- 资产库 ----
async function collect(items: ReferenceCandidate[]): Promise<void> {
  try {
    const { saved = 0, skipped = 0 } = await referenceWorkspaceAPI.run({
      action: 'collect',
      items: JSON.parse(JSON.stringify(items))
    })
    if (!saved) throw new Error()
    say(
      t(key + (skipped ? 'collectedSome' : 'collected'), { saved, skipped }),
      () => void showVault(),
      t(key + 'view')
    )
  } catch {
    say(t(key + 'collectError'))
  }
}
async function showVault(): Promise<void> {
  try {
    const { openReferenceLibraryFolder } = await import(
      '@renderer/views/AIGCStudio/referenceLibraryNavigation'
    )
    const { useVaultStore } = await import('@renderer/store/modules/vaultStore')
    const { useAssetViewStore } = await import('@renderer/store/modules/assetViewStore')
    useAssetViewStore().markTreeNeedsRefresh({ parentKey: 'AIGC', createdCount: 0 })
    if (!(await openReferenceLibraryFolder(useVaultStore(), router))) throw new Error()
  } catch {
    say(t(key + 'vaultError'))
  }
}
function openAssets(): void {
  void router.push({ name: 'AssetManagement' })
  message.info(t(key + 'fromAssets'))
}
function copy(items: ReferenceCandidate[]): void {
  const count = desk.add(items)
  if (!count) {
    const full = desk.active.items.length >= BOARD_LIMIT
    return say(t(key + (full ? 'creator.errors.full' : 'already')))
  }
  say(t(key + 'copied', { count, title: desk.active.title || t(key + 'untitled') }))
}

// ---- 旁边的网页 ----
const web = ref(false)
const webShown = computed(() => web.value && !desk.chat)
const incoming = ref(false)
async function openWeb(address?: string): Promise<void> {
  web.value = true
  if (!address) return
  await nextTick()
  await pane.value?.go(address)
}
async function openSource(url: string): Promise<void> {
  // 对话里的参考板旁边没有网页，用系统浏览器打开
  if (!desk.chat) return openWeb(url)
  try {
    await agentV3API.openReference(url)
  } catch {
    say(t(key + 'openError'))
  }
}
function onClip(clip: ReferenceClip): void {
  if (clip.type === 'drag') incoming.value = clip.active
  else if (clip.type === 'remove') canvas.value?.discard([clip.id])
  else if (canvas.value && !desk.chat) {
    // 没收进来，网页上的「已收进」要改回去
    if (!canvas.value.receive([clip.item])) sendMarks()
  } else desk.add([clip.item])
}
/** 网页上据此显示「已收进」。认图用图片地址，认视频用网页地址加秒数 */
const marks = computed<ReferenceMark[]>(() =>
  webShown.value
    ? desk.active.items.flatMap((item) => {
        if (item.origin !== 'web') return []
        const mark =
          item.kind === 'image' ? item.image : item.source + '#' + Math.floor(item.start ?? 0)
        return [{ key: mark ?? '', id: item.id }]
      })
    : []
)
function sendMarks(): void {
  if (!webShown.value) return
  const list = JSON.parse(JSON.stringify(marks.value))
  void referenceWorkspaceAPI.run({ action: 'marks', marks: list }).catch(() => {})
}
watch(() => JSON.stringify(marks.value), sendMarks)

function saySkipped(): void {
  if (desk.skipped) say(t(key + 'skipped', { count: desk.skipped }))
  desk.skipped = 0
}
// 存盘时跳过的坏项也要说。导入文件时跳过的由画布自己说
watch(
  () => desk.saving,
  (saving) => {
    if (!saving) saySkipped()
  }
)

let offClip: (() => void) | undefined
onMounted(() => {
  // 读取时坏掉的、从资产库加进来时重复的，到了这一页再说
  void desk.load().then(saySkipped)
  offClip = referenceWorkspaceAPI.onClip(onClip)
})
onBeforeUnmount(() => {
  offClip?.()
  clearTimeout(noticeTimer)
})
</script>

<template>
  <main class="page">
    <section class="board">
      <div v-if="desk.loadError" class="failure" role="alert">
        {{ t(key + 'loadError') }}
        <AppButton @click="desk.load">{{ t(key + 'retry') }}</AppButton>
      </div>
      <template v-else-if="!desk.loading">
        <BoardCanvas
          ref="canvas"
          :key="desk.key"
          :question="question"
          :web="webShown"
          :incoming="incoming"
          @web="openWeb"
          @source="openSource"
          @assets="openAssets"
          @models="router.push({ path: '/preferences', query: { tab: 'models' } })"
          @answer="answer"
          @agent="toAgent"
          @collect="collect"
          @copy="copy"
          @say="say"
        />
        <BoardMenu :pending="pending" @back="toChat(desk.chat?.sid)" @removed="onRemoved" />
        <div v-if="desk.saveError" class="notice error" role="alert">
          {{ t(key + 'saveError') }}
          <AppButton variant="link" size="small" @click="desk.save">{{
            t(key + 'retry')
          }}</AppButton>
        </div>
        <div v-else-if="notice" class="notice" role="status">
          {{ notice.text }}
          <AppButton v-if="notice.run" variant="link" size="small" @click="act">{{
            notice.label
          }}</AppButton>
        </div>
      </template>
    </section>
    <BoardWeb v-if="webShown" ref="pane" :query="find.lastQuery" @close="web = false" />
  </main>
</template>

<style scoped>
.page {
  display: flex;
  height: 100%;
  overflow: hidden;
  color: var(--color-text-primary);
}
.board {
  position: relative;
  flex: 1;
  min-width: 0;
}
.failure {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding-top: 30vh;
}
.notice {
  position: absolute;
  top: var(--space-12);
  left: 50%;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  max-width: calc(100% - var(--space-8));
  padding: var(--space-2) var(--space-4);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-md);
  background: var(--color-bg-raised);
  box-shadow: var(--shadow-menu);
  transform: translateX(-50%);
}
.notice.error {
  color: var(--color-danger-text);
}
</style>
