<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter, useRoute } from 'vue-router'
import { PhArrowRight, PhImages } from '@phosphor-icons/vue'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import AppButton from '@renderer/components/AppButton.vue'
import { useReferenceWorkspace } from '@renderer/store/modules/referenceWorkspace'
import { useAgentStreamStore } from '@renderer/store/modules/agentStream'

const props = defineProps<{ question: AgentQuestionItem }>()
const board = computed(() => props.question.questions[0]?.referenceBoard)
const { t } = useI18n()
const router = useRouter()
const route = useRoute()
function open(): void {
  const q = props.question
  const sid =
    useAgentStreamStore().getChatSidByAgentSession(q.sessionId ?? '') ??
    (typeof route.query.sid === 'string' ? route.query.sid : undefined)
  useReferenceWorkspace().openQuestion(q, sid)
  void router.push({
    name: 'ReferenceBoard',
    query: route.path === '/chat-window' ? { call: q.toolCallId } : {}
  })
}
</script>
<template>
  <div v-if="board" class="board-link">
    <PhImages />
    <strong>{{ board.title }}</strong>
    <span>{{ t('assistant.referenceBoard.itemCount', { count: board.items.length }) }}</span>
    <AppButton :variant="question.action ? 'soft' : 'primary'" @click="open"
      >{{ t('assistant.referenceBoard.open') }}<PhArrowRight
    /></AppButton>
  </div>
</template>
<style scoped>
.board-link {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3);
  padding: var(--space-3);
  background: var(--color-bg-surface);
  border-radius: var(--radius-md);
}
strong {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
span {
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}
</style>
