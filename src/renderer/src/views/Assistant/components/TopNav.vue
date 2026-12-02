<template>
  <div class="top-nav">
    <!-- 左侧标题区域：仅在知识库模式下显示 -->
    <div v-if="notebookMode" class="left">
      <span class="notebook-title">{{ t('notebook.detail.chatWithKnowledge') }}</span>
    </div>
    <div class="right">
      <!--
        这条对话属于哪个工程。知识库里用的是**同一个** —— 知识库原来另有一套
        「关联工程」（存在 notebook 表上），那套只改了这里的显示，从来没有传进
        主进程，也就从来没有真的把引擎工具指向那个工程。留着两套的结果是
        用户以为绑了、模型那边毫无变化。
      -->
      <!-- 这条对话的工程能直接运行：改完一句话点一下就玩到新版本 -->
      <PlayGameButton :chat-sid="chatSid" />
      <SessionProjectChip
        v-if="!hideProjectChip"
        :chat-sid="chatSid"
        :pending-project-name="pendingProjectName"
      />
      <!--
        上下文用量收在「⋯」里：放在输入框旁边时，一个不带字的圆环会被订阅用户
        当成剩余额度。快满了在按钮上亮一个点，平时不占地方。
      -->
      <AppDropdown v-if="!empty || contextUsage" :trigger="['click']" placement="bottomRight">
        <button
          type="button"
          class="more-btn"
          :aria-label="t('assistant.topNav.more')"
          :title="t('assistant.topNav.more')"
          @click.stop
        >
          <PhDotsThree class="more" aria-hidden="true" />
          <span v-if="contextHigh" class="more-dot" aria-hidden="true" />
        </button>
        <template #overlay>
          <AppMenu class="top-nav-menu">
            <template v-if="contextUsage">
              <li class="context-block" role="presentation">
                <div class="context-head">
                  <span>{{ t('assistant.topNav.context') }}</span>
                  <span class="context-value">
                    {{ formatTokenCount(contextUsage.tokens) }} /
                    {{ formatTokenCount(contextUsage.contextWindow) }}（{{ contextPercentLabel }}）
                  </span>
                </div>
                <div class="context-track">
                  <div
                    class="context-fill"
                    :class="{ high: contextHigh }"
                    :style="{ width: `${Math.max(contextPercent, 1.5)}%` }"
                  />
                </div>
              </li>
              <AppMenuItem :disabled="compacting || running" @click="compact">
                {{ compacting ? t('assistant.topNav.compacting') : t('assistant.topNav.compact') }}
              </AppMenuItem>
              <AppMenuDivider />
            </template>
            <!--
              侧边问一句：把当前上下文复制给小窗口，在那边只读地问。
              **跑着的时候也能开** —— 那正是最想问「它现在在干嘛」的时刻
            -->
            <AppMenuItem :disabled="empty" @click="emitSideQuestion">
              {{ t('assistant.sideQuestion.open') }}
            </AppMenuItem>
          </AppMenu>
        </template>
      </AppDropdown>
    </div>
  </div>
</template>

<script setup lang="ts">
import { toRef } from 'vue'
import AppDropdown from '@renderer/components/AppDropdown.vue'
import AppMenu from '@renderer/components/AppMenu.vue'
import AppMenuDivider from '@renderer/components/AppMenuDivider.vue'
import AppMenuItem from '@renderer/components/AppMenuItem.vue'
import { PhDotsThree } from '@phosphor-icons/vue'
import { useI18n } from 'vue-i18n'
import PlayGameButton from './PlayGameButton.vue'
import SessionProjectChip from './SessionProjectChip.vue'
import { useContextUsage } from '../composables/useContextUsage'
import { formatTokenCount } from '../composables/tokenUsageFormat'

/**
 * TopNav 组件属性
 * @prop notebookMode - 是否为知识库模式，为 true 时左侧显示"与知识库对话"标题
 */
const props = defineProps<{
  notebookMode?: boolean
  /** 当前对话 ID，用于在右上角显示这条对话属于哪个工程 */
  chatSid?: string
  /** 对话还没建出来时的待定工程归属（侧边栏在工程标题上点「+」新建的对话） */
  pendingProjectName?: string
  /** 欢迎页把工程胶囊挪到问候语下面，顶栏就不再重复放一个 */
  hideProjectChip?: boolean
  /** 还没有任何消息：侧边提问没有对象 */
  empty?: boolean
  /** 正在生成：这时压缩会和本轮抢同一份历史 */
  running?: boolean
}>()

const emit = defineEmits<{
  (e: 'side-question'): void
}>()

const { t } = useI18n()

const {
  usage: contextUsage,
  percent: contextPercent,
  percentLabel: contextPercentLabel,
  high: contextHigh,
  compacting,
  compact
} = useContextUsage(toRef(props, 'chatSid'))

/** 更多菜单点了「侧边问一句」：只把事件发出去，复制上下文和开小窗由 Welcome 处理 */
function emitSideQuestion(): void {
  emit('side-question')
}
</script>

<style scoped lang="less">
.top-nav {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 24px;
  color: var(--color-text-primary);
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
  gap: 12px;
  cursor: default;

  .more {
    font-size: 16px;
  }
}

.more-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 6px;
  border: none;
  border-radius: 6px;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.more-btn:focus-visible {
  outline: 2px solid var(--color-border-focus);
  outline-offset: 1px;
}

.more-dot {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-warning-solid);
}
</style>

<style lang="less">
/* 浮层 teleport 到 body，scoped 样式够不着；叠上 .app-menu 才压得过它自己的 min-width */
.app-menu.top-nav-menu {
  min-width: 240px;

  .context-block {
    padding: var(--space-2) var(--space-3);
  }

  .context-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
    font-size: 13px;
    color: var(--color-text-primary);
  }

  .context-value {
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: var(--color-text-secondary);
  }

  .context-track {
    height: 5px;
    border-radius: 999px;
    background: var(--color-bg-surface-hover);
    overflow: hidden;
  }

  .context-fill {
    height: 100%;
    border-radius: inherit;
    background: var(--color-accent-solid);
    transition: width 0.3s ease;

    &.high {
      background: var(--color-warning-solid);
    }
  }
}
</style>
