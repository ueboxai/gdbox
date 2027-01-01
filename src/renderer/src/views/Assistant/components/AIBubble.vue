<template>
  <div class="ai-bubble">
    <div class="content">
      <!-- 没在时间线上记推理位置的老消息：整段推理还放在顶部 -->
      <ThinkingProcess
        v-if="thinking && !timelineHasThinking"
        :content="thinking"
        :is-thinking="status === 'typing' && !content.trim()"
      />
      <!--
        过程与正文**按发生顺序交替显示**。
        一段工具调用之后紧跟着模型对这一段的解说，再是下一段 —— 而不是把过程
        全折进顶部一个框、把所有解说挤成一坨挂在最底下。
      -->
      <template v-if="shouldShowAgentProcessLog">
        <!--
          整轮做完之后，过程收成一行「用时 · 步数」，下面只留最后那段交付。
          中间的解说和步骤点开还在，一个字都不删。
        -->
        <RunFoldButton
          v-if="runFold"
          :label="runFold.label"
          :expanded="runExpanded"
          @toggle="onToggleRunFold"
        />
        <!-- 收起的那些步骤里产出的东西不能跟着藏起来，就挂在收起的这一行下面 -->
        <template v-if="runFold && !runExpanded">
          <StepMediaStrip :images="runFold.images" :videos="runFold.videos" />
          <GeneratedArtifacts
            :music="foldedArtifacts.music"
            :models="foldedArtifacts.models"
            :latest-model="latestModel"
            @resize="emit('resize')"
          />
        </template>
        <template v-for="block in visibleBlocks" :key="block.key">
          <!-- 相邻的推理和工具调用并成一组：默认只有一行摘要 -->
          <AgentStepGroup
            v-if="block.kind === 'steps'"
            :parts="block.parts"
            :live="block.key === liveBlockKey"
            :start-time="blockStartTime(block)"
          />
          <!--
            用户在跑的途中插的那句话，就显示在它发生的位置。
            右对齐 + 用户气泡的底色，一眼能看出这句是「我说的」而不是 AI 的一步。
          -->
          <div v-else-if="block.kind === 'steer'" class="timeline-steer">
            <!--
              插话带的图。输入框发完就清空了，不画在这里的话，回头看只剩一句
              「照着这张改」，而「这张」是哪张再也说不清。
            -->
            <div v-if="block.images?.length" class="timeline-steer-images">
              <img
                v-for="(url, index) in block.images"
                :key="`${block.key}:img:${index}`"
                :src="url"
                class="timeline-steer-image"
                alt=""
              />
            </div>
            <div v-if="block.files?.length" class="timeline-steer-files">
              <AttachmentCard
                v-for="(file, index) in block.files"
                :key="`${block.key}:file:${index}`"
                :file-name="file.fileName"
                :kind="file.kind ?? 'excel'"
                :row-count="file.rowCount"
              />
            </div>
            <div v-if="!block.textSynthetic" class="timeline-steer-bubble">
              {{ block.text }}
            </div>
            <div class="timeline-steer-status" :class="{ applied: block.applied }">
              <!--
                还排着的才给撤回：已生效的抽不回来（它在 transcript 里，
                抽掉等于篡改历史），跑完的那条也没有队可撤。
                没拿到号的同样不给 —— 画一个点了必然失败的按钮更糟。
              -->
              <button
                v-if="canCancelSteer(block)"
                type="button"
                class="timeline-steer-cancel"
                :title="t('assistant.steer.cancel')"
                :aria-label="t('assistant.steer.cancel')"
                @click="onCancelSteer(block)"
              >
                <PhX />
              </button>
              {{ steerStatusLabel(block) }}
            </div>
          </div>
          <!--
            agent 反问用户。就地长在时间线上，不弹模态 —— 答完之后它留在原地
            变成只读，用户回头能看到当时问了什么、自己选了什么。
          -->
          <AskUserCard
            v-else-if="block.kind === 'question'"
            :question="block.question"
            @answer="(action, answers) => onQuestionAnswer(block.question, action, answers)"
            @hold="onQuestionHold(block.question)"
          />
          <MarkdownRenderer
            v-else
            class="timeline-text"
            :content="block.text"
            :streaming="status === 'typing'"
            @resize="emit('resize')"
          />
          <!-- 这一组生成的音乐和模型挂在这一组下面，不堆到整条消息最底下 -->
          <GeneratedArtifacts
            v-if="block.kind === 'steps' && artifactsByBlock.has(block.key)"
            :music="artifactsByBlock.get(block.key)!.music"
            :models="artifactsByBlock.get(block.key)!.models"
            :latest-model="latestModel"
            @resize="emit('resize')"
          />
        </template>
      </template>
      <MarkdownRenderer
        v-if="showTrailingContent"
        :content="trailingContent"
        :is-thinking-placeholder="isThinkingPlaceholder"
        :streaming="status === 'typing'"
        @resize="emit('resize')"
      />
      <!--
        任务清单。跑着的时候挂在最底下跟着进度走；跑完全勾上了就不再占地方
        （上面那行「用时 · 步数」已经交代了），还有没做完的才留着 —— 那正是用户该知道的。
      -->
      <PlanChecklist v-if="showPlan" :items="planItems" :live="status === 'typing'" />
      <!-- 归不到时间线上任何一段的产出（V2 老消息的 toolResults）只能挂在最后 -->
      <GeneratedArtifacts
        :music="unplacedArtifacts.music"
        :models="unplacedArtifacts.models"
        :latest-model="latestModel"
        @resize="emit('resize')"
      />
      <!-- 资产列表展示 -->
      <AssetList
        v-if="assetSearchResult"
        :assets="assetSearchResult.assets"
        :total-count="assetSearchResult.totalCount"
        class="asset-list"
        @asset-click="handleAssetClick"
      />
      <!-- 导航按钮 -->
      <NavigationButton
        v-if="navigationResult"
        :button-text="navigationResult.buttonText"
        :description="navigationResult.description"
        :target="navigationResult.target"
      />

      <div
        v-if="
          status === 'done' &&
          responseMetadata?.usedSkills &&
          responseMetadata.usedSkills.length > 0
        "
        class="response-metadata"
      >
        <div class="response-metadata-label">{{ t('assistant.agentMode.usedSkills') }}</div>
        <div class="response-metadata-chips">
          <span
            v-for="skill in responseMetadata.usedSkills"
            :key="`${skill.source || 'unknown'}:${skill.name}`"
            class="response-metadata-chip"
          >
            <span class="response-metadata-chip-header">
              <span class="response-metadata-chip-source">
                {{ getSkillSourceLabel(skill.source) }}
              </span>
              <span class="response-metadata-chip-name">{{ getSkillName(skill) }}</span>
            </span>
            <span v-if="skill.directory" class="response-metadata-chip-path">
              {{ skill.directory }}
            </span>
          </span>
        </div>
      </div>

      <!--
        本轮改动：这次真的动了哪些东西。只读操作不进这个清单。
        一行一个**被动过的东西**，不是一行一次工具调用 —— 施工步骤收在每行的展开区里
      -->
      <div
        v-if="status === 'done' && changeGroups.length > 0"
        class="response-changes"
        :class="{ collapsed: !changesExpanded }"
      >
        <div class="response-changes-top">
          <button type="button" class="response-changes-header" @click="toggleChanges">
            <PhCaretDown
              weight="fill"
              :class="['response-changes-caret', { collapsed: !changesExpanded }]"
            />
            <span>{{ changesTitle }}</span>
            <span v-if="irreversibleCount > 0" class="response-changes-warn">
              {{ t('assistant.changes.irreversibleCount', { count: irreversibleCount }) }}
            </span>
          </button>

          <!--
            审查：这一轮刚结束时自动跑一遍引擎体检（只有机器那一半，见 checkEngine），
            结论直接挂在这里。按钮是让模型自证的入口 —— 「是不是用户要的」只有人
            试过才知道，所以它保持手动；点它会先重查一遍引擎，再把结论交给模型。

            它跟标题同一行、**在收起区外面**：收起的是施工明细，审查是个动作不是明细。
            2026-09-04 那次把清单改成默认收起时它被一起卷了进去，用户得先点开清单
            才知道有这么个东西 —— 而 AI 刚说完「改好了」正是最该一眼看见它的时候
          -->
          <div v-if="reviewTargets.length > 0" class="response-review">
            <button
              type="button"
              class="response-review-run"
              :disabled="reviewing || openingProject"
              @click="runReview"
            >
              {{
                reviewing || openingProject
                  ? t('assistant.review.running')
                  : t('assistant.review.run')
              }}
            </button>
            <span v-if="reviewSummary" class="response-review-summary" :class="reviewSummaryTone">
              {{ reviewSummary }}
            </span>
            <button
              v-if="hasReviewErrors && !fixSent"
              type="button"
              class="response-review-run"
              :disabled="reviewing"
              @click="requestFix"
            >
              {{ t('assistant.review.fix') }}
            </button>
            <!-- 自证请求已经作为一条消息发出去了，回复就在这条气泡下面 -->
            <span v-if="selfCheckSent" class="response-review-selfcheck">
              {{ t('assistant.selfCheck.sent') }}
            </span>
          </div>
        </div>

        <template v-if="changesExpanded">
          <!-- 文件清单直接提供每次编辑的对比，保留原来的打开入口。 -->
          <ul v-if="fileGroups.length > 0" class="response-file-list">
            <li
              v-for="group in fileReviewGroups"
              :key="`file-${group.key}`"
              class="response-file-item"
              :class="{ failed: isAllFailed(group) }"
            >
              <AppButton
                variant="text"
                class="response-file-review"
                :title="group.target"
                :disabled="!group.diffs.length || !openFileReview"
                @click="openFileReview?.(fileDiffs, group.diffs[0].path)"
              >
                <span class="response-file-path"
                  ><span class="response-file-dir">{{ group.directory }}</span
                  ><span class="response-file-name">{{ basenameOf(group.target) }}</span></span
                >
                <span v-if="failureTag(group)" class="response-changes-tag failed">{{
                  failureTag(group)
                }}</span>
                <span v-if="group.diffs.length" class="response-file-counts">
                  <span class="added">+{{ group.added }}</span>
                  <span class="removed">−{{ group.removed }}</span>
                </span>
              </AppButton>
              <AppDropdown :trigger="['click']" placement="bottomRight">
                <AppButton variant="soft" size="small" class="response-file-open">
                  {{ t('assistant.changes.openButton') }}
                  <PhCaretDown weight="fill" class="response-file-open-caret" />
                </AppButton>
                <template #overlay>
                  <AppMenu @click="({ key }) => runFilePathAction(String(key), group.target)">
                    <template v-for="(item, i) in filePathMenuItems" :key="item.key || `d-${i}`">
                      <AppMenuDivider v-if="item.type === 'divider'" />
                      <AppMenuItem v-else :key="item.key" :item-key="item.key">{{
                        item.label
                      }}</AppMenuItem>
                    </template>
                  </AppMenu>
                </template>
              </AppDropdown>
              <span v-if="group.diffs.length === 0" class="response-file-diff-missing">
                {{ t('assistant.fileDiff.notRecorded') }}
              </span>
            </li>
          </ul>

          <!--
            资源与资产：一行一个东西，说清「这是什么、叫什么、现在是新的还是改过的」。
            怎么改出来的点开才看 —— 那是排查用的，不是日常要读的
          -->
          <div v-if="resourceGroups.length > 0" class="response-changes-engine">
            <div v-if="fileGroups.length > 0" class="response-changes-subtitle">
              {{ t('assistant.changes.resourceTitle', { count: resourceGroups.length }) }}
            </div>
            <ul class="response-changes-list">
              <li v-for="group in resourceGroups" :key="`resource-${group.key}`">
                <div class="response-changes-item" :class="{ failed: isAllFailed(group) }">
                  <!--
                    箭头展开施工步骤。展开后说不出新东西的行（万能工具只调了一次）
                    不给箭头，免得点开还是同一行字
                  -->
                  <button
                    v-if="isExpandable(group)"
                    type="button"
                    class="response-changes-toggle"
                    @click="toggleGroup(group.key)"
                  >
                    <PhCaretDown
                      weight="fill"
                      :class="[
                        'response-changes-caret',
                        { collapsed: !expandedGroups.has(group.key) }
                      ]"
                    />
                  </button>
                  <span v-else class="response-changes-toggle-placeholder" />

                  <span v-if="group.kind" class="response-changes-kind">
                    {{ t(`assistant.changes.kinds.${group.kind}`) }}
                  </span>
                  <span class="response-changes-name" :title="group.target">
                    {{ groupName(group) }}
                  </span>
                  <span v-if="group.target" class="response-changes-target">
                    {{ shortDirOf(group.target) }}
                  </span>
                  <!-- 改成什么了。行上说得清就说，见 rowDetail -->
                  <code
                    v-if="rowDetail(group)"
                    class="response-changes-cmd"
                    :title="group.steps[0].detail"
                  >
                    {{ rowDetail(group) }}
                  </code>
                  <!-- 净结果。只有这一行确实指着一个东西时才说，见 showAction -->
                  <span
                    v-if="showAction(group)"
                    class="response-changes-tag"
                    :class="`action-${group.action}`"
                  >
                    {{ t(`assistant.changes.actions.${group.action}`) }}
                  </span>
                  <span v-if="failureTag(group)" class="response-changes-tag failed">
                    {{ failureTag(group) }}
                  </span>
                  <span v-if="group.irreversibleCount > 0" class="response-changes-tag warn">
                    {{ t('assistant.changes.irreversible') }}
                  </span>

                  <!-- 一行字说不清场景长什么样，剩下那一半交给编辑器本身 -->
                  <button
                    v-if="canOpenInEditor(group)"
                    type="button"
                    class="response-changes-open"
                    :disabled="openingAsset === group.key"
                    @click="openInEditor(group)"
                  >
                    {{ t('assistant.changes.openInEditor') }}
                  </button>
                </div>

                <ul v-if="expandedGroups.has(group.key)" class="response-changes-steps">
                  <li
                    v-for="step in group.steps"
                    :key="`${step.toolName}:${step.detail ?? ''}`"
                    class="response-changes-step"
                  >
                    <!-- 工具名对用户没有意义，显示这一步到底做了什么 -->
                    <span :title="step.toolName">{{ changeLabel(step) }}</span>
                    <code
                      v-if="displayDetail(step.detail)"
                      class="response-changes-cmd"
                      :title="step.detail"
                    >
                      {{ displayDetail(step.detail) }}
                    </code>
                    <span v-if="step.count > 1" class="response-changes-repeat">
                      {{ t('assistant.changes.repeat', { count: step.count }) }}
                    </span>
                    <span v-if="step.failedCount > 0" class="response-changes-tag failed">
                      {{ t('assistant.changes.partialFailed', { count: step.failedCount }) }}
                    </span>
                  </li>
                </ul>
              </li>
            </ul>
          </div>

          <!--
            编辑器里的操作：运行游戏、打开场景、选中节点。它们不改文件，
            混进上面任何一区都会读成「改了什么」；但动了用户眼前的编辑器，得说一声。
            一行一个操作，同一个操作对同一个场景重复做才合并计数。
            用户自己电脑上的命令行不在这里，它记进台账但不上面板
          -->
          <div v-if="editorGroups.length > 0" class="response-changes-engine">
            <div
              v-if="fileGroups.length > 0 || resourceGroups.length > 0"
              class="response-changes-subtitle"
            >
              {{ t('assistant.changes.editorTitle', { count: editorGroups.length }) }}
            </div>
            <ul class="response-changes-list">
              <li v-for="group in editorGroups" :key="`editor-${group.key}`">
                <div class="response-changes-item" :class="{ failed: isAllFailed(group) }">
                  <button
                    v-if="isExpandable(group)"
                    type="button"
                    class="response-changes-toggle"
                    @click="toggleGroup(group.key)"
                  >
                    <PhCaretDown
                      weight="fill"
                      :class="[
                        'response-changes-caret',
                        { collapsed: !expandedGroups.has(group.key) }
                      ]"
                    />
                  </button>
                  <span v-else class="response-changes-toggle-placeholder" />

                  <span class="response-changes-name">{{ changeLabel(group.steps[0]) }}</span>
                  <code
                    v-if="displayDetail(group.steps[0].detail)"
                    class="response-changes-cmd"
                    :title="group.steps[0].detail"
                  >
                    {{ displayDetail(group.steps[0].detail) }}
                  </code>
                  <span v-if="failureTag(group)" class="response-changes-tag failed">
                    {{ failureTag(group) }}
                  </span>
                  <span v-if="group.irreversibleCount > 0" class="response-changes-tag warn">
                    {{ t('assistant.changes.irreversible') }}
                  </span>
                </div>

                <ul v-if="expandedGroups.has(group.key)" class="response-changes-steps">
                  <li
                    v-for="step in group.steps"
                    :key="step.detail ?? step.toolName"
                    class="response-changes-step"
                  >
                    <span :title="step.toolName">{{ changeLabel(step) }}</span>
                    <code
                      v-if="displayDetail(step.detail)"
                      class="response-changes-cmd"
                      :title="step.detail"
                    >
                      {{ displayDetail(step.detail) }}
                    </code>
                    <span v-if="step.count > 1" class="response-changes-repeat">
                      {{ t('assistant.changes.repeat', { count: step.count }) }}
                    </span>
                    <span v-if="step.failedCount > 0" class="response-changes-tag failed">
                      {{ t('assistant.changes.partialFailed', { count: step.failedCount }) }}
                    </span>
                  </li>
                </ul>
              </li>
            </ul>
          </div>
        </template>

        <!-- 审查结论：可能好几条，单独占一块。清单收起着点的审查，结论一样得看得见 -->
        <ul v-if="reviewFindings.length > 0" class="response-review-list">
          <li
            v-for="(finding, index) in reviewFindings"
            :key="`${finding.target}-${finding.code}-${index}`"
            class="response-review-item"
            :class="`severity-${finding.severity}`"
          >
            <span class="response-review-dot" />
            <span class="response-review-name" :title="finding.target">
              {{ basenameOf(finding.target) }}
            </span>
            <span class="response-review-text">{{ findingText(finding) }}</span>
          </li>
        </ul>
      </div>

      <!-- 操作按钮。消息自带的动作（续跑、打开目录…） -->
      <div v-if="actionButtons && actionButtons.length > 0" class="action-buttons">
        <template v-for="btn in actionButtons" :key="`${btn.action}:${btn.label}`">
          <div v-if="isResumeAction(btn)" class="resume-action">
            <span class="resume-action-icon" aria-hidden="true">
              <PhWarning />
            </span>
            <span class="resume-action-copy">
              <span class="resume-action-title">{{ resumeTitle(btn) }}</span>
              <span class="resume-action-reason">{{ resumeReason(btn) }}</span>
            </span>
            <AppButton
              size="small"
              variant="primary"
              class="resume-action-cta"
              @click="emitAction(btn)"
            >
              {{ t('assistant.agentMode.resume') }}
            </AppButton>
          </div>
          <AppButton v-else size="small" variant="primary" ghost @click="emitAction(btn)">
            {{ btn.label }}
          </AppButton>
        </template>
      </div>

      <!-- 引用来源 -->
      <MessageSources
        v-if="status === 'done' && citations && citations.length > 0"
        :sources="citations"
        @click="emitSourceClick"
      />
    </div>

    <div
      class="tools"
      :class="[status, toolsMode === 'hover' && status === 'done' ? 'hover-done' : '']"
    >
      <PhCheck v-if="status === 'done' && isCopied" class="tool copied" />
      <AppTooltip v-else-if="status === 'done'" :title="t('assistant.chat.copy')">
        <AppButton
          variant="text"
          class="tool tool-button"
          :aria-label="t('assistant.chat.copy')"
          @click="emitCopy"
        >
          <PhCopy aria-hidden="true" />
        </AppButton>
      </AppTooltip>
      <AppTooltip v-if="status === 'done' && !historyFixed" :title="t('assistant.chat.regenerate')">
        <AppButton
          variant="text"
          class="tool tool-button"
          :aria-label="t('assistant.chat.regenerate')"
          @click="emitRetry"
        >
          <PhArrowClockwise aria-hidden="true" />
        </AppButton>
      </AppTooltip>
      <AppTooltip v-if="status === 'done' && !historyFixed" :title="t('assistant.branch.tooltip')">
        <AppButton
          variant="text"
          class="tool tool-button"
          :aria-label="t('assistant.branch.tooltip')"
          @click="emitBranch"
        >
          <PhGitBranch aria-hidden="true" />
        </AppButton>
      </AppTooltip>
      <AppTooltip v-if="status === 'done'" :title="readAloud.label.value">
        <AppButton
          variant="text"
          class="tool tool-button read-aloud-tool"
          :aria-label="readAloud.label.value"
          :aria-pressed="readAloud.active.value"
          :class="{ 'read-aloud-active': readAloud.active.value }"
          @click="readAloud.toggle(readableReply)"
        >
          <PhStop v-if="readAloud.active.value" />
          <PhSpeakerHigh v-else />
        </AppButton>
      </AppTooltip>
      <time
        v-if="status === 'done' && completionTime"
        class="token-usage completion-time"
        :datetime="completionTime.iso"
        :title="t('assistant.chat.replyCompletedAt', { time: completionTime.label })"
        >{{ completionTime.label }}</time
      >
      <!-- 本轮用时：用户发出到回复完成 -->
      <span v-if="status === 'done' && turnDurationLabel" class="token-usage">
        {{ turnDurationLabel }}
      </span>
      <!-- 本轮 token 用量。跟在操作图标后面，不抢正文的位置 -->
      <AppTooltip v-if="status === 'done' && tokenUsage" placement="top">
        <template #title>
          <div class="token-usage-tip">
            <div class="token-usage-tip-title">{{ t('assistant.tokenUsage.title') }}</div>
            <div v-for="row in tokenUsageRows" :key="row.label" class="token-usage-tip-row">
              <span>{{ row.label }}</span>
              <span>{{ row.value }}</span>
            </div>
            <div class="token-usage-tip-hint">{{ t('assistant.tokenUsage.hint') }}</div>
          </div>
        </template>
        <span class="token-usage">{{ tokenUsageLabel }}</span>
      </AppTooltip>
    </div>
    <div v-if="status === 'done' && showFollowUps" class="follow-ups">
      <!-- Agent 用 wrap_up 交代了「接下来要你定的事」：那一问放上面，按钮是它给的 -->
      <template v-if="wrapUp">
        <div class="wrap-up-ask">{{ wrapUp.ask }}</div>
        <AppButton
          v-for="(action, index) in wrapUp.actions"
          :key="`${index}:${action.label}`"
          size="small"
          shape="round"
          class="chip"
          :class="{ 'is-primary': index === 0 }"
          @click="emitSuggest(wrapUpActionMessage(action))"
        >
          <span>{{ action.label }}</span>
          <PhCaretRight />
        </AppButton>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import AppDropdown from '@renderer/components/AppDropdown.vue'
import AppMenu from '@renderer/components/AppMenu.vue'
import AppMenuDivider from '@renderer/components/AppMenuDivider.vue'
import AppMenuItem from '@renderer/components/AppMenuItem.vue'
import AppTooltip from '@renderer/components/AppTooltip.vue'
import AppButton from '@renderer/components/AppButton.vue'
import { useReadAloud } from '../composables/useReadAloud'
import { useFileReview } from '../composables/useFileReview'
import {
  fileChangesInResult,
  mergeFileChanges,
  fileDiff,
  type FileChange
} from '../../../../../shared/fileChange'
import { computed, watch, onMounted, onBeforeUnmount, nextTick, ref, shallowRef, inject } from 'vue'
import { useI18n } from 'vue-i18n'
import MarkdownRenderer from './MarkdownRenderer.vue'
import AgentStepGroup from './AgentStepGroup.vue'
import StepMediaStrip from './StepMediaStrip.vue'
import RunFoldButton from './RunFoldButton.vue'
import AskUserCard from './AskUserCard.vue'
import AttachmentCard from './AttachmentCard.vue'
import type { AgentProcessItem } from './AgentProcessLog.types'
import ThinkingProcess from './ThinkingProcess.vue'
import GeneratedArtifacts from './GeneratedArtifacts.vue'
import AssetList from './AssetList.vue'
import MessageSources from './MessageSources.vue'
import NavigationButton from './NavigationButton.vue'
import PlanChecklist from './PlanChecklist.vue'
import { readLatestPlan, readWrapUp, wrapUpActionMessage } from '../composables/agentTurnReport'
import type { ResponseMetadata } from '@renderer/store/modules/chatMessages'
import {
  PhArrowClockwise,
  PhCaretDown,
  PhCaretRight,
  PhCheck,
  PhCopy,
  PhGitBranch,
  PhSpeakerHigh,
  PhStop,
  PhWarning,
  PhX
} from '@phosphor-icons/vue'
import {
  changeLabelKey,
  groupChanges,
  isEditorAction,
  isMcpChange,
  isResPath
} from '../composables/changeSummary'
import type { ChangeGroup } from '../composables/changeSummary'
import {
  collectGeneratedMusic,
  collectGeneratedMediaFromAgentArtifacts,
  type GeneratedMusicTrack
} from '../composables/agentGeneratedMedia'
import { reviewTargetsFrom, shouldAutoReview } from '../composables/reviewTargets'
import {
  findSessionProjectFile,
  isSessionProjectConnected,
  SESSION_PROJECT_KEY
} from '../composables/reviewOpenProject'
import { useConnectedProjects } from '@renderer/composables/useBridgeStatus'
import { confirmDialog } from '@renderer/utils/dialog'
import { REVIEW_FIX_ACTION, reviewFindingText, SELF_CHECK_ACTION } from '../composables/selfCheck'
import { AGENT_RESUME_ACTION, OPEN_MODEL_SETTINGS_ACTION } from '../composables/agentHandlerShared'
import { isCreatorPlanAction, runCreatorPlanAction } from '../composables/creatorPlanChatError'
import { routerKey } from 'vue-router'
import type { AgentReviewFinding } from '@core/shared/agentReview'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import {
  answerAgentQuestion,
  cancelUserSteer,
  holdAgentQuestion
} from '../composables/agentEventDispatcher'
import { agentV3API } from '@renderer/api/agentV3'
import { basenameOf, shortDirOf, useFilePathMenu } from '@renderer/composables/useFilePathMenu'
import {
  groupTimelineSteps,
  joinTimelineText,
  reconcileAgentTimeline,
  hasTimelineThinking,
  resolveTrailingContent,
  type AgentDisplayBlock,
  type AgentTimelineBlock,
  type AgentTimelineSteerBlock
} from '../composables/agentTimeline'
import { useRunFold } from '../composables/useRunFold'
import { message } from '@renderer/utils/messageManager'
import { finalReplyText } from '../composables/finalReplyText'
import { isTypingPlaceholder } from '@renderer/utils/typingPlaceholder'
import { skillDisplayName } from '@renderer/utils/skillDescription'
import { hasTurnUsage } from '@core/shared/agentUsage'
import {
  formatExactTokenCount,
  formatTokenCount,
  formatUsageCost
} from '../composables/tokenUsageFormat'
import { formatDuration } from '@renderer/views/System/Preferences/panels/Usage/usageStats'

const { t, te, locale } = useI18n()

/**
 * 工具调用结果接口
 */
export interface ToolResult {
  toolName: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  result: any
  // 3D 生成结果
  modelUrl?: string
  thumbnailUrl?: string
  taskId?: string
  // 视频生成的视频URL
  videoUrl?: string
}

/**
 * 消息自带的操作按钮。
 *
 * 数据结构和 ChatLog 的传递一直都在（`chatMessages` 上的 `actionButtons`），
 * 缺的只是这里的渲染 —— 3D 生成早就在设「查看」按钮，从来没显示出来过。
 */
export interface MessageActionButton {
  label: string
  action: string
  /** 动作参数。各动作自己解释，这里不该知道有哪些形状 */
  data?: Record<string, unknown>
}

/**
 * AI 气泡组件（极简版）：
 * 取消头像与卡片背景，使用工具图标与跟进建议。
 */
const props = defineProps<{
  id: string
  content: string
  status: 'typing' | 'done'
  outcome?: 'error' | 'stopped'
  actionButtons?: MessageActionButton[]
  showFollowUps?: boolean
  toolsMode?: 'hover' | 'always'
  /** 见 ChatLog 的同名属性 */
  historyFixed?: boolean
  toolResults?: ToolResult[] // 工具调用结果
  agentProcess?: AgentProcessItem[] // Agent 思考过程
  thinking?: string // 思考过程内容
  completedAt?: number
  startTime?: number // 消息开始时间（用于计算duration）
  citations?: Array<{
    id: string
    title: string
    url?: string
    filePath?: string
    content?: string
    sourceId: string
    type?: string
  }>
  responseMetadata?: ResponseMetadata
}>()

/**
 * 生图**不再**把整段过程日志藏起来，也不再另立一个「正在出图」的占位框。
 *
 * 那两样都是 V2 的做法：那时生图是一次「点按钮、出图」的独立操作，过程日志里
 * 除了一句 route_to_specialist 没别的可看，所以拿一个占位框顶上去不损失什么。
 *
 * 现在生图是工作流里的一环（搭白盒、对镜头、截图、出图），而且工具自己会边跑边
 * 报「正在出图（1 张，参考图 1 张）」，过程日志上还有计时。那个占位框因此
 * 只剩两个作用：把用户唯一能看的信息挡住，以及每来一条新日志闪一下 ——
 * 它的显隐挂在 `status === 'typing'` 上，而那一位被好几条写日志的路径反复改写。
 */
const shouldShowAgentProcessLog = computed(() => props.agentProcess !== undefined)

// ==================== 过程 / 正文交替时间线 ====================
const timelineBlocks = shallowRef<AgentTimelineBlock[]>([])
/** 画在界面上的块：相邻的推理和工具调用并成了步骤组 */
const displayBlocks = shallowRef<AgentDisplayBlock[]>([])

watch(
  () => [props.agentProcess, props.thinking] as const,
  ([items, thinking]) => {
    timelineBlocks.value = reconcileAgentTimeline(timelineBlocks.value, items || [], thinking)
    displayBlocks.value = groupTimelineSteps(timelineBlocks.value, displayBlocks.value)
  },
  { immediate: true }
)

const timelineHasThinking = computed(() => hasTimelineThinking(props.agentProcess))

/**
 * 还在跑的那一段过程。
 *
 * 只有最后一段该转圈、该计时、该显示排队信息 —— 前面那些已经跑完了，
 * 给它们也挂上转圈动画等于告诉用户「这里还在动」。
 *
 * 末尾的插话要跳过：用户插一句话不打断执行，刚才那一步还在跑，
 * 转圈却停了的话看起来像是「我一说话它就卡住了」。
 */
const liveBlockKey = computed<string | null>(() => {
  if (props.status !== 'typing') return null
  for (let i = displayBlocks.value.length - 1; i >= 0; i--) {
    const block = displayBlocks.value[i]
    // 提问卡片和插话一样跳过：agent 这会儿正阻塞在「等你回答」上，它确实还在跑，
    // 转圈停掉会让人以为出问题了
    if (block.kind === 'steer' || block.kind === 'question') continue
    return block.kind === 'steps' ? block.key : null
  }
  return null
})

/**
 * 每段过程的计时起点。
 *
 * 第一段从用户发消息算起（用户关心的是「等了多久」），后面几段从这一段
 * 自己的第一条事件算起 —— 否则第三段会显示成包含前两段的总时长。
 */
function blockStartTime(block: AgentDisplayBlock): number | undefined {
  if (block.kind !== 'steps') return undefined
  if (displayBlocks.value[0]?.key === block.key) return props.startTime
  return undefined
}

// ==================== 整轮收起 ====================
const { runFold, runExpanded, visibleBlocks, toggleRunFold } = useRunFold({
  blocks: displayBlocks,
  done: () => props.status === 'done',
  items: () => props.agentProcess,
  startTime: () => props.startTime
})

function onToggleRunFold(): void {
  toggleRunFold()
  void nextTick(() => emit('resize'))
}

/**
 * 用户答完了一张提问卡片。
 *
 * sessionId 从条目里取，不从 props 传：这张卡片嵌在时间线的第三层，
 * 靠 props 层层往下传的话中间每一层都要为它加一个自己用不上的参数
 * （见 `shared/agentQuestion.ts` 的说明）。取不到就只能放弃 ——
 * 主进程那边会等到超时按取消处理，但至少不会把答案送错对话。
 */
function onQuestionAnswer(
  question: AgentQuestionItem,
  action: 'accept' | 'decline',
  answers?: string[]
): void {
  if (!question.sessionId) {
    console.warn('[AIBubble] 提问卡片没有 sessionId，无法回传答案:', question.toolCallId)
    return
  }
  answerAgentQuestion(question.sessionId, question.toolCallId, action, answers)
}

function onQuestionHold(question: AgentQuestionItem): void {
  if (question.sessionId) holdAgentQuestion(question.sessionId, question.toolCallId)
}

/**
 * 这条插话现在还撤得回来吗。
 *
 * 三个条件缺一不可：这一轮还在跑（跑完了就没有队可撤）、内核还没读进上下文、
 * 手上有主进程给的号。少判一条就会画出一个点了必然失败的按钮。
 */
function canCancelSteer(block: AgentTimelineSteerBlock): boolean {
  return props.status === 'typing' && !block.applied && !!block.steerId && !!block.sessionId
}

function steerStatusLabel(block: AgentTimelineSteerBlock): string {
  if (block.applied) return t('assistant.steer.applied')
  return props.status === 'typing' ? t('assistant.steer.pending') : t('assistant.steer.notApplied')
}

/**
 * 撤回一条还排着的插话。
 *
 * 撤不掉是常态而不是故障 —— 用户点下去的那一刻内核可能刚好把它读走了。
 * 那时要如实说一句「晚了一步」：什么都不说的话，用户看着按钮点下去毫无反应，
 * 只会再点几次。
 */
async function onCancelSteer(block: AgentTimelineSteerBlock): Promise<void> {
  if (!block.steerId || !block.sessionId) return
  if (await cancelUserSteer(block.sessionId, block.steerId)) return
  message.info(t('assistant.steer.cancelTooLate'))
}

const timelineText = computed(() => joinTimelineText(props.agentProcess || []))

const hasTimelineText = computed(() => timelineText.value.trim().length > 0)

/** 时间线之外多出来的正文（报错、「用户已停止」的追加、没有时间线的老消息） */
const trailingContent = computed(() =>
  shouldShowAgentProcessLog.value
    ? resolveTrailingContent(props.content, timelineText.value)
    : props.content
)

const showTrailingContent = computed(() => {
  const text = trailingContent.value
  // 正文已经在时间线里逐段显示过了，这里只补差额，没差额就别开一个空块
  if (shouldShowAgentProcessLog.value && hasTimelineText.value) return text.trim().length > 0
  // 时间线上已经有东西在转圈了，就不再挂一行「思考中...」占位字
  if (props.status === 'typing' && timelineBlocks.value.length > 0 && isTypingPlaceholder(text)) {
    return false
  }
  return !(props.status === 'typing' && !text.trim() && props.agentProcess !== undefined)
})

/**
 * 判断是否是占位符状态（普通对话模式）
 * 条件：status为typing，content还是占位符，且没有agentProcess
 */
const isThinkingPlaceholder = computed(() => {
  return (
    props.status === 'typing' &&
    isTypingPlaceholder(props.content) &&
    props.agentProcess === undefined
  )
})

/*
 * 手动朗读。念的和自动朗读是同一份 —— 最终答复那一段，过程里的解说不念
 * （`finalReplyText` 上写着为什么）。
 *
 * 回复落定后的**自动**朗读不在这里：那件事归应用级的 `autoReadAloud`，用户切走
 * 页面（助手页没 keepAlive）也照念不误。那个文件的头部写着为什么不能长在气泡上。
 */
const readAloud = useReadAloud(() => props.id)
const readableReply = computed(() =>
  finalReplyText(
    props.content,
    props.agentProcess,
    props.actionButtons?.some((button) => button.action === AGENT_RESUME_ACTION)
  )
)
/*
 * 这一条又开始重跑了（重试、续跑）：正在念的是上一版的内容，掐掉。
 *
 * 只认 done → typing 这一个方向。反方向那次翻转正是自动朗读开念的时刻，
 * 在这儿顺手 stop 一下就会把它当场掐死。
 */
watch(
  () => props.status,
  (status, previous) => {
    if (status === 'typing' && previous === 'done') readAloud.stop()
  }
)

const emit = defineEmits<{
  (e: 'retry', payload: { id: string; content: string }): void
  (e: 'stop', payload: { id: string }): void
  (e: 'suggest', payload: { id: string; text: string }): void
  (e: 'copy', payload: { id: string; content: string }): void
  (e: 'branch', payload: { id: string }): void
  (e: 'followups-ready', payload: { id: string }): void
  (e: 'resize'): void
  (e: 'open-location', folderKey: string, assetKey?: string): void
  (e: 'source-click', source: any): void
  (e: 'action', payload: { id: string; action: string; data?: Record<string, unknown> }): void
}>()

// 带默认值注入：没挂路由的宿主（测试、独立窗口）里不报「找不到 router」
const router = inject(routerKey, null)

/**
 * 派发按钮动作。
 *
 * `open-location` 已经有专门的事件通路（导航到资产目录），走它而不是再造一条；
 * 其余动作统一冒到 `action`，由页面决定怎么处理。
 */
function emitAction(button: MessageActionButton): void {
  if (button.action === 'open-location') {
    emit('open-location', String(button.data?.folderKey ?? ''), button.data?.assetKey as string)
    return
  }
  // Box Plan 的错误提示（管理订阅、去重新连接）在这里就地处理，
  // 不冒到页面：气泡放在哪个宿主里都能用，不用每个宿主各接一遍
  if (button.action === OPEN_MODEL_SETTINGS_ACTION) {
    void router?.push({ path: '/preferences', query: { tab: 'models' } })
    return
  }
  if (isCreatorPlanAction(button.action)) {
    void runCreatorPlanAction(button.action, () =>
      router?.push({ path: '/preferences', query: { tab: 'models' } })
    )
    return
  }
  emit('action', { id: props.id, action: button.action, data: button.data })
}

function isResumeAction(button: MessageActionButton): boolean {
  return button.action === AGENT_RESUME_ACTION
}

function resumeTitle(button: MessageActionButton): string {
  const title = button.data?.recoveryTitle
  return typeof title === 'string' && title.trim()
    ? title
    : t('assistant.agentMode.agentExecFailed')
}

function resumeReason(button: MessageActionButton): string {
  const reason = button.data?.recoveryReason
  return typeof reason === 'string' && reason.trim()
    ? reason
    : t('assistant.agentMode.resumeReasonUnknown')
}

function getSkillName(skill: { name: string; source?: 'project' | 'user' | 'builtin' }): string {
  if (skill.source !== 'builtin') return skill.name
  return skillDisplayName({ name: skill.name, description: '', source: 'builtin' }, te, t)
}

function getSkillSourceLabel(source?: 'project' | 'user' | 'builtin'): string {
  if (source === 'project') {
    return t('assistant.agentMode.projectSkill')
  }
  if (source === 'user') {
    return t('assistant.agentMode.userSkill')
  }

  return t('assistant.agentMode.builtinSkill')
}

// 复制成功状态
const isCopied = ref(false)
let copyTimeoutId: ReturnType<typeof setTimeout> | null = null

/**
 * 对话里那个能转着看的 3D 预览要显示谁。
 *
 * 生成的模型**必须**给人眼看：模型自己看不到网格（没有能进上下文的形式），
 * 拓扑、朝向、有没有穿模全靠用户判断，而一次生成要几十秒到几分钟、还扣额度。
 * 只留一行「已存进素材库 C:\...\战斧.glb」的话，用户得自己去翻文件夹。
 *
 * 两个来源都要看，理由见 `agentGeneratedMedia`：`toolResults` 只有 V2 时代的
 * 历史消息里还有值，V3 的完成事件不再回传整段 messages，那条路上它恒为空 ——
 * 这个预览器因此一次都没显示出来过。真正有值的是过程日志里的工具结果。
 *
 * 一轮里生成了几个就摆几个框，一个模型一个。以前是只把最后一个递给同一个预览器，
 * 用户只能看到最后那个。每个模型各挂各的实例，filePath 一辈子不变，就没这回事了。
 *
 * 每个预览器要占一个 WebGL 上下文、浏览器给的数量有限，所以除了最新的那个，
 * 其余默认收起（收起 = 卸载 loader = 把上下文还回去），标题栏还留着文件名。
 */
const musicTracks = computed(() =>
  collectGeneratedMusic({ toolResults: props.toolResults, agentProcess: props.agentProcess })
)

const modelPreviewPaths = computed<string[]>(() => {
  const { models } = collectGeneratedMediaFromAgentArtifacts({
    toolResults: props.toolResults,
    agentProcess: props.agentProcess
  })
  return models
})

const latestModel = computed(() => modelPreviewPaths.value[modelPreviewPaths.value.length - 1])

interface BlockArtifacts {
  music: GeneratedMusicTrack[]
  models: string[]
}

function processItemsOf(block: AgentDisplayBlock): AgentProcessItem[] {
  if (block.kind !== 'steps') return []
  return block.parts.flatMap((part) => (part.kind === 'process' ? part.items : []))
}

/** 每个步骤组里生成的音乐和模型：挂在那一组下面，而不是整条消息的最底下 */
const artifactsByBlock = computed(() => {
  const map = new Map<string, BlockArtifacts>()
  for (const block of displayBlocks.value) {
    const agentProcess = processItemsOf(block)
    if (agentProcess.length === 0) continue
    const music = collectGeneratedMusic({ agentProcess })
    const models = collectGeneratedMediaFromAgentArtifacts({ agentProcess }).models.filter((url) =>
      modelPreviewPaths.value.includes(url)
    )
    if (music.length || models.length) map.set(block.key, { music, models })
  }
  return map
})

/** 整轮收起时，藏起来的那几组产出的东西合到收起的那一行下面 */
const foldedArtifacts = computed<BlockArtifacts>(() => {
  const music: GeneratedMusicTrack[] = []
  const models: string[] = []
  if (runFold.value && !runExpanded.value) {
    for (const block of displayBlocks.value.slice(0, runFold.value.hiddenCount)) {
      const found = artifactsByBlock.value.get(block.key)
      if (!found) continue
      music.push(...found.music)
      models.push(...found.models)
    }
  }
  return { music, models }
})

/** 时间线上哪一段都对不上的（V2 老消息的 toolResults）只能挂在最后 */
const unplacedArtifacts = computed<BlockArtifacts>(() => {
  const placedMusic = new Set<string>()
  const placedModels = new Set<string>()
  if (shouldShowAgentProcessLog.value) {
    for (const found of artifactsByBlock.value.values()) {
      for (const track of found.music) placedMusic.add(track.path)
      for (const model of found.models) placedModels.add(model)
    }
  }
  return {
    music: musicTracks.value.filter((track) => !placedMusic.has(track.path)),
    models: modelPreviewPaths.value.filter((model) => !placedModels.has(model))
  }
})

/**
 * 从 toolResults 中提取资产搜索结果
 * 注意：使用最后一个资产搜索结果，以确保显示最新的搜索结果
 * 支持两种工具名称：
 * - 'asset-manager': Agent V1 使用的工具名
 * - 'search_assets': Agent V2 使用的工具名
 */
const assetSearchResult = computed<{ assets: any[]; totalCount: number } | null>(() => {
  if (!props.toolResults || props.toolResults.length === 0) {
    return null
  }

  // 资产搜索工具名称集合（兼容 V1 和 V2）
  const assetSearchToolNames = ['asset-manager', 'search_assets']

  // 从后往前查找，获取最后一个资产搜索结果
  let assetResult: ToolResult | undefined
  for (let i = props.toolResults.length - 1; i >= 0; i--) {
    if (assetSearchToolNames.includes(props.toolResults[i].toolName)) {
      assetResult = props.toolResults[i]
      break
    }
  }

  if (!assetResult || !assetResult.result) {
    return null
  }

  const result = assetResult.result
  // 检查是否是搜索操作且成功
  if (result.success && result.assets && Array.isArray(result.assets) && result.assets.length > 0) {
    return {
      assets: result.assets,
      totalCount: result.count || result.assets.length
    }
  }

  return null
})

/**
 * 从 toolResults 和 agentProcess 中提取导航结果
 * 用于渲染可交互的导航按钮
 */
const navigationResult = computed<{
  buttonText: string
  description: string
  target: {
    module: 'aigc' | 'asset' | 'notebook'
    tab?: 'image' | '3d'
    prompt?: string
    folderKey?: string
    assetKey?: string
    notebookId?: string
  }
} | null>(() => {
  // 1. 首先从 toolResults 查找
  if (props.toolResults && props.toolResults.length > 0) {
    for (const toolResult of props.toolResults) {
      const result = toolResult.result
      // 检查是否是导航结果（action === 'navigate'）
      if (result && result.action === 'navigate' && result.target) {
        console.log('[AIBubble] 从 toolResults 检测到导航结果:', result)
        return {
          buttonText: result.buttonText || '前往',
          description: result.description || '',
          target: result.target
        }
      }
    }
  }

  // 2. 然后从 agentProcess 查找 (route_to_specialist 返回的工具结果)
  if (props.agentProcess && props.agentProcess.length > 0) {
    for (const item of props.agentProcess) {
      if (item.type === 'tool-result' && item.data) {
        const { toolName, result } = item.data as { toolName?: string; result?: any }

        // 检查 route_to_specialist 工具返回的专家结果
        if (toolName === 'route_to_specialist' && result?.success && result?.data) {
          const specialistData = result.data
          const nestedToolResults = specialistData.toolResults as Array<any> | undefined

          if (Array.isArray(nestedToolResults)) {
            for (const nestedResult of nestedToolResults) {
              if (nestedResult && nestedResult.action === 'navigate' && nestedResult.target) {
                console.log(
                  '[AIBubble] 从 agentProcess (route_to_specialist) 检测到导航结果:',
                  nestedResult
                )
                return {
                  buttonText: nestedResult.buttonText || '前往',
                  description: nestedResult.description || '',
                  target: nestedResult.target
                }
              }
            }
          }
        }

        // 直接检查工具结果本身是否是导航结果
        if (result && result.action === 'navigate' && result.target) {
          console.log('[AIBubble] 从 agentProcess (直接工具) 检测到导航结果:', result)
          return {
            buttonText: result.buttonText || '前往',
            description: result.description || '',
            target: result.target
          }
        }
      }
    }
  }

  return null
})

/**
 * 处理资产点击事件
 * 传递完整的资产对象，包括 folderKey 和 assetKey
 */
function handleAssetClick(asset: any): void {
  // 如果有 folderKey，跳转到文件夹并选中资产
  if (asset.folderKey && asset.folderKey !== 'ALL') {
    emit('open-location', asset.folderKey, asset.assetKey)
  }
}

const showFollowUps = computed<boolean>(() => !!props.showFollowUps)
const planItems = computed(() => readLatestPlan(props.agentProcess))
const showPlan = computed(
  () =>
    planItems.value.length > 0 &&
    (props.status === 'typing' || planItems.value.some((item) => item.status !== 'completed'))
)
const wrapUp = computed(() => readWrapUp(props.agentProcess))
const toolsMode = computed<'hover' | 'always'>(() => props.toolsMode || 'always')

/**
 * 当跟进建议准备好并显示时，通知上层进行滚动处理。
 */
function notifyFollowupsReady(): void {
  if (props.status === 'done' && showFollowUps.value && wrapUp.value) {
    emit('followups-ready', { id: props.id })
  }
}

onMounted(async () => {
  await nextTick()
  notifyFollowupsReady()
})

watch([() => props.status, showFollowUps, wrapUp], () => {
  notifyFollowupsReady()
})

/**
 * 触发重试操作事件。
 */
function emitRetry(): void {
  emit('retry', { id: props.id, content: props.content })
}

/**
 * 触发复制事件。
 */
function emitCopy(): void {
  emit('copy', { id: props.id, content: props.content })

  // 设置复制成功状态
  isCopied.value = true

  // 清除之前的定时器
  if (copyTimeoutId) {
    clearTimeout(copyTimeoutId)
  }

  // 2秒后恢复为复制图标
  copyTimeoutId = setTimeout(() => {
    isCopied.value = false
    copyTimeoutId = null
  }, 2000)
}

/**
 * 触发分支事件。payload 里的 id 就是分支点：从这条回复分出一条新对话，
 * 它之后的消息不带过去（截在哪见 `chatBranch.ts` 的 `resolveBranchPoint`）。
 */
function emitBranch(): void {
  emit('branch', { id: props.id })
}

/**
 * 点击跟进建议。
 * @param text 建议文本
 */
function emitSuggest(text: string): void {
  emit('suggest', { id: props.id, text })
}

function emitSourceClick(source: any): void {
  emit('source-click', source)
}

// ==================== 本轮用时 ====================
const completionTime = computed(() => {
  const duration = props.responseMetadata?.durationMs
  const timestamp =
    props.completedAt ??
    (props.startTime !== undefined && duration !== undefined
      ? props.startTime + duration
      : undefined)
  if (timestamp === undefined) return
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return
  const day = date.toLocaleDateString(locale.value, { month: 'long', day: 'numeric' })
  const time = date.toLocaleTimeString(locale.value, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  return { iso: date.toISOString(), label: `${day} ${time}` }
})

const turnDurationLabel = computed(() => {
  const ms = props.responseMetadata?.durationMs
  return ms === undefined ? '' : formatDuration(ms)
})

// ==================== 本轮 token 用量 ====================
const tokenUsage = computed(() => {
  const usage = props.responseMetadata?.usage
  return hasTurnUsage(usage) ? usage : undefined
})

/** 图标行末尾那一小段。有价才带价 —— 自带模型（费用 0）不该显示「$0.00」 */
const tokenUsageLabel = computed(() => {
  const usage = tokenUsage.value
  if (!usage) return ''
  const total = formatTokenCount(usage.total)
  const cost = formatUsageCost(usage.cost)
  return cost
    ? t('assistant.tokenUsage.labelWithCost', { total, cost })
    : t('assistant.tokenUsage.label', { total })
})

/** 悬浮明细。缓存那两项为 0 时不列 —— 大多数厂商压根不报缓存 */
const tokenUsageRows = computed<Array<{ label: string; value: string }>>(() => {
  const usage = tokenUsage.value
  if (!usage) return []

  const rows = [
    { label: t('assistant.tokenUsage.input'), value: formatExactTokenCount(usage.input) },
    { label: t('assistant.tokenUsage.output'), value: formatExactTokenCount(usage.output) }
  ]
  if (usage.cacheRead > 0) {
    rows.push({
      label: t('assistant.tokenUsage.cacheRead'),
      value: formatExactTokenCount(usage.cacheRead)
    })
  }
  if (usage.cacheWrite > 0) {
    rows.push({
      label: t('assistant.tokenUsage.cacheWrite'),
      value: formatExactTokenCount(usage.cacheWrite)
    })
  }
  rows.push({ label: t('assistant.tokenUsage.total'), value: formatExactTokenCount(usage.total) })

  const cost = formatUsageCost(usage.cost)
  if (cost) rows.push({ label: t('assistant.tokenUsage.cost'), value: cost })

  return rows
})

// ==================== 本轮改动 ====================
/** 清单默认收起；标题保留摘要和不可回滚提醒，需要明细时再由用户展开 */
const changesExpanded = ref(false)

/** 展开了明细的行。收起是默认 —— 展开区是排查用的，不是日常要读的 */
const expandedGroups = ref(new Set<string>())

/**
 * 一行一个被动过的东西。
 *
 * 存进消息里的仍然是逐次调用的 `changes`（历史消息也是那个形状），
 * 聚合放在渲染这一侧做：老消息不用迁移，换了聚合规则也立刻对历史生效。
 */
const changeGroups = computed(() => groupChanges(props.responseMetadata?.changes ?? []))

/** 硬盘上的文件 —— 这些能打开、能定位、能复制路径 */
const fileGroups = computed(() => changeGroups.value.filter((group) => group.local))

const fileDiffs = computed(() => {
  const changes: FileChange[] = []
  for (const item of props.agentProcess ?? []) {
    if (item.type !== 'tool-result') continue
    // 失败的 task：result 是错误文本，子任务写下的清单在 changes 上
    let result = item.data?.changes ? { changes: item.data.changes } : item.data?.result
    if (typeof result === 'string') {
      try {
        result = JSON.parse(result)
      } catch {
        continue
      }
    }
    changes.push(...fileChangesInResult(result, item.data?.toolName, item.data?.isError === true))
  }
  return mergeFileChanges(changes)
})

function diffsForPath(path: string): FileChange[] {
  const key = (value: string): string => {
    const normalized = value.replace(/\\/g, '/')
    return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized
  }
  return fileDiffs.value.filter((change) => key(change.path) === key(path))
}

/**
 * 这批快照的「指纹」—— 内容真的变了才会变。
 *
 * `fileDiffs` 挂在 `props.agentProcess` 上，而那个数组在一次回答里**每来一段流
 * 就变一次**。下面那份计数要跑完整的 LCS（`fileDiff` 允许 n*m 到一百万，也就是
 * 一次四兆的 Uint32Array 加一百万次循环），直接写成 computed 的话，流式输出期间
 * 每收一批 token 就把每个改过的文件重算一遍 —— 全在主线程上，而算出来的东西
 * 只是文件名旁边那两个数字。
 *
 * 指纹只看路径和两端长度：这几样一样就说明还是那一批快照，没必要重算。
 */
const fileDiffSignature = computed(() =>
  fileDiffs.value.map((c) => `${c.path}:${c.before.length}:${c.after.length}`).join('|')
)

function computeReviewGroups(): ((typeof fileGroups.value)[number] & {
  directory: string
  diffs: FileChange[]
  added: number
  removed: number
})[] {
  return fileGroups.value.map((group) => {
    const diffs = diffsForPath(group.target)
    // 一趟数完，不为 add / remove 各把整份 diff 再走一遍
    let added = 0
    let removed = 0
    for (const change of diffs) {
      for (const row of fileDiff(change.before, change.after)) {
        if (row.kind === 'add') added++
        else if (row.kind === 'remove') removed++
      }
    }
    const normalized = group.target.replace(/\\/g, '/')
    return {
      ...group,
      directory: normalized.slice(0, normalized.lastIndexOf('/') + 1),
      diffs,
      added,
      removed
    }
  })
}

const fileReviewGroups = shallowRef<ReturnType<typeof computeReviewGroups>>([])

watch([fileGroups, fileDiffSignature], () => (fileReviewGroups.value = computeReviewGroups()), {
  immediate: true
})
const openFileReview = useFileReview()

/**
 * 编辑器里的操作（运行游戏、打开场景、选中节点）单独成区。
 *
 * 它们不改工程里的文件，混进「资源」那一区会读成「这个场景被改了」；
 * 但它们动了用户眼前的编辑器，得让他知道是谁干的。一行一个操作，
 * 同一个操作对同一个场景重复做才合并计数，见 `changeSummary.ts` 的 `isEditorAction`。
 *
 * **本地命令行不在这里**：它记进台账（「用量」页照常统计），但不上面板，
 * 见 `changeSummary.ts` 的 `PANEL_HIDDEN_TOOLS`。
 */
function isEditorGroup(group: ChangeGroup): boolean {
  return isEditorAction(group.steps[0]?.toolName ?? '')
}

const editorGroups = computed(() =>
  changeGroups.value.filter((group) => !group.local && isEditorGroup(group))
)

/** 工程里的资源（`res://`，生成的、导入的）和素材库、笔记、美术风格这些没有磁盘绝对路径的改动 */
const resourceGroups = computed(() =>
  changeGroups.value.filter((group) => !group.local && !isEditorGroup(group))
)

const { menuItems: filePathMenuItems, runFilePathAction } = useFilePathMenu({ includeOpen: false })

/**
 * 全是文件时按图里的说法写「N 个文件已更改」，混着资源或编辑器操作就退回总数。
 *
 * 这个数现在是**东西的个数**，不是工具调用次数 —— 一个脚本写一次改七次是 1，不是 8。
 * 前者是用户工程里的事实，后者是 agent 的施工步数，只有前者值得放进标题。
 */
const changesTitle = computed(() =>
  resourceGroups.value.length === 0 && editorGroups.value.length === 0
    ? t('assistant.changes.fileCount', { count: fileGroups.value.length })
    : t('assistant.changes.title', { count: changeGroups.value.length })
)

/** 有几步是撤不回去的（网页交互、覆盖导入这类），单独提示 */
const irreversibleCount = computed(() =>
  changeGroups.value.reduce((sum, group) => sum + group.irreversibleCount, 0)
)

/** 整组都没生效才算「未生效」—— 二十步里错一步不该把整行划掉 */
function isAllFailed(group: ChangeGroup): boolean {
  return group.failedCount > 0 && group.failedCount === group.stepCount
}

/** 失败标记：全挂了说「未生效」，挂了一部分要说清是几步 */
function failureTag(group: ChangeGroup): string {
  if (group.failedCount === 0) return ''
  if (isAllFailed(group)) return t('assistant.changes.failed')
  return t('assistant.changes.partialFailed', { count: group.failedCount })
}

/** 行上显示的名字：路径的最后一段；没有路径的（美术风格这类）退回那一步做了什么 */
function groupName(group: ChangeGroup): string {
  return group.target ? basenameOf(group.target) : changeLabel(group.steps[0])
}

/**
 * 这一行要不要标「新建 / 删除」。
 *
 * **「修改」不标。** 这个面板叫「本轮改动」，里面每一行本来就是改动，
 * 再给每行挂一个「修改」等于把标题重复 N 遍 —— 用户刚让 agent 改的脚本，
 * 标一个「修改」告诉不了他任何新东西。留下的两个标签因此才有意义：
 * 看见「新建」就是工程里多了个东西，看见「删除」就是少了个。
 *
 * 另外两种情况也不标，因为这行没指着一个具体的东西：
 * - 取不到目标的（美术风格、编辑器操作）—— 说不清是「谁」被新建了；
 * - 经 MCP 工具做的 —— 那里的 target 是从别人的参数里猜出来的，未必是个文件。
 */
function showAction(group: ChangeGroup): boolean {
  return group.action !== 'modified' && group.target !== '' && !isMcpChange(group.steps[0])
}

/**
 * 展开能不能多说出点东西。
 *
 * 有目标的行一定能（行上只有资产名，展开才知道对它做了什么）；没目标的行
 * 名字就是那一步本身，只调用过一次的话展开还是同一行字，那就别给箭头。
 */
function isExpandable(group: ChangeGroup): boolean {
  return group.target !== '' || group.steps.length > 1 || group.steps[0].count > 1
}

function toggleGroup(key: string): void {
  if (expandedGroups.value.has(key)) expandedGroups.value.delete(key)
  else expandedGroups.value.add(key)
}

// ==================== 审查本轮改动 ====================

/**
 * 能送去审查的目标。
 *
 * 有它才显示审查入口：全是本地文件、或者全是取不到路径的万能调用时，
 * 引擎那边一个问题都答不上来，给个按钮只会让人白点一次。
 */
const reviewTargets = computed(() => reviewTargetsFrom(changeGroups.value))

const reviewing = ref(false)
const reviewFindings = ref<AgentReviewFinding[]>([])
const reviewSummary = ref('')
/** 结论那句话的颜色：查出问题是红的，没查出问题是绿的，没查全是黄的 */
const reviewSummaryTone = ref<'ok' | 'warn' | 'bad'>('ok')
/** 自证请求发出去了没有。发过就在结论后面挂一句「回复在下面」 */
const selfCheckSent = ref(false)
/** 上一次手动审查是不是卡在「引擎没连上」 */
const engineOffline = ref(false)
/** 正在替用户打开工程、等它连上 */
const openingProject = ref(false)
/** 「交给 AI 修」点过没有。点过就收起按钮，回复在下面 */
const fixSent = ref(false)

/** 查出了「坏了」级别的问题才给修的入口 —— 未保存、命名不需要 AI 动手 */
const hasReviewErrors = computed(() =>
  reviewFindings.value.some((finding) => finding.severity === 'error')
)

/**
 * 问一遍引擎事实：在不在、落盘没有、编译过不过、引用断没断。不经过模型。
 *
 * `auto` 是这一轮刚结束时自动跑的那次，它**不出声地失败**：引擎没连、调用报错，
 * 都什么也不显示 —— 用户没要求过这次检查，为它冒一句黄字只是噪音。
 * 用户手动点的那次照旧把每种情况说清楚。
 *
 * 返回实际查了几个资产；引擎那一半没跑成时返回 null。
 */
async function checkEngine(auto: boolean): Promise<number | null> {
  reviewing.value = true
  if (!auto) {
    reviewFindings.value = []
    reviewSummary.value = ''
    selfCheckSent.value = false
  }
  fixSent.value = false
  engineOffline.value = false

  try {
    const result = await agentV3API.reviewChanges(reviewTargets.value)

    if (!result?.engineChecked) {
      if (auto) return null
      // 引擎没连上时**必须**说出来：这时候「没查出问题」只代表命名没问题，
      // 而落盘、编译、断引用这些真正会咬人的检查一项都没跑。
      reviewFindings.value = result?.findings ?? []
      engineOffline.value = true
      reviewSummaryTone.value = 'warn'
      reviewSummary.value = t('assistant.review.engineOffline')
      return null
    }

    reviewFindings.value = result.findings ?? []
    if (reviewFindings.value.length === 0) {
      reviewSummaryTone.value = 'ok'
      reviewSummary.value = t('assistant.review.clean', { count: result.checked })
    } else {
      reviewSummaryTone.value = hasReviewErrors.value ? 'bad' : 'warn'
      reviewSummary.value = t('assistant.review.found', { count: reviewFindings.value.length })
    }
    return result.checked
  } catch (error) {
    if (!auto) {
      reviewSummaryTone.value = 'bad'
      reviewSummary.value = error instanceof Error ? error.message : t('assistant.review.failed')
    }
    return null
  } finally {
    reviewing.value = false
  }
}

/**
 * 用户点按钮：重新查一遍引擎，紧接着让模型自证。
 *
 * 机器的结论只留在这条气泡上，不写进消息 —— 引擎状态是**此刻**的事实，
 * 存进历史的话下次打开这条对话，会看到一份早就过期的「已保存」。
 * 模型的自证反过来是要留下的，它作为一条正常的对话消息发出去。
 */
async function runReview(): Promise<void> {
  if (reviewing.value) return
  cancelAutoReview()

  const checked = await checkEngine(false)
  // 工程没开就替用户打开，连上后从头再审一遍
  if (checked === null && engineOffline.value && (await openProjectForReview())) {
    return runReview()
  }
  // 引擎没连时**不发自证**：未连接引擎时内核根本不注册 ue.* 只读工具
  // （见 createAgent.ts 的 resolveTools），要它「用工具重新查一遍」只能换回
  // 一段凭记忆编的话 —— 而凭记忆正是自证要禁掉的东西。
  //
  // 机器查干净了也照样要它自证 —— 那正是自证最有用的时候：
  // 所有事实都对，但东西不是用户要的
  if (checked !== null) requestSelfCheck(checked)
}

// ==================== 引擎没连上：替用户打开工程 ====================

const sessionProject = inject(SESSION_PROJECT_KEY, null)
const connectedProjects = useConnectedProjects()
/** 气泡卸载时停止等编辑器 */
const openProjectAbort = new AbortController()
onBeforeUnmount(() => openProjectAbort.abort())

/** UE 冷启动加编译着色器，十分钟不算离谱；编辑器本来开着的话两分钟就够分清连不连得上 */
const EDITOR_WAIT_MS = 10 * 60 * 1000
const RUNNING_EDITOR_WAIT_MS = 2 * 60 * 1000

function waitForSessionProject(waitMs: number): Promise<boolean> {
  const project = sessionProject?.value
  const reachable = (): boolean => isSessionProjectConnected(project, connectedProjects.value ?? [])
  return new Promise((resolve) => {
    if (reachable()) return resolve(true)
    const signal = openProjectAbort.signal
    const finish = (ok: boolean): void => {
      clearTimeout(timer)
      stop()
      signal.removeEventListener('abort', onAbort)
      resolve(ok)
    }
    const onAbort = (): void => finish(false)
    const timer = setTimeout(() => finish(false), waitMs)
    const stop = watch(connectedProjects, () => {
      if (reachable()) finish(true)
    })
    signal.addEventListener('abort', onAbort)
  })
}

/**
 * 引擎没连上时问一句要不要打开这条对话的工程；用户同意就打开并等它连上。
 *
 * 不知道该开哪个工程（对话没绑工程、库里没有 .uproject）、或者工程其实连着
 * （那是引擎那边跑失败了，再开一个也没用）时不问，照旧显示「只做了命名检查」。
 * 返回 true 表示工程已经连上，可以重新审查。
 */
async function openProjectForReview(): Promise<boolean> {
  const project = sessionProject?.value
  if (!project || isSessionProjectConnected(project, connectedProjects.value ?? [])) return false

  const rows = await window.api.database.project
    .getAll()
    .then((res) => (res?.success ? res.data || [] : []))
    .catch(() => [])
  const projectFile = findSessionProjectFile(project, rows)
  if (!projectFile) return false

  const offlineSummary = reviewSummary.value
  reviewSummary.value = ''
  const confirmed = await new Promise<boolean>((resolve) =>
    confirmDialog({
      title: t('assistant.review.openProjectTitle'),
      content: t('assistant.review.openProjectContent', { name: project.projectName }),
      okText: t('assistant.review.openProjectOk'),
      cancelText: t('assistant.review.openProjectCancel'),
      onOk: () => resolve(true),
      onCancel: () => resolve(false)
    })
  )
  if (!confirmed) {
    reviewSummary.value = offlineSummary
    return false
  }

  openingProject.value = true
  reviewSummaryTone.value = 'warn'
  reviewSummary.value = t('assistant.review.openingProject', { name: project.projectName })
  try {
    // forImport：编辑器已经开着就复用，且不藏主界面 —— 用户正等着审查结果
    const res = (await window.api.invoke('shell:openProject', projectFile, {
      forImport: true
    })) as {
      success?: boolean
      error?: string
      pluginFailure?: string
      alreadyRunning?: boolean
    } | null
    if (!res?.success) {
      reviewSummary.value = t('assistant.review.openProjectFailed', { error: res?.error || '' })
      return false
    }
    // 插件没装上，这个工程永远连不上盒子，干等没有意义
    if (res.pluginFailure) {
      reviewSummary.value = t('assistant.review.pluginNotInstalled', { error: res.pluginFailure })
      return false
    }
    const connected = await waitForSessionProject(
      res.alreadyRunning ? RUNNING_EDITOR_WAIT_MS : EDITOR_WAIT_MS
    )
    if (!connected && !openProjectAbort.signal.aborted) {
      reviewSummary.value = t('assistant.review.editorWaitTimeout')
    }
    return connected
  } finally {
    openingProject.value = false
  }
}

// ==================== 一轮结束时自动体检 ====================

/**
 * 这一轮刚结束时，静默跑一次引擎体检（只有机器那一半）。
 *
 * AI 说「改好了」的那一刻，正是用户最不会再去点一个按钮的时候；而没存盘、
 * 编译挂了、引用断了这几样，用户自己要等关编辑器或者打包才撞上。体检不调
 * 模型、不花 token，所以默认就跑。让模型自证仍然要用户自己点 —— 「是不是
 * 我要的」只有人试过才知道。
 *
 * 只认**亲眼看着** typing → done 的那一下：翻历史对话时气泡一挂上来就是
 * done，不能每打开一次旧对话就去编辑器里跑一遍。延迟一小会再确认一次，是因为
 * `status` 会被好几条写日志的路径来回改写（见 shouldShowAgentProcessLog 的注释），
 * 一闪而过的 done 不算结束。
 */
const AUTO_REVIEW_DELAY_MS = 800
let autoReviewTimer: ReturnType<typeof setTimeout> | null = null

function cancelAutoReview(): void {
  if (autoReviewTimer) clearTimeout(autoReviewTimer)
  autoReviewTimer = null
}

watch(
  () => props.status,
  (status, previous) => {
    cancelAutoReview()
    if (previous !== 'typing' || status !== 'done') return

    autoReviewTimer = setTimeout(() => {
      autoReviewTimer = null
      if (props.status !== 'done' || reviewing.value) return
      if (!shouldAutoReview(reviewTargets.value)) return
      void checkEngine(true)
    }, AUTO_REVIEW_DELAY_MS)
  }
)

onBeforeUnmount(cancelAutoReview)

/**
 * 交给 AI 修：把 error 级的结论连同引擎原文作为一条用户消息发出去。
 *
 * 体检结论不进对话历史，用户直接说「修一下」的话模型根本不知道引擎报了什么，
 * 所以这一步要替他把原文带过去。
 */
function requestFix(): void {
  fixSent.value = true
  emit('action', {
    id: props.id,
    action: REVIEW_FIX_ACTION,
    // 响应式代理过不了 IPC/结构化克隆那道坎，深拷成普通对象再往上冒
    data: { findings: JSON.parse(JSON.stringify(reviewFindings.value)) }
  })
}

/** 一条结论的说法。`detail` 是引擎给的具体内容（断掉的引用、建议的前缀、编译报错原文） */
function findingText(finding: AgentReviewFinding): string {
  return reviewFindingText(finding, t)
}

/**
 * 让它自证 —— 审查的后半程，由 `runReview` 自己接着调，不是一个独立入口。
 *
 * 把机器的结论摆到模型面前，要它用只读工具重新核实一遍，并回答机器答不了的
 * 那一半：「这是不是我要的东西」。规矩写在 `composables/selfCheck.ts`。
 *
 * 气泡只负责把数据冒上去：拼话要用户最初那句要求，而那在页面手上（整段消息列表），
 * 这里只看得见自己这一条。
 */
function requestSelfCheck(checked: number): void {
  selfCheckSent.value = true

  emit('action', {
    id: props.id,
    action: SELF_CHECK_ACTION,
    data: {
      // 响应式代理过不了 IPC/结构化克隆那道坎，深拷成普通对象再往上冒
      findings: JSON.parse(JSON.stringify(reviewFindings.value)),
      checked,
      engineChecked: true
    }
  })
}

/** 正在打开的那一行，防止连点 —— 要等编辑器那边回话，不是瞬时的 */
const openingAsset = ref('')

/**
 * 这一行能不能在编辑器里打开：得是工程内的 `res://` 路径。
 * 素材库资产、笔记、美术风格这些行在编辑器里没有对应的东西。
 */
function canOpenInEditor(group: ChangeGroup): boolean {
  return isResPath(group.target)
}

async function openInEditor(group: ChangeGroup): Promise<void> {
  openingAsset.value = group.key
  try {
    const result = await agentV3API.openAsset(group.target)
    if (!result?.success) {
      message.warning(result?.error || t('assistant.changes.openFailed'))
    }
  } catch (error) {
    message.warning(error instanceof Error ? error.message : t('assistant.changes.openFailed'))
  } finally {
    openingAsset.value = ''
  }
}

/**
 * 命令原文可能多行也可能很长：行上只放第一行的前 80 字，
 * 完整原文挂在 title 里，鼠标停上去能看全。
 */
function displayDetail(detail: string | undefined): string {
  const firstLine = String(detail ?? '')
    .split('\n')[0]
    .trim()
  return firstLine.length > 80 ? `${firstLine.slice(0, 80)}…` : firstLine
}

/**
 * 行上直接显示的差异信息（套用的风格预设、新的风格描述）。
 *
 * 只在这一行确实只做了一件事时才放上去。改了好几次的东西，挑哪一步的
 * detail 放到行上都是以偏概全，那种情况仍旧展开了看。
 */
function rowDetail(group: ChangeGroup): string {
  if (group.steps.length !== 1 || group.steps[0].count !== 1) return ''
  return displayDetail(group.steps[0].detail)
}

/**
 * 一条改动显示成什么。
 *
 * 原来直接印工具名，于是清单长这样：
 *
 *   gen_sprite  未生效
 *   edit_local_file
 *   editor_open_scene
 *
 * **对用户完全没有意义** —— 他不知道这些函数名各自干了什么。这个面板的存在意义是
 * 「让我知道刚才我的工程被改了什么」，印工具名回答不了这个问题。
 *
 * 有中文文案就用中文；没有就退回工具名（新增工具忘配文案时退化成今天的
 * 样子，而不是显示 undefined）。MCP 来的另走一套说法，见 isMcpChange。
 */
function changeLabel(change: { toolName: string; detail?: string }): string {
  if (isMcpChange(change)) return t('assistant.changes.tools.mcpEngineToolset')

  const key = changeLabelKey(change.toolName)
  const label = t(key)
  // vue-i18n 查不到 key 时原样回 key 本身
  return label === key ? change.toolName : label
}

function toggleChanges(): void {
  changesExpanded.value = !changesExpanded.value
}
</script>

<style scoped lang="less">
.ai-bubble {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  max-width: 100%;
  color: var(--color-text-primary);
}

.content {
  width: 100%;
  font-size: 14px;
  line-height: 1.6;
  user-select: text !important;
  -webkit-user-select: text !important;
  -moz-user-select: text !important;
  -ms-user-select: text !important;
}

// 确保内容区域内的所有元素都可以选择
.content * {
  user-select: text !important;
  -webkit-user-select: text !important;
  -moz-user-select: text !important;
  -ms-user-select: text !important;
}

// 交替时间线里的正文段：和上下两侧的过程框留出一点距离，
// 免得读起来像是过程框自己的一部分
// 模型说的话：正常字重、行距放松一点，字色比纯白收半档 ——
// 深色底上纯白的中文看着像加粗，一屏下来很压人。
// 只管 .content 的直接子级：步骤组里展开的推理也是 Markdown，它有自己的灰
.content > :deep(.markdown-body) {
  color: color-mix(in srgb, var(--color-text-primary) 88%, var(--color-bg-page));
  line-height: var(--line-height-relaxed);
}

// 交替时间线里的正文段：和下面那行步骤摘要拉开一点
.content > :deep(.timeline-text) {
  display: block;
  margin-bottom: var(--space-2);
}

// 时间线里的插话：靠右显示成用户气泡，底下一行小字说它到底生效没有
.timeline-steer {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--space-1);
  margin-bottom: 10px;
}

.timeline-steer-bubble {
  max-width: 72%;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-lg);
  background: var(--color-bg-surface-hover);
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
  white-space: pre-wrap;
  word-break: break-word;
}

// 缩略图跟着气泡右对齐，尺寸压到刚够认出画的是什么 —— 它是佐证，不是主角
.timeline-steer-images {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--space-1);
  max-width: 72%;
}

.timeline-steer-files {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--space-1);
  max-width: 72%;
}

.timeline-steer-image {
  width: 72px;
  height: 72px;
  object-fit: cover;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border-subtle);
}

.timeline-steer-status {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);

  &.applied {
    color: var(--color-success-text);
  }
}

// 撤回按钮平时是灰的，鼠标扫过整条才亮起来 —— 它不该抢「排队中」这行字的注意力
.timeline-steer-cancel {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  line-height: 1;
  cursor: pointer;
  opacity: 0.6;
  transition:
    opacity 0.15s ease,
    color 0.15s ease;

  &:hover {
    opacity: 1;
    color: var(--color-danger-text);
  }
}

.timeline-steer:hover .timeline-steer-cancel {
  opacity: 1;
}

// 3D模型预览样式
.response-metadata {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}

.response-metadata-label {
  font-size: 12px;
  color: var(--color-text-muted);
}

.response-metadata-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.response-metadata-chip {
  display: inline-flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid var(--color-border-subtle);
  border-radius: 10px;
  background: var(--color-bg-surface);
  font-size: 12px;
  line-height: 1.4;
  max-width: 100%;
}

.response-metadata-chip-header {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.response-metadata-chip-source {
  color: var(--color-accent-text);
  font-weight: 600;
}

.response-metadata-chip-name {
  color: var(--color-text-primary);
}

.response-metadata-chip-path {
  color: var(--color-text-muted);
  font-size: 11px;
  word-break: break-all;
}

// 资产列表样式
.asset-list {
  margin-top: 12px;
  margin-bottom: 12px;
}

.tools {
  padding-left: 3px;
  display: inline-flex;
  align-items: center;
  gap: 18px;
  color: var(--color-text-primary);
}

.tool-button {
  padding: 0;
  min-width: 0;
  height: auto;
  line-height: 1;
}

.read-aloud-active {
  color: var(--color-text-primary);
}

.tool {
  font-size: 14px;
  cursor: pointer;
}

.token-usage {
  font-size: var(--font-size-xs);
  // 比左边那排图标再淡一档：它是参考信息，不该和「复制 / 重试」抢注意力。
  // 用 muted 而不是同文件里那几处 tertiary —— 后者主题里压根没定义，取不到值。
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: default;
}

.token-usage-tip {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 160px;
}

.token-usage-tip-title {
  font-weight: 600;
}

.token-usage-tip-row {
  display: flex;
  justify-content: space-between;
  gap: var(--space-3);
  font-variant-numeric: tabular-nums;
}

.token-usage-tip-hint {
  margin-top: var(--space-1);
  opacity: 0.7;
}

.action-buttons {
  margin-top: var(--space-3);
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.resume-action {
  width: 100%;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--color-accent-border);
  border-radius: var(--radius-lg);
  background: var(--color-accent-bg);
  color: var(--color-text-primary);
}

.resume-action-icon {
  flex: none;
  width: var(--space-10);
  height: var(--space-10);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-full);
  background: var(--color-warning-solid);
  color: var(--color-warning-on-solid);
  font-size: var(--font-size-lg);
}

.resume-action-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.resume-action-title {
  font-size: var(--font-size-md);
  font-weight: 600;
}

.resume-action-reason {
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
  line-height: 1.5;
}

.resume-action-cta {
  flex: none;
  height: 28px;
}

.follow-ups {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.wrap-up-ask {
  font-size: var(--font-size-sm);
  font-weight: 600;
  color: var(--color-text-primary);
}

/* wrap_up 的第一个按钮是 agent 推荐的那个，压一档实色，和其余的分开 */
.chip.is-primary {
  background: var(--color-text-primary) !important;
  color: var(--color-bg-page);

  &:hover {
    background: var(--color-text-primary) !important;
    opacity: 0.9;
  }
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: auto;
  height: 38px;
  border-radius: 16px !important;
  border: 0;
  background: var(--color-bg-surface-hover) !important;
  color: var(--color-text-primary);

  &:hover {
    background: var(--color-bg-surface-hover) !important;
  }
}

.tools.hover-done > :not(.completion-time) {
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s ease;
}

.ai-bubble:hover .tools.hover-done > :not(.completion-time),
.ai-bubble:focus-within .tools.hover-done > :not(.completion-time) {
  opacity: 1;
  pointer-events: auto;
}

.response-changes {
  margin-top: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-surface);
}

/* 标题行：左边是展开开关，右边是「审查」。审查不进收起区，见模板里的注释 */
.response-changes-top {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  /* 审查摘要可能是一整句（「没有连接的虚幻引擎项目」），宁可折行也别挤标题 */
  flex-wrap: wrap;
}

.response-changes-header {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: 1 1 auto;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-secondary);
  font-family: inherit;
  font-size: var(--font-size-sm);
  cursor: pointer;
}

.response-changes-caret {
  font-size: 10px;
  transition: transform 0.2s ease;
}

.response-changes-caret.collapsed {
  transform: rotate(-90deg);
}

.response-changes-warn {
  margin-left: auto;
  color: var(--color-warning-text);
}

.response-file-list {
  margin: var(--space-2) 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
}

.response-file-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  padding: var(--space-1) 0;
  font-size: var(--font-size-sm);
}

.response-file-item.failed {
  opacity: 0.55;
}

.response-file-review {
  flex: 1;
  min-width: 0;
  text-align: left;
}

.response-file-review :deep(.app-button__label) {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-width: 0;
}

.response-file-path {
  display: flex;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.response-file-diff-missing {
  flex-basis: 100%;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.response-file-name {
  flex: none;
  color: var(--color-text-primary);
  font-weight: 600;
}

.response-file-dir {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--color-text-muted);
}

.response-file-counts {
  display: inline-flex;
  flex: none;
  gap: var(--space-2);
  white-space: nowrap;
  font-size: var(--font-size-xs);

  .added {
    color: var(--color-success-text);
  }
  .removed {
    color: var(--color-danger-text);
  }
}

.response-changes-open {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-secondary);
  font-family: inherit;
  font-size: var(--font-size-xs);
  cursor: pointer;
  transition: all 0.2s ease;

  &:hover {
    color: var(--color-text-primary);
    border-color: var(--color-text-muted);
  }

  /* 打开要跑一段引擎 Python，不是瞬时的 —— 期间置灰，避免连点开出一排窗口 */
  &:disabled {
    color: var(--color-text-disabled);
    cursor: default;
  }
}

/* 没有路径可显示的行里没有会伸缩的元素，靠它把按钮顶到右边缘对齐 */
.response-changes-open {
  margin-left: auto;
}

.response-file-open-caret {
  font-size: 9px;
}

.response-changes-engine {
  margin-top: var(--space-2);
}

.response-changes-subtitle {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.response-changes-list {
  margin: var(--space-2) 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.response-changes-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  padding: var(--space-1) 0;
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}

.response-changes-item.failed {
  color: var(--color-text-muted);
}

.response-changes-toggle {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

/* 没有箭头的行也要跟有箭头的对齐，否则清单左边缘是锯齿状的 */
.response-changes-toggle-placeholder {
  flex: none;
  width: 10px;
}

/* 类型标签：材质 / 蓝图 / 关卡。窄且安静，让名字当主角 */
.response-changes-kind {
  flex: none;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.response-changes-name {
  flex: none;
  max-width: 45%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--color-text-primary);
  font-weight: 500;
}

/* 路径只是定位用的辅助信息，让它先被挤掉 */
.response-changes-target {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

/*
 * 命令原文。等宽字体让人一眼认出「这是可以在终端里对得上号的东西」；
 * 行上只放一行，完整原文（含多行命令）挂在 title 里
 */
.response-changes-cmd {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--color-text-secondary);
  font-family: var(--font-mono);
  font-size: var(--font-size-xs);
}

/* 展开区：这个资产上到底做了哪几件事，同名的合并计数 */
.response-changes-steps {
  margin: 0 0 var(--space-1) var(--space-4);
  padding: 0 0 0 var(--space-2);
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-left: 1px solid var(--color-border);
}

.response-changes-step {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
}

.response-changes-repeat {
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.response-changes-tag {
  flex: none;
  padding: 0 var(--space-1);
  border-radius: var(--radius-xs);
  font-size: var(--font-size-xs);
  line-height: 16px;
}

.response-changes-tag.warn {
  color: var(--color-warning-text);
  background: var(--color-warning-bg);
}

.response-changes-tag.failed {
  color: var(--color-text-muted);
  background: var(--color-bg-surface-hover);
}

/* 净结果。新建是好消息、删除要显眼、修改最常见所以最安静 */
.response-changes-tag.action-created {
  color: var(--color-success-text);
  background: var(--color-success-bg);
}

.response-changes-tag.action-deleted {
  color: var(--color-danger-text);
  background: var(--color-danger-bg);
}

.response-changes-tag.action-modified {
  color: var(--color-text-secondary);
  background: var(--color-bg-surface-hover);
}

/* ==================== 审查 ==================== */

/* 审查条现在是标题行右端的一块，不再是明细下面的一栏，所以没有上边框 */
.response-review {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  margin-left: auto;
}

.response-review-run {
  flex: none;
  padding: 2px 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-secondary);
  font-family: inherit;
  font-size: var(--font-size-xs);
  cursor: pointer;
  transition: all 0.2s ease;

  &:hover:not(:disabled) {
    color: var(--color-text-primary);
    border-color: var(--color-text-muted);
  }

  /* 引擎那边要 load 一遍资产再遍历依赖，不是瞬时的 */
  &:disabled {
    color: var(--color-text-disabled);
    cursor: default;
  }
}

/* 自证的去向提示 —— 它不是按钮，是一句「回复在下面」 */
.response-review-selfcheck {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.response-review-summary {
  font-size: var(--font-size-xs);
  color: var(--color-text-secondary);

  &.ok {
    color: var(--color-success-text);
  }

  &.warn {
    color: var(--color-warning-text);
  }

  &.bad {
    color: var(--color-danger-text);
  }
}

.response-review-list {
  margin: var(--space-2) 0 0;
  padding: 0;
  list-style: none;
}

.response-review-item {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  padding: 2px 0;
  font-size: var(--font-size-xs);
  color: var(--color-text-secondary);
}

/* 严重程度只用一个小圆点表示 —— 三行不同底色的横条会把整个面板变成红绿灯 */
.response-review-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-text-muted);
}

.response-review-item.severity-error .response-review-dot {
  background: var(--color-danger-text);
}

.response-review-item.severity-warning .response-review-dot {
  background: var(--color-warning-text);
}

.response-review-name {
  flex: none;
  color: var(--color-text-primary);
}

.response-review-text {
  min-width: 0;
  word-break: break-word;
  /* 编译报错的引擎原文一条一行 */
  white-space: pre-line;
}
</style>
