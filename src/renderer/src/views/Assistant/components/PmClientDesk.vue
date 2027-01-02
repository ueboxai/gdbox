<template>
  <!--
    项目经理模式（/pm）：等甲方回应的卡片，常驻在输入框上方，不随对话滚走。
    点按钮先记进主进程（代码闸门读它），再把同一件事作为一条消息发给项目经理。
    确认单卡片只放要甲方动手的：选项、改位置、修改、开工；整张单在右侧面板（PmBriefSection）。
    设计稿：UEBox docs/项目经理模式设计-2026-11-22.md。
  -->
  <section v-if="cards.length" class="pm-desk" :aria-label="t('assistant.pmDesk.title')">
    <article v-for="card in cards" :key="card.key" class="pm-card">
      <!-- 需求确认单：默认只露要甲方动手的部分，整张单在右侧面板（团队任务页签） -->
      <template v-if="card.kind === 'brief'">
        <div class="pm-brief-head">
          <div class="pm-brief-titles">
            <h4 class="pm-card-title">
              {{ briefTitle(card.brief) ?? t('assistant.pmDesk.brief') }}
            </h4>
            <div v-if="projectOf(card.brief)" class="pm-project">
              <span class="pm-project-path">{{ projectOf(card.brief) }}</span>
              <AppButton
                v-if="card.brief.newProject"
                variant="link"
                size="small"
                :disabled="busy"
                @click="moveProject(card.brief)"
              >
                {{ t('assistant.pmDesk.move') }}
              </AppButton>
            </div>
          </div>
          <span v-if="card.brief.version > 1" class="pm-meta">
            {{ t('assistant.pmDesk.version', { version: card.brief.version }) }}
          </span>
        </div>

        <div v-if="card.brief.changes.length" class="pm-change">
          <div class="pm-change-label">{{ t('assistant.pmDesk.changes') }}</div>
          <ul>
            <li v-for="(line, i) in card.brief.changes" :key="i">{{ line }}</li>
          </ul>
        </div>

        <div v-for="decision in card.brief.decisions" :key="decision.id" class="pm-decision">
          <div class="pm-question">{{ decision.question }}</div>
          <div class="pm-options" role="radiogroup" :aria-label="decision.question">
            <AppButton
              v-for="option in orderedOptions(decision)"
              :key="option.text"
              size="small"
              role="radio"
              class="pm-option"
              :class="{ 'is-picked': picked(card.brief, decision) === option.text }"
              :aria-checked="picked(card.brief, decision) === option.text"
              :disabled="busy || !!decision.answer"
              @click="pick(card.brief, decision, option.text)"
            >
              <PhCheck
                v-if="picked(card.brief, decision) === option.text"
                class="pm-picked-icon"
                aria-hidden="true"
              />
              {{ option.text }}
              <span v-if="option.recommended" class="pm-recommended">
                {{ t('assistant.pmDesk.recommended') }}
              </span>
            </AppButton>
          </div>
          <!-- 选项是模型拟的，不一定有用户要的；写了字就盖过选项，点「开工」时一起交 -->
          <input
            v-if="!decision.answer"
            type="text"
            class="pm-custom-input"
            :value="customText(card.brief, decision)"
            :aria-label="decision.question"
            :placeholder="t('assistant.pmDesk.otherPlaceholder')"
            :disabled="busy"
            @input="setCustom(card.brief, decision, $event)"
          />
        </div>

        <div class="pm-actions">
          <AppButton variant="text" size="small" class="pm-more" @click="emit('open-brief')">
            {{ criteriaLabel(card.brief) }}
            <PhCaretRight aria-hidden="true" />
          </AppButton>
          <span class="pm-spacer" />
          <AppButton size="small" :disabled="busy" @click="editBrief">
            {{ t('assistant.pmDesk.edit') }}
          </AppButton>
          <AppButton
            variant="primary"
            size="small"
            :disabled="busy || !allDecided(readPmBriefDraft(sessionId, card.brief), card.brief)"
            @click="confirmBrief(card.brief)"
          >
            {{
              startsWork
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
        <!--
          自由文本出口：选项是模型拟的，选项列全了也不代表甲方要的就在里面
          （同 `AskUserCard` 的「其他」）。数据模型本来就装得下自己写的话
          （`PmDecision.answer`），缺的只是这个入口。回车即送。
        -->
        <input
          type="text"
          class="pm-custom-input"
          :value="customText(card.brief, card.decision)"
          :aria-label="card.decision.question"
          :placeholder="t('assistant.pmDesk.otherSendPlaceholder')"
          :disabled="busy"
          @input="setCustom(card.brief, card.decision, $event)"
          @keydown.enter="submitCustom($event, card.brief, card.decision)"
        />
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
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCaretRight, PhCheck, PhX } from '@phosphor-icons/vue'

import {
  effectiveBrief,
  type PmBrief,
  type PmContract,
  type PmDecision,
  type PmReport,
  type PmResponse
} from '@core/shared/pmContract'
import AppButton from '@renderer/components/AppButton.vue'
import { agentV3API } from '@renderer/api/agentV3'
import { message } from '@renderer/utils/messageManager'
import {
  allDecided,
  briefTitle,
  clearPmBriefDraft,
  commitmentEdits,
  draftCommitments,
  editPmBriefDraft,
  moveProjectPath,
  pickedOption,
  readPmBriefDraft
} from './pmBriefDraft'
import { orderedOptions, pmDeskCards, respondedCardKey } from './pmDeskModel'

const props = defineProps<{
  contract: PmContract
  sessionId: string
}>()

const emit = defineEmits<{
  /** 把这句话作为用户消息发给项目经理（正在跑就插话） */
  (e: 'send', text: string): void
  /** 把这段放进输入框，让用户接着写意见 */
  (e: 'draft', text: string): void
  /** 在右侧面板打开整张确认单 */
  (e: 'open-brief'): void
}>()

const { t } = useI18n()
const busy = ref(false)
/**
 * 已经回应成功、合同还没重新读回来的卡片：先收起来。
 * 留着的话草稿已清，再点一次会把推荐项当成回答发给项目经理。
 */
const responded = ref(new Set<string>())
watch(
  () => props.contract,
  () => responded.value.clear()
)
const cards = computed(() =>
  pmDeskCards(props.contract).filter((card) => !responded.value.has(card.key))
)
/** 还没开过工：按钮叫「开工」；开工后的改版叫「确认第 N 版」 */
const startsWork = computed(() => !effectiveBrief(props.contract))

async function respond(response: PmResponse): Promise<boolean> {
  if (!props.sessionId || busy.value) return false
  busy.value = true
  try {
    const result = await agentV3API.pmRespond(props.sessionId, response)
    if (!result.success) {
      message.error(result.error || t('assistant.pmDesk.failed'))
      return false
    }
    responded.value.add(respondedCardKey(response))
    return true
  } finally {
    busy.value = false
  }
}

// ── 确认单 ──────────────────────────────────────────────────────────────

function picked(brief: PmBrief, decision: PmDecision): string | undefined {
  return pickedOption(readPmBriefDraft(props.sessionId, brief), decision)
}

function pick(brief: PmBrief, decision: PmDecision, option: string): void {
  const draft = editPmBriefDraft(props.sessionId, brief)
  draft.answers[decision.id] = option
  delete draft.custom[decision.id]
}

// 自己写的回答跟着确认单草稿走（会话 + 版本）：决定的编号每一版都从 d1 开始，
// 只按编号存的话，上一版写的字会出现在新一版的问题里
function customText(brief: PmBrief, decision: PmDecision): string {
  return readPmBriefDraft(props.sessionId, brief).custom[decision.id] ?? ''
}

function setCustom(brief: PmBrief, decision: PmDecision, event: Event): void {
  editPmBriefDraft(props.sessionId, brief).custom[decision.id] = (
    event.target as HTMLInputElement
  ).value
}

function projectOf(brief: PmBrief): string | undefined {
  return readPmBriefDraft(props.sessionId, brief).project ?? brief.project
}

async function moveProject(brief: PmBrief): Promise<void> {
  const current = projectOf(brief)
  if (!current) return
  const parent = await agentV3API.pmPickProjectParent(t('assistant.pmDesk.pickFolder'))
  if (parent) editPmBriefDraft(props.sessionId, brief).project = moveProjectPath(current, parent)
}

function criteriaLabel(brief: PmBrief): string {
  const draft = readPmBriefDraft(props.sessionId, brief)
  const n = draftCommitments(draft, brief).filter((line) => line.trim()).length
  const edits = commitmentEdits(draft, brief)
  return edits
    ? t('assistant.pmDesk.criteriaEdited', { n, edits })
    : t('assistant.pmDesk.criteria', { n })
}

function editBrief(): void {
  emit('draft', t('assistant.pmDesk.message.edit'))
}

/**
 * 「开工」：选的答案、改过的验收标准、换过的位置和确认一次记进主进程，
 * 再作为一条消息告诉项目经理 —— 它这一轮可能正在跑，看不到开局摆的合同现状。
 */
async function confirmBrief(brief: PmBrief): Promise<void> {
  const draft = readPmBriefDraft(props.sessionId, brief)
  const open = brief.decisions.filter((d) => !d.answer)
  const answers = Object.fromEntries(open.map((d) => [d.id, pickedOption(draft, d) ?? '']))
  const commitments =
    commitmentEdits(draft, brief) > 0
      ? draftCommitments(draft, brief)
          .map((line) => line.trim())
          .filter(Boolean)
      : undefined
  const project = draft.project && draft.project !== brief.project ? draft.project : undefined
  const ok = await respond({
    kind: 'confirmBrief',
    version: brief.version,
    ...(open.length ? { answers } : {}),
    ...(commitments ? { commitments } : {}),
    ...(project ? { project } : {})
  })
  if (!ok) return
  clearPmBriefDraft(props.sessionId, brief)
  const lines = [
    startsWork.value
      ? t('assistant.pmDesk.message.start')
      : t('assistant.pmDesk.message.confirmVersion', { version: brief.version }),
    ...brief.decisions.map((d) =>
      t('assistant.pmDesk.message.answer', {
        question: d.question,
        answer: d.answer ?? answers[d.id]
      })
    ),
    ...(project ? [t('assistant.pmDesk.message.project', { path: project })] : []),
    ...(commitments
      ? [
          t('assistant.pmDesk.message.criteria'),
          ...commitments.map((line, i) => `${i + 1}. ${line}`)
        ]
      : [])
  ]
  emit('send', lines.join('\n'))
}

async function answer(brief: PmBrief, decision: PmDecision, text: string): Promise<void> {
  const { sessionId } = props
  const ok = await respond({
    kind: 'answer',
    version: brief.version,
    decisionId: decision.id,
    answer: text
  })
  if (ok) delete editPmBriefDraft(sessionId, brief).custom[decision.id]
  // 待确认的确认单里答的那几问，等点「确认开工」时一起告诉项目经理，免得它被一问一句地叫醒
  if (ok && brief.status === 'confirmed') {
    emit(
      'send',
      t('assistant.pmDesk.message.answer', { question: decision.question, answer: text })
    )
  }
}

/** 「其他」里写了字才算数；空字不送，免得把空答案记进合同 */
function submitCustom(event: KeyboardEvent, brief: PmBrief, decision: PmDecision): void {
  // 输入法还在选字：这一下回车是给输入法的
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  const text = customText(brief, decision).trim()
  if (!text || busy.value) return
  void answer(brief, decision, text)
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
  overflow-y: auto;
}

.pm-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-surface);
}

.pm-card-title {
  margin: 0;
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

.pm-brief-head {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
}

.pm-brief-titles {
  flex: 1;
  min-width: 0;
}

.pm-project {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.pm-project-path {
  min-width: 0;
  overflow: hidden;
  color: var(--color-text-secondary);
  font-family: var(--font-family-mono);
  font-size: var(--font-size-sm);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.pm-change {
  padding-left: var(--space-3);
  border-left: 2px solid var(--color-warning-border);

  ul {
    margin: 0;
    padding-left: var(--space-4);
  }
}

.pm-change-label {
  color: var(--color-warning-text);
  font-size: var(--font-size-sm);
}

.pm-question {
  margin-bottom: var(--space-2);
  font-weight: 600;
}

.pm-options {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

/* 默认主题是黑白的，强调色是灰：选中靠亮边框加对勾，不靠颜色 */
.pm-option.is-picked {
  border-color: var(--color-text-primary);
  background: var(--color-bg-selected);
  color: var(--color-text-primary);
}

.pm-picked-icon {
  margin-right: var(--space-1);
}

.pm-recommended {
  margin-left: var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);

  .is-picked & {
    color: var(--color-accent-text);
  }
}

.pm-more {
  color: var(--color-text-secondary);
}

.pm-spacer {
  flex: 1;
}

.pm-meta {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

/* 「其他」出口：和 ask_user 卡的自由文本同一原则 —— 选项列全了也不代表用户要的就在里面 */
.pm-custom-input {
  width: 100%;
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-surface);
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
  outline: none;

  &:focus {
    border-color: var(--color-border-focus);
  }

  .pm-decision & {
    margin-top: var(--space-2);
  }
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
}
</style>
