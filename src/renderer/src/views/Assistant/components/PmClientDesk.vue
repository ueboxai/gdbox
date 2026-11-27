<template>
  <!--
    项目经理模式（/pm）：等甲方回应的卡片，常驻在输入框上方，不随对话滚走。
    点按钮先记进主进程（代码闸门读它），再把同一件事作为一条消息发给项目经理。
    设计稿：UEBox docs/项目经理模式设计-2026-11-22.md。
  -->
  <section v-if="cards.length" class="pm-desk" :aria-label="t('assistant.pmDesk.title')">
    <header class="pm-desk-head">
      <PhClipboardText class="pm-desk-icon" aria-hidden="true" />
      <span>{{ t('assistant.pmDesk.title') }}</span>
      <span class="pm-desk-count">{{ cards.length }}</span>
    </header>

    <article v-for="card in cards" :key="card.key" class="pm-card">
      <!-- 需求确认单 -->
      <template v-if="card.kind === 'brief'">
        <h4 class="pm-card-title">
          {{ t('assistant.pmDesk.brief', { version: card.brief.version }) }}
        </h4>
        <dl class="pm-fields">
          <template v-if="card.brief.project">
            <dt>{{ t('assistant.pmDesk.project') }}</dt>
            <dd>{{ card.brief.project }}</dd>
          </template>
          <template v-if="card.brief.changes.length">
            <dt>{{ t('assistant.pmDesk.changes') }}</dt>
            <dd>
              <ul>
                <li v-for="(line, i) in card.brief.changes" :key="i">{{ line }}</li>
              </ul>
            </dd>
          </template>
          <dt>{{ t('assistant.pmDesk.commitments') }}</dt>
          <dd>
            <ul>
              <li v-for="(line, i) in card.brief.commitments" :key="i">{{ line }}</li>
            </ul>
          </dd>
          <template v-if="card.brief.outOfScope.length">
            <dt>{{ t('assistant.pmDesk.outOfScope') }}</dt>
            <dd>{{ card.brief.outOfScope.join('、') }}</dd>
          </template>
          <template v-if="card.brief.protectedPaths.length">
            <dt>{{ t('assistant.pmDesk.protected') }}</dt>
            <dd>{{ card.brief.protectedPaths.join('、') }}</dd>
          </template>
          <dt>{{ t('assistant.pmDesk.stages') }}</dt>
          <dd>
            <ol>
              <li v-for="stage in card.brief.stages" :key="stage.index">
                {{ stage.title }} · {{ stage.deliverable }}
                <AppTag v-if="stage.signoff" tone="warning">
                  {{ t('assistant.pmDesk.signoff') }}
                </AppTag>
              </li>
            </ol>
          </dd>
          <template v-if="card.brief.assumptions.length">
            <dt>{{ t('assistant.pmDesk.assumptions') }}</dt>
            <dd>
              <ul>
                <li v-for="(line, i) in card.brief.assumptions" :key="i">{{ line }}</li>
              </ul>
            </dd>
          </template>
        </dl>
        <div v-if="card.brief.decisions.length" class="pm-decisions">
          <div class="pm-label">{{ t('assistant.pmDesk.decisions') }}</div>
          <div v-for="decision in card.brief.decisions" :key="decision.id" class="pm-decision">
            <div>{{ decision.question }}</div>
            <div class="pm-meta">
              {{ t('assistant.pmDesk.affects', { stages: decision.affectsStages.join('、') }) }}
            </div>
            <div v-if="decision.answer" class="pm-answer">{{ decision.answer }}</div>
            <div v-else class="pm-actions">
              <AppButton
                v-for="option in orderedOptions(decision)"
                :key="option.text"
                size="small"
                :variant="option.recommended ? 'primary' : 'default'"
                :disabled="busy"
                @click="answer(card.brief, decision, option.text)"
              >
                {{
                  option.recommended
                    ? t('assistant.pmDesk.recommendedOption', { option: option.text })
                    : option.text
                }}
              </AppButton>
            </div>
          </div>
        </div>
        <div class="pm-actions">
          <AppButton
            variant="primary"
            size="small"
            :disabled="busy"
            @click="confirmBrief(card.brief)"
          >
            {{
              card.brief.version === 1
                ? t('assistant.pmDesk.start')
                : t('assistant.pmDesk.confirmVersion', { version: card.brief.version })
            }}
          </AppButton>
        </div>
      </template>

      <!-- 生效确认单里还没回答的决定 -->
      <template v-else-if="card.kind === 'decision'">
        <h4 class="pm-card-title">{{ card.decision.question }}</h4>
        <div class="pm-meta">
          {{ t('assistant.pmDesk.affects', { stages: card.decision.affectsStages.join('、') }) }}
        </div>
        <div class="pm-actions">
          <AppButton
            v-for="option in orderedOptions(card.decision)"
            :key="option.text"
            size="small"
            :variant="option.recommended ? 'primary' : 'default'"
            :disabled="busy"
            @click="answer(card.brief, card.decision, option.text)"
          >
            {{
              option.recommended
                ? t('assistant.pmDesk.recommendedOption', { option: option.text })
                : option.text
            }}
          </AppButton>
        </div>
      </template>

      <!-- 阶段成果、交付 -->
      <template v-else>
        <h4 class="pm-card-title">
          {{
            card.kind === 'delivery'
              ? t('assistant.pmDesk.delivery')
              : t('assistant.pmDesk.stage', {
                  index: card.report.stage,
                  title: card.stage?.title ?? ''
                })
          }}
        </h4>
        <dl class="pm-fields">
          <dt>{{ t('assistant.pmDesk.done') }}</dt>
          <dd>
            <ul>
              <li v-for="(line, i) in card.report.done" :key="i">{{ line }}</li>
            </ul>
          </dd>
          <dt>{{ t('assistant.pmDesk.howToCheck') }}</dt>
          <dd>{{ card.report.howToCheck }}</dd>
          <dt>{{ t('assistant.pmDesk.evidence') }}</dt>
          <dd>
            <ul>
              <li v-for="(path, i) in card.report.evidence" :key="i" class="pm-path">
                {{ path }}
              </li>
            </ul>
          </dd>
          <template v-if="card.kind === 'delivery' && card.report.checklist.length">
            <dt>{{ t('assistant.pmDesk.checklist') }}</dt>
            <dd>
              <ul class="pm-checklist">
                <li v-for="(row, i) in card.report.checklist" :key="i">
                  <PhCheck v-if="row.ok" class="pm-ok" aria-hidden="true" />
                  <PhX v-else class="pm-bad" aria-hidden="true" />
                  {{ row.item }}
                  <span class="pm-meta">{{ row.evidence }}</span>
                </li>
              </ul>
            </dd>
          </template>
          <template v-if="card.report.knownIssues.length">
            <dt>{{ t('assistant.pmDesk.knownIssues') }}</dt>
            <dd>
              <ul>
                <li v-for="(line, i) in card.report.knownIssues" :key="i">{{ line }}</li>
              </ul>
            </dd>
          </template>
          <template v-if="card.report.decisions.length">
            <dt>{{ t('assistant.pmDesk.stageDecisions') }}</dt>
            <dd>
              <ul>
                <li v-for="(line, i) in card.report.decisions" :key="i">{{ line }}</li>
              </ul>
            </dd>
          </template>
        </dl>
        <div class="pm-actions">
          <template v-if="card.kind === 'delivery'">
            <AppButton
              variant="primary"
              size="small"
              :disabled="busy"
              @click="respondReport(card.report, 'signedOff')"
            >
              {{ t('assistant.pmDesk.signOff') }}
            </AppButton>
            <AppButton
              size="small"
              :disabled="busy"
              @click="respondReport(card.report, 'reworkRequested')"
            >
              {{ t('assistant.pmDesk.rework') }}
            </AppButton>
          </template>
          <template v-else>
            <span v-if="card.signoff" class="pm-meta">{{ t('assistant.pmDesk.waiting') }}</span>
            <AppButton
              variant="primary"
              size="small"
              :disabled="busy"
              @click="respondReport(card.report, card.signoff ? 'confirmed' : 'seen')"
            >
              {{ card.signoff ? t('assistant.pmDesk.confirm') : t('assistant.pmDesk.seen') }}
            </AppButton>
            <AppButton size="small" :disabled="busy" @click="feedback(card.report)">
              {{ t('assistant.pmDesk.feedback') }}
            </AppButton>
          </template>
        </div>
      </template>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCheck, PhClipboardText, PhX } from '@phosphor-icons/vue'

import type { PmBrief, PmContract, PmDecision, PmReport, PmResponse } from '@core/shared/pmContract'
import AppButton from '@renderer/components/AppButton.vue'
import AppTag from '@renderer/components/AppTag.vue'
import { agentV3API } from '@renderer/api/agentV3'
import { message } from '@renderer/utils/messageManager'
import { orderedOptions, pmDeskCards } from './pmDeskModel'

const props = defineProps<{
  contract: PmContract
  sessionId: string
}>()

const emit = defineEmits<{
  /** 把这句话作为用户消息发给项目经理（正在跑就插话） */
  (e: 'send', text: string): void
  /** 把这段放进输入框，让用户接着写意见 */
  (e: 'draft', text: string): void
}>()

const { t } = useI18n()
const busy = ref(false)
const cards = computed(() => pmDeskCards(props.contract))

async function respond(response: PmResponse): Promise<boolean> {
  if (!props.sessionId || busy.value) return false
  busy.value = true
  try {
    const result = await agentV3API.pmRespond(props.sessionId, response)
    if (!result.success) {
      message.error(result.error || t('assistant.pmDesk.failed'))
      return false
    }
    return true
  } finally {
    busy.value = false
  }
}

async function confirmBrief(brief: PmBrief): Promise<void> {
  if (!(await respond({ kind: 'confirmBrief', version: brief.version }))) return
  // 卡片上答过的几问一起带上：项目经理这一轮可能正在跑，看不到开局摆的合同现状
  const answers = brief.decisions
    .filter((d) => d.answer)
    .map((d) => t('assistant.pmDesk.message.answer', { question: d.question, answer: d.answer }))
  emit(
    'send',
    [
      brief.version === 1
        ? t('assistant.pmDesk.message.start', { version: brief.version })
        : t('assistant.pmDesk.message.confirmVersion', { version: brief.version }),
      ...answers
    ].join('\n')
  )
}

async function answer(brief: PmBrief, decision: PmDecision, text: string): Promise<void> {
  const ok = await respond({
    kind: 'answer',
    version: brief.version,
    decisionId: decision.id,
    answer: text
  })
  // 待确认的确认单里答的那几问，等点「确认开工」时一起告诉项目经理，免得它被一问一句地叫醒
  if (ok && brief.status === 'confirmed') {
    emit(
      'send',
      t('assistant.pmDesk.message.answer', { question: decision.question, answer: text })
    )
  }
}

async function respondReport(
  report: PmReport,
  response: 'seen' | 'confirmed' | 'signedOff' | 'reworkRequested'
): Promise<void> {
  if (!(await respond({ kind: 'report', reportId: report.id, response }))) return
  if (response === 'reworkRequested') {
    emit('draft', t('assistant.pmDesk.message.rework'))
    return
  }
  const key =
    response === 'signedOff'
      ? 'assistant.pmDesk.message.signOff'
      : response === 'confirmed'
        ? 'assistant.pmDesk.message.confirmStage'
        : 'assistant.pmDesk.message.seenStage'
  emit('send', t(key, { index: report.stage }))
}

function feedback(report: PmReport): void {
  emit('draft', t('assistant.pmDesk.message.feedback', { index: report.stage }))
}
</script>

<style scoped lang="less">
.pm-desk {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  max-height: 46vh;
  margin-bottom: var(--space-2);
  padding: var(--space-2) var(--space-3);
  overflow-y: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-surface);
}

.pm-desk-head {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  font-weight: 600;
}

.pm-desk-icon {
  color: var(--color-accent-text);
}

.pm-desk-count {
  color: var(--color-text-secondary);
  font-weight: 400;
}

.pm-card {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-bg-raised);
}

.pm-card-title {
  margin: 0 0 var(--space-1);
  font-size: var(--font-size-md);
  font-weight: 600;
}

.pm-fields {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: var(--space-1) var(--space-3);
  margin: 0;

  dt {
    color: var(--color-text-secondary);
  }

  dd {
    margin: 0;
  }

  ul,
  ol {
    margin: 0;
    padding-left: var(--space-4);
  }
}

.pm-label {
  margin-top: var(--space-2);
  color: var(--color-text-secondary);
}

.pm-decision {
  margin-top: var(--space-1);
}

.pm-answer {
  color: var(--color-success-text);
}

.pm-meta {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.pm-path {
  word-break: break-all;
}

.pm-checklist {
  list-style: none;
  padding-left: 0 !important;

  li {
    display: flex;
    align-items: baseline;
    gap: var(--space-1);
  }
}

.pm-ok {
  color: var(--color-success-text);
}

.pm-bad {
  color: var(--color-danger-text);
}

.pm-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
</style>
