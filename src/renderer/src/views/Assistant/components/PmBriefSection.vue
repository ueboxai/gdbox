<template>
  <!--
    项目经理模式（/pm）：右侧面板「团队任务」页签顶上的整张确认单。
    输入框上方的卡片只放要甲方动手的部分，点「验收标准 N 条」打开这里。
    确认前验收标准可以直接改、删、加，改动记在草稿里（pmBriefDraft.ts），点「开工」时一起交。
  -->
  <section v-if="brief" ref="rootRef" class="pm-brief" :aria-label="t('assistant.pmBrief.title')">
    <header class="pm-brief-head">
      <span class="pm-brief-title">{{ t('assistant.pmBrief.title') }}</span>
      <span v-if="brief.version > 1" class="pm-brief-muted">
        {{ t('assistant.pmDesk.version', { version: brief.version }) }}
      </span>
    </header>

    <div class="pm-brief-block">
      <h5>{{ t('assistant.pmBrief.criteria') }}</h5>
      <ol class="pm-criteria">
        <li
          v-for="(line, i) in criteria"
          :key="i"
          :class="{ 'is-edited': editable && !original.has(line.trim()) }"
        >
          <div v-if="editable" class="pm-criterion-row">
            <a-textarea
              class="pm-criterion-input"
              :value="line"
              :bordered="false"
              :auto-size="{ minRows: 1, maxRows: 4 }"
              @update:value="(value: string) => setLine(i, value)"
            />
            <AppButton
              variant="text"
              size="small"
              class="pm-criterion-remove"
              :disabled="criteria.length <= 1"
              :aria-label="t('assistant.pmBrief.remove')"
              :title="t('assistant.pmBrief.remove')"
              @click="removeLine(i)"
            >
              <PhX aria-hidden="true" />
            </AppButton>
          </div>
          <span v-else>{{ line }}</span>
        </li>
      </ol>
      <AppButton
        v-if="editable"
        variant="text"
        size="small"
        class="pm-criterion-add"
        @click="addLine"
      >
        <PhPlus aria-hidden="true" />
        {{ t('assistant.pmBrief.add') }}
      </AppButton>
    </div>

    <div v-if="answered.length" class="pm-brief-block">
      <h5>{{ t('assistant.pmBrief.choices') }}</h5>
      <ul>
        <li v-for="item in answered" :key="item.id">{{ item.question }}：{{ item.answer }}</li>
      </ul>
    </div>

    <div v-if="brief.outOfScope.length" class="pm-brief-block">
      <h5>{{ t('assistant.pmBrief.outOfScope') }}</h5>
      <p>{{ brief.outOfScope.join('、') }}</p>
    </div>

    <div v-if="brief.protectedPaths.length" class="pm-brief-block">
      <h5>{{ t('assistant.pmBrief.protected') }}</h5>
      <ul>
        <li v-for="path in brief.protectedPaths" :key="path" class="pm-brief-path">{{ path }}</li>
      </ul>
    </div>

    <!-- 只有一个阶段又没有签字点时，阶段就是「要做」本身，不重复列 -->
    <div v-if="showStages" class="pm-brief-block">
      <h5>{{ t('assistant.pmBrief.stages') }}</h5>
      <ol>
        <li v-for="stage in brief.stages" :key="stage.index">
          {{ stage.title }} · {{ stage.deliverable }}
          <AppTag v-if="stage.signoff" tone="warning">{{ t('assistant.pmDesk.signoff') }}</AppTag>
        </li>
      </ol>
    </div>

    <div v-if="brief.sources.length" class="pm-brief-block">
      <h5>{{ t('assistant.pmBrief.sources') }}</h5>
      <p v-for="(source, i) in brief.sources" :key="i">{{ source }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhPlus, PhX } from '@phosphor-icons/vue'

import { latestBrief, type PmContract } from '@core/shared/pmContract'
import AppButton from '@renderer/components/AppButton.vue'
import AppTag from '@renderer/components/AppTag.vue'
import { draftCommitments, editPmBriefDraft, pmBriefFocus, readPmBriefDraft } from './pmBriefDraft'

const props = defineProps<{
  contract: PmContract
  sessionId: string
}>()

const { t } = useI18n()
const rootRef = ref<HTMLElement | null>(null)

/** 等确认的新版优先，否则是生效的那份 */
const brief = computed(() => latestBrief(props.contract))
const editable = computed(() => brief.value?.status === 'pending' && !!props.sessionId)
const criteria = computed(() =>
  brief.value
    ? editable.value
      ? draftCommitments(readPmBriefDraft(props.sessionId, brief.value), brief.value)
      : brief.value.commitments
    : []
)
const original = computed(() => new Set(brief.value?.commitments ?? []))
const answered = computed(() => (brief.value?.decisions ?? []).filter((d) => d.answer))
const showStages = computed(() => {
  const stages = brief.value?.stages ?? []
  return stages.length > 1 || stages.some((s) => s.signoff)
})

function update(apply: (lines: string[]) => void): void {
  if (!brief.value) return
  const draft = editPmBriefDraft(props.sessionId, brief.value)
  const lines = [...criteria.value]
  apply(lines)
  draft.commitments = lines
}

function setLine(index: number, value: string): void {
  update((lines) => {
    lines[index] = value
  })
}

function removeLine(index: number): void {
  update((lines) => {
    lines.splice(index, 1)
  })
}

async function addLine(): Promise<void> {
  update((lines) => {
    lines.push('')
  })
  await nextTick()
  const inputs = rootRef.value?.querySelectorAll<HTMLTextAreaElement>('.pm-criterion-input')
  inputs?.[inputs.length - 1]?.focus()
}

watch(pmBriefFocus, async () => {
  await nextTick()
  rootRef.value?.scrollIntoView({ block: 'start', behavior: 'smooth' })
})
</script>

<style scoped lang="less">
.pm-brief {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  margin: var(--space-4) var(--space-4) 0;
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-surface);
  color: var(--color-text-primary);
}

.pm-brief-head {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
}

.pm-brief-title {
  font-weight: var(--font-weight-semibold);
}

.pm-brief-muted {
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.pm-brief-block {
  h5 {
    margin: 0 0 var(--space-1);
    color: var(--color-text-secondary);
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-semibold);
  }

  p {
    margin: 0;
  }

  ul,
  ol {
    margin: 0;
    padding-left: var(--space-4);
  }
}

.pm-criteria {
  li {
    padding: 1px 0;
  }

  .pm-criterion-row {
    display: flex;
    align-items: flex-start;
    gap: var(--space-1);
  }

  /* 改过的那条：输入框文字色被全局的 .ant-input !important 锁死，标在序号和左边线上 */
  li.is-edited::marker {
    color: var(--color-warning-text);
  }

  li.is-edited .pm-criterion-row {
    box-shadow: inset 2px 0 0 var(--color-warning-border);
    padding-left: var(--space-2);
  }
}

.pm-criterion-input {
  flex: 1;
  padding: 0;
  resize: none;
}

.pm-criterion-remove {
  flex-shrink: 0;
  color: var(--color-text-muted);
  opacity: 0;

  li:hover &,
  &:focus-visible {
    opacity: 1;
  }
}

.pm-criterion-add {
  margin-top: var(--space-1);
  color: var(--color-text-secondary);
}

.pm-brief-path {
  font-family: var(--font-family-mono);
  word-break: break-all;
}
</style>
