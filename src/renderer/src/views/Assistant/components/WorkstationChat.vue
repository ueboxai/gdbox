<script setup lang="ts">
/**
 * 云端工作台的对话。
 *
 * 内容全部来自工作台服务器的事件（见 composables/workstationTimeline.ts）：打开时翻最近一页，
 * 之后主进程推来的实时事件往后接。发出的话交给服务器排队；有任务在跑时就插进那一轮，
 * 和桌面对话运行中打字一样。批准卡、停止按钮都直接调服务器，电脑和手机谁先点算谁的。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { PhCloudArrowDown, PhPaperPlaneRight, PhStop } from '@phosphor-icons/vue'

import type { WorkstationEvent } from '@core/shared/workstation'
import { workstationAPI } from '@renderer/api/workstation'
import { useProjects } from '@renderer/hooks/useProjects'
import AppButton from '@renderer/components/AppButton.vue'
import AppEmpty from '@renderer/components/AppEmpty.vue'
import AppSpin from '@renderer/components/AppSpin.vue'
import { useTabsStore } from '@renderer/store/modules/tabs'
import { message } from '@renderer/utils/messageManager'
import MarkdownRenderer from './MarkdownRenderer.vue'
import {
  projectOfWorkstation,
  refreshWorkstationProjects,
  syncErrorKey,
  syncErrorMessage
} from '@renderer/views/Home/components/Project/workstationProjects'
import {
  buildTimeline,
  mergeEvents,
  runningTask,
  type TimelineApproval
} from '../composables/workstationTimeline'

const props = defineProps<{ workstationId: string }>()
const { t, te } = useI18n()
const route = useRoute()
const router = useRouter()
const tabs = useTabsStore()

const events = ref<WorkstationEvent[]>([])
const name = ref('')
const loading = ref(true)
const failure = ref('')
const draft = ref('')
const { importByFilePath } = useProjects()
const sending = ref(false)
const listRef = ref<HTMLElement | null>(null)
/** 打开时那一页满了，往前可能还有 */
const hasOlder = ref(false)
const loadingOlder = ref(false)
/** 每次 load 的代次：切到别的工作台后，慢回来的旧结果不能盖掉新的 */
let generation = 0
/** 一页多少条，和主进程 history() 的 limit 一致 */
const PAGE = 500
/** 这台电脑上有没有这个工作台的项目副本；没有就给「下载到本机」 */
const localPath = ref<string | null>(null)
const downloading = ref(false)

const tasks = computed(() => buildTimeline(events.value))
const running = computed(() => runningTask(tasks.value))

function errorText(code: string): string {
  const key = `profile.workstation.errors.${code}`
  return te(key) ? t(key) : code
}

async function scrollToEnd(): Promise<void> {
  await nextTick()
  const list = listRef.value
  if (list) list.scrollTop = list.scrollHeight
}

async function load(): Promise<void> {
  const mine = ++generation
  const id = props.workstationId
  // 换了工作台：上一个的记录先清掉，这期间推来的实时事件只会是这个工作台的
  if (events.value.some((e) => e.workstation !== id)) events.value = []
  loading.value = true
  failure.value = ''
  const [history, state] = await Promise.all([workstationAPI.history(id), workstationAPI.state()])
  await refreshWorkstationProjects()
  if (mine !== generation) return
  loading.value = false
  name.value = state.workstations.find((w) => w.id === id)?.name ?? ''
  localPath.value = projectOfWorkstation(id)
  if (!history.ok) {
    failure.value = history.error
    return
  }
  // 读历史的这段时间里推来的实时事件也要留着，按 seq 去重合并
  events.value = mergeEvents(history.data.events, events.value)
  hasOlder.value = history.data.events.length >= PAGE
  void scrollToEnd()
}

/** 往前翻一页，滚动位置留在原来看的地方 */
async function loadOlder(): Promise<void> {
  if (loadingOlder.value || !events.value.length) return
  loadingOlder.value = true
  const mine = generation
  const id = props.workstationId
  const before = events.value[0].seq
  const page = await workstationAPI.history(id, before)
  loadingOlder.value = false
  if (mine !== generation) return
  if (!page.ok) {
    message.error(errorText(page.error))
    return
  }
  const list = listRef.value
  const fromBottom = list ? list.scrollHeight - list.scrollTop : 0
  events.value = mergeEvents(page.data.events, events.value)
  hasOlder.value = page.data.events.length >= PAGE
  await nextTick()
  if (list) list.scrollTop = list.scrollHeight - fromBottom
}

const offEvents = workstationAPI.onEvents((incoming) => {
  // 空批次：连接状态变了（连上、断开、被吊销），重新读一遍
  if (!incoming.length) {
    void load()
    return
  }
  const mine = incoming.filter((e) => e.workstation === props.workstationId)
  if (!mine.length) return
  const atEnd =
    !listRef.value ||
    listRef.value.scrollHeight - listRef.value.scrollTop - listRef.value.clientHeight < 80
  events.value = mergeEvents(events.value, mine)
  if (atEnd) void scrollToEnd()
})

watch(
  () => [route.fullPath, name.value] as const,
  ([path, title]) => {
    if (title) tabs.updateTabTitleByPath(path, title)
  },
  { immediate: true }
)
watch(() => props.workstationId, load)
onMounted(load)
onUnmounted(offEvents)

async function send(): Promise<void> {
  const text = draft.value.trim()
  if (!text || sending.value) return
  const workstation = props.workstationId
  sending.value = true
  const result = await workstationAPI.send(workstation, text, Boolean(running.value))
  sending.value = false
  if (!result.ok) {
    message.error(errorText(result.error))
    return
  }
  // 等回复的时候用户可能已经在写下一句，或者换了工作台：只清掉刚发出去的那句
  if (props.workstationId === workstation && draft.value.trim() === text) draft.value = ''
  void scrollToEnd()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void send()
  }
}

async function stop(): Promise<void> {
  const task = running.value
  if (!task) return
  const result = await workstationAPI.stop(task.id)
  if (!result.ok) message.error(errorText(result.error))
}

async function decide(
  approval: TimelineApproval,
  verdict: 'approve' | 'always' | 'reject'
): Promise<void> {
  const result = await workstationAPI.decide(approval.id, verdict)
  if (!result.ok) message.error(errorText(result.error))
}

async function download(): Promise<void> {
  if (downloading.value) return
  const picked = (await window.api.dialog.showOpenDialog({
    properties: ['openDirectory', 'createDirectory']
  })) as { canceled?: boolean; filePaths?: string[] }
  const parent = picked?.filePaths?.[0]
  if (picked?.canceled || !parent) return
  downloading.value = true
  try {
    const result = await workstationAPI.download(
      props.workstationId,
      parent,
      name.value || 'project'
    )
    if (!result.ok) {
      message.error(
        syncErrorKey(result.error) || result.error.startsWith('insideAnotherRepo:')
          ? syncErrorMessage(result.error, t)
          : errorText(result.error)
      )
      return
    }
    localPath.value = result.data.path
    await refreshWorkstationProjects()
    // 走现成的导入：刷新项目列表、GDBox Link 没装上会提示、已登记过的不算失败
    if (await importByFilePath(`${result.data.path}/project.godot`)) {
      message.success(t('workstationProject.messages.downloaded', { path: result.data.path }))
    } else {
      message.warning(
        t('workstationProject.messages.downloadedNotImported', { path: result.data.path })
      )
    }
  } finally {
    downloading.value = false
  }
}

function openSettings(): void {
  void router.push({ path: '/preferences', query: { tab: 'workstation' } })
}
</script>

<template>
  <section class="workstation-chat">
    <AppSpin v-if="loading" class="chat-empty" />
    <AppEmpty v-else-if="failure" class="chat-empty" :title="errorText(failure)">
      <AppButton v-if="failure === 'loggedOut'" @click="openSettings">
        {{ t('workstationChat.connect') }}
      </AppButton>
      <AppButton v-else @click="load">{{ t('externalTeams.retry') }}</AppButton>
    </AppEmpty>
    <template v-else>
      <header v-if="!localPath" class="chat-head">
        <AppButton size="small" :disabled="downloading" @click="download">
          <template #icon><PhCloudArrowDown /></template>
          {{ t('workstationProject.download') }}
        </AppButton>
      </header>
      <div ref="listRef" class="chat-list">
        <div class="chat-column">
          <AppButton
            v-if="hasOlder"
            class="older"
            size="small"
            :disabled="loadingOlder"
            @click="loadOlder"
          >
            {{ t('workstationChat.older') }}
          </AppButton>
          <article v-for="task in tasks" :key="task.id" class="task">
            <div v-if="task.text" class="user-row">
              <div class="user-bubble">{{ task.text }}</div>
            </div>
            <template v-if="!task.mergedInto">
              <div v-if="task.status !== 'done'" class="task-status" :class="task.status">
                {{ t(`workstationChat.status.${task.status}`) }}
              </div>
              <ul v-if="task.steps.length" class="steps">
                <li v-for="(step, index) in task.steps" :key="index">{{ step }}</li>
              </ul>
              <div
                v-for="approval in task.approvals"
                :key="approval.id"
                class="approval"
                :class="{ pending: approval.status === 'pending' }"
              >
                <div class="approval-tool">{{ approval.tool }}</div>
                <pre v-if="approval.args" class="approval-args">{{ approval.args }}</pre>
                <div v-if="approval.status === 'pending'" class="approval-actions">
                  <AppButton variant="primary" size="small" @click="decide(approval, 'approve')">
                    {{ t('workstationChat.approve') }}
                  </AppButton>
                  <AppButton
                    v-if="approval.allowAlways"
                    size="small"
                    @click="decide(approval, 'always')"
                  >
                    {{ t('workstationChat.always') }}
                  </AppButton>
                  <AppButton size="small" @click="decide(approval, 'reject')">
                    {{ t('workstationChat.reject') }}
                  </AppButton>
                </div>
                <div v-else class="approval-result">
                  {{ t(`workstationChat.approval.${approval.status}`) }}
                </div>
              </div>
              <MarkdownRenderer v-if="task.reply" class="reply" :content="task.reply" />
              <div v-if="task.kept.length" class="receipt">
                {{ t('workstationChat.kept', { commits: task.kept.join('、') }) }}
              </div>
              <div v-if="task.external.length" class="receipt">
                {{ t('workstationChat.external', { actions: task.external.join('、') }) }}
              </div>
            </template>
          </article>
        </div>
      </div>
      <footer class="composer">
        <div class="composer-box">
          <textarea
            v-model="draft"
            class="composer-input"
            rows="2"
            :placeholder="t('workstationChat.placeholder')"
            :aria-label="t('workstationChat.placeholder')"
            @keydown="onKeydown"
          />
          <div class="composer-actions">
            <AppButton
              v-if="running"
              size="small"
              :title="t('workstationChat.stop')"
              :aria-label="t('workstationChat.stop')"
              @click="stop"
            >
              <template #icon><PhStop weight="fill" /></template>
            </AppButton>
            <AppButton
              variant="primary"
              size="small"
              :disabled="!draft.trim() || sending"
              :title="t('workstationChat.send')"
              :aria-label="t('workstationChat.send')"
              @click="send"
            >
              <template #icon><PhPaperPlaneRight /></template>
            </AppButton>
          </div>
        </div>
      </footer>
    </template>
  </section>
</template>

<style scoped>
.workstation-chat {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--color-bg-page);
}

.chat-empty {
  margin: auto;
  padding: var(--space-4);
}

.chat-head {
  display: flex;
  justify-content: flex-end;
  padding: var(--space-3) var(--space-8) 0;
}

.chat-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.chat-column {
  display: flex;
  flex-direction: column;
  gap: var(--space-10);
  max-width: 820px;
  margin: 0 auto;
  padding: var(--space-10) var(--space-8);
}

.task {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.user-row {
  display: flex;
  justify-content: flex-end;
}

.user-bubble {
  max-width: 80%;
  padding: var(--space-5) var(--space-6);
  border-radius: var(--radius-card);
  background: var(--color-bg-surface-hover);
  color: var(--color-text-primary);
  white-space: pre-wrap;
  user-select: text;
}

.task-status {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.task-status.failed {
  color: var(--color-danger-text);
}

.steps {
  margin: 0;
  padding-left: var(--space-8);
  font-size: var(--font-size-xs);
  color: var(--color-text-secondary);
}

.approval {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-5) var(--space-6);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-card);
  background: var(--color-bg-surface);
}

.approval.pending {
  border-color: var(--color-warning-border);
}

.approval-tool {
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-primary);
}

.approval-args {
  margin: 0;
  max-height: 160px;
  overflow: auto;
  font-size: var(--font-size-xs);
  color: var(--color-text-secondary);
  white-space: pre-wrap;
  word-break: break-all;
}

.approval-actions {
  display: flex;
  gap: var(--space-3);
}

.approval-result {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.reply {
  color: var(--color-text-primary);
}

.receipt {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
  user-select: text;
}

.older {
  align-self: center;
}

.composer {
  padding: var(--space-4) var(--space-8) var(--space-8);
}

.composer-box {
  display: flex;
  align-items: flex-end;
  gap: var(--space-4);
  max-width: 820px;
  margin: 0 auto;
  padding: var(--space-4) var(--space-5);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-card);
  background: var(--color-bg-surface);
}

.composer-input {
  flex: 1;
  min-height: 0;
  border: 0;
  outline: none;
  resize: none;
  background: transparent;
  color: var(--color-text-primary);
  font-family: inherit;
  font-size: var(--font-size-sm);
}

.composer-actions {
  display: flex;
  gap: var(--space-3);
}
</style>
