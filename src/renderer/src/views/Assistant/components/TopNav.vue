<template>
  <div class="top-nav" :class="{ 'with-activity': showActivityToggle }">
    <!-- 左侧标题区域：仅在知识库模式下显示 -->
    <div v-if="notebookMode" class="left">
      <span class="notebook-title">{{ t('notebook.detail.chatWithKnowledge') }}</span>
    </div>
    <div class="right">
      <!-- 这条对话的工程能直接运行：改完一句话点一下就玩到新版本 -->
      <PlayGameButton :chat-sid="chatSid" />
      <!-- 面板收起时，开关上的点提醒用户上下文接近自动压缩线。 -->
      <button
        v-if="showActivityToggle"
        type="button"
        class="panel-toggle"
        :class="{ on: activityOpen }"
        :aria-label="t('activityPanel.toggle')"
        :aria-pressed="activityOpen"
        :title="t('activityPanel.toggle')"
        @click="toggleActivity"
      >
        <PhListChecks class="toggle-icon" aria-hidden="true" />
        <span v-if="!activityOpen && contextHigh" class="toggle-dot" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhListChecks } from '@phosphor-icons/vue'
import PlayGameButton from './PlayGameButton.vue'
import { useContextUsage } from '../composables/useContextUsage'
import { useActivityPanel } from '../composables/useActivityPanel'

/**
 * TopNav 组件属性
 * @prop notebookMode - 是否为知识库模式，为 true 时左侧显示"与知识库对话"标题
 */
const props = defineProps<{
  notebookMode?: boolean
  /** 当前对话 ID：运行按钮据此找这条对话的工程 */
  chatSid?: string
  /** 对话还没建出来时的待定工程归属（侧边栏在工程标题上点「+」新建的对话） */
  pendingProjectName?: string
  /** 只有对话页有活动面板；欢迎页没有可显示的状态 */
  showActivityToggle?: boolean
}>()

const { t } = useI18n()
const { high: contextHigh } = useContextUsage(toRef(props, 'chatSid'))
const { open: activityOpen, toggle: toggleActivity } = useActivityPanel()
</script>

<style scoped lang="less">
.top-nav {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-2) var(--space-6);
  color: var(--color-text-primary);

  // 对话页外层已给滚动条留出一个 --space-2，不再叠加右边距。
  &.with-activity {
    padding-right: 0;
  }
}

.left {
  display: flex;
  align-items: center;
  gap: 12px;

  .notebook-title {
    font-size: 15px;
    font-weight: 500;
    color: var(--color-text-primary);
  }
}

.right {
  // 非知识库模式下左侧那块是 v-if 掉的，只靠 space-between 会把这组挤到最左边
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  cursor: default;
}

.panel-toggle {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--space-7);
  height: var(--space-7);
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--color-text-secondary);
  font: inherit;
  cursor: pointer;

  &:hover,
  &.on {
    color: var(--color-text-primary);
  }

  &.on {
    background: var(--color-bg-surface-hover);
  }

  &:focus-visible {
    outline: 2px solid var(--color-border-focus);
    outline-offset: 1px;
  }
}

.toggle-icon {
  font-size: var(--font-size-md);
}

.toggle-dot {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-warning-solid);
}
</style>
