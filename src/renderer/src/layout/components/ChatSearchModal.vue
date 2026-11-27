<script setup lang="ts">
import AppModal from '@renderer/components/AppModal.vue'
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import { chatSearchAPI } from '@renderer/api/chatSearch'
import type { ChatSearchSessionResult } from '../../../../shared/chatSearch'
import { mergeChatSearch, splitAtMatch } from '../composables/chatSearchResults'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{
  (e: 'update:open', value: boolean): void
  /** messageId 为空表示只命中了标题 */
  (e: 'pick', sid: string, messageId: string | null): void
}>()

const { t } = useI18n()
const chatStore = useChatSessionsStore()

const query = ref('')
const searchedQuery = ref('')
const bodyResults = ref<ChatSearchSessionResult[]>([])
const searching = ref(false)
const failed = ref(false)
const activeIndex = ref(0)
const inputRef = ref<{ focus: () => void; select: () => void } | null>(null)
const listRef = ref<HTMLElement | null>(null)

const groups = computed(() =>
  mergeChatSearch(searchedQuery.value, chatStore.sessions, bodyResults.value)
)

/** 键盘上下走的是这份扁平列表：有正文命中的每条一行，只命中标题的整个对话一行 */
const items = computed(() =>
  groups.value.flatMap((group) =>
    group.hits.length
      ? group.hits.map((hit) => ({ sid: group.sid, messageId: hit.messageId as string | null }))
      : [{ sid: group.sid, messageId: null as string | null }]
  )
)

function itemIndex(sid: string, messageId: string | null): number {
  return items.value.findIndex((item) => item.sid === sid && item.messageId === messageId)
}

let timer: ReturnType<typeof setTimeout> | null = null
let request = 0

watch(query, (value) => {
  if (timer) clearTimeout(timer)
  const text = value.trim()
  if (!text) {
    request++
    searchedQuery.value = ''
    bodyResults.value = []
    searching.value = false
    failed.value = false
    return
  }
  searching.value = true
  timer = setTimeout(() => void run(text), 200)
})

async function run(text: string): Promise<void> {
  const id = ++request
  try {
    const results = await chatSearchAPI.search(text)
    if (id !== request) return
    bodyResults.value = results
    failed.value = false
  } catch (error) {
    if (id !== request) return
    console.warn('[ChatSearch] 搜索失败:', error)
    bodyResults.value = []
    failed.value = true
  }
  searchedQuery.value = text
  activeIndex.value = 0
  searching.value = false
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    // AppModal 打开后会先把焦点放到面板上（同一个 tick 里），这里排在它后面
    setTimeout(() => {
      inputRef.value?.focus()
      inputRef.value?.select()
    })
  }
)

function close(): void {
  emit('update:open', false)
}

function pick(sid: string, messageId: string | null): void {
  emit('pick', sid, messageId)
  close()
}

function move(step: number): void {
  const count = items.value.length
  if (!count) return
  activeIndex.value = (activeIndex.value + step + count) % count
  nextTick(() => {
    listRef.value
      ?.querySelector<HTMLElement>('.chat-search-item.active')
      ?.scrollIntoView({ block: 'nearest' })
  })
}

function pickActive(): void {
  const item = items.value[activeIndex.value]
  if (item) pick(item.sid, item.messageId)
}

function titleParts(title: string, at: number): [string, string, string] {
  return splitAtMatch(title, at, searchedQuery.value.trim().length)
}
</script>

<template>
  <AppModal
    :open="props.open"
    :title="t('chatSidebar.search.title')"
    hide-footer
    width="600px"
    @cancel="close"
  >
    <a-input
      ref="inputRef"
      v-model:value="query"
      allow-clear
      :placeholder="t('chatSidebar.search.placeholder')"
      @keydown.down.prevent="move(1)"
      @keydown.up.prevent="move(-1)"
      @press-enter="pickActive"
    />

    <div v-if="searchedQuery" ref="listRef" class="chat-search-list">
      <div v-if="failed" class="chat-search-empty">{{ t('chatSidebar.search.failed') }}</div>
      <div v-else-if="groups.length === 0 && !searching" class="chat-search-empty">
        {{ t('chatSidebar.search.empty') }}
      </div>

      <div v-for="group in groups" :key="group.sid" class="chat-search-group">
        <button
          v-if="group.hits.length === 0"
          type="button"
          class="chat-search-item chat-search-title"
          :class="{ active: itemIndex(group.sid, null) === activeIndex }"
          @mouseenter="activeIndex = itemIndex(group.sid, null)"
          @click="pick(group.sid, null)"
        >
          <template v-for="(part, i) in titleParts(group.title, group.titleMatch)" :key="i">
            <mark v-if="i === 1">{{ part }}</mark>
            <template v-else>{{ part }}</template>
          </template>
        </button>

        <template v-else>
          <div class="chat-search-title">
            <span class="chat-search-title-text">
              <template v-for="(part, i) in titleParts(group.title, group.titleMatch)" :key="i">
                <mark v-if="i === 1">{{ part }}</mark>
                <template v-else>{{ part }}</template>
              </template>
            </span>
            <span v-if="group.hitCount > group.hits.length" class="chat-search-count">
              {{ t('chatSidebar.search.hitCount', { count: group.hitCount }) }}
            </span>
          </div>
          <button
            v-for="hit in group.hits"
            :key="hit.messageId"
            type="button"
            class="chat-search-item chat-search-hit"
            :class="{ active: itemIndex(group.sid, hit.messageId) === activeIndex }"
            @mouseenter="activeIndex = itemIndex(group.sid, hit.messageId)"
            @click="pick(group.sid, hit.messageId)"
          >
            <span class="chat-search-snippet">
              <template
                v-for="(part, i) in splitAtMatch(hit.snippet, hit.matchStart, hit.matchLength)"
                :key="i"
              >
                <mark v-if="i === 1">{{ part }}</mark>
                <template v-else>{{ part }}</template>
              </template>
            </span>
          </button>
        </template>
      </div>
    </div>
  </AppModal>
</template>

<style scoped lang="less">
.chat-search-list {
  max-height: 60vh;
  margin: var(--space-3) calc(-1 * var(--space-2)) 0;
  overflow-y: auto;
}

.chat-search-empty {
  padding: var(--space-4) 0;
  color: var(--color-text-muted);
  text-align: center;
}

.chat-search-group {
  padding: var(--space-2) 0;

  & + & {
    border-top: 1px solid var(--color-border-subtle);
  }
}

.chat-search-title {
  display: flex;
  gap: var(--space-2);
  align-items: baseline;
  padding: var(--space-1) var(--space-2);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
}

.chat-search-title-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-search-count {
  flex: none;
  font-size: var(--font-size-xs);
  font-weight: normal;
  color: var(--color-text-muted);
}

.chat-search-item {
  display: block;
  width: 100%;
  padding: var(--space-2);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: none;
  border-radius: var(--radius-md);

  &.active {
    background: var(--color-bg-surface-hover);
  }
}

button.chat-search-title {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-search-hit {
  font-size: var(--font-size-sm);
  line-height: 1.6;
  color: var(--color-text-secondary);
}

.chat-search-snippet {
  display: -webkit-box;
  overflow: hidden;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow-wrap: anywhere;
}

mark {
  padding: 0 2px;
  font-weight: var(--font-weight-semibold);
  color: var(--color-warning-text);
  background: var(--color-warning-bg);
  border-radius: var(--radius-xs);
}
</style>
