<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
/**
 * 偏好设置侧边菜单组件
 * 原型风格：极简线条指示器 + 玻璃拟态 + 分组分割线
 */
import {
  PhBookOpenText,
  PhChartBar,
  PhCloudArrowUp,
  PhDatabase,
  PhDeviceMobile,
  PhCloud,
  PhTerminalWindow,
  PhFlask,
  PhFolders,
  PhGear,
  PhGraduationCap,
  PhLightbulb,
  PhIdentificationCard,
  PhInfo,
  PhLightning,
  PhMagnifyingGlass,
  PhMicrophone,
  PhPalette,
  PhPlugs,
  PhRobot,
  PhShareNetwork,
  PhToolbox,
  PhUsersThree,
  PhVideoCamera
} from '@phosphor-icons/vue'

import { WORKSTATION_ENTRY_VISIBLE } from '@renderer/api/workstation'

interface MenuItem {
  key: string
  labelKey: string
  icon: unknown
}

interface MenuGroup {
  key: string
  titleKey: string
  items: MenuItem[]
}

interface Props {
  activeKey: string
}

const props = defineProps<Props>()
const emit = defineEmits<{ (e: 'change', key: string): void }>()
const { t } = useI18n()

/**
 * Agent V3 调试台是给开发这个 agent 的人用的内部工具（逐步执行、看原始事件、
 * 手动 steer），不是给终端用户的功能。以前它无条件挂在偏好设置里，
 * 任何用户打开设置都能看到一个自己完全用不上的「调试台」。
 *
 * 开发环境照常显示；正式包里要用就设 UEBOX_SHOW_AGENT_DEBUG=true。
 */
const showAgentDebugPanel =
  import.meta.env.DEV || String(import.meta.env.VITE_SHOW_AGENT_DEBUG || '') === 'true'

const menuGroups: MenuGroup[] = [
  {
    key: 'app',
    titleKey: 'profile.menuGroup.app',
    items: [
      {
        key: 'general',
        labelKey: 'profile.menu.general',
        icon: PhGear
      },
      {
        key: 'appearance',
        labelKey: 'profile.menu.appearance',
        // 调色板：这一页管的是「看起来是什么样」。语言也在这页，但主导的是外观
        icon: PhPalette
      },
      {
        key: 'shortcuts',
        labelKey: 'profile.menu.shortcuts',
        icon: PhLightning
      },
      {
        key: 'about',
        labelKey: 'profile.menu.about',
        icon: PhInfo
      }
    ]
  },
  {
    key: 'ai',
    titleKey: 'profile.menuGroup.ai',
    items: [
      {
        key: 'ai',
        labelKey: 'profile.menu.ai',
        icon: PhRobot
      },
      {
        key: 'models',
        labelKey: 'profile.menu.models',
        icon: PhPlugs
      },
      {
        key: 'team',
        labelKey: 'profile.menu.team',
        // 团队模式里各模型的档案，紧挨着配模型的那一页
        icon: PhUsersThree
      },
      {
        key: 'skills',
        labelKey: 'profile.menu.skills',
        // 「学位帽」—— 这一页是「它会做哪些事」，以及它自己学会的那些。
        // 不用拼图块：那个比喻属于「往应用上加装的东西」，而技能不是加装件，
        // 是这个助手本身的能力清单（隔壁「知识库」用翻开的书，两者不混）
        icon: PhGraduationCap
      },
      {
        key: 'experience',
        labelKey: 'profile.menu.experience',
        // 「灯泡」—— 这一页是它踩坑之后想明白的那些事。紧挨着技能：
        // 技能是说明书，经验是翻车记录，两样都归「它会什么」
        icon: PhLightbulb
      },
      {
        key: 'tools',
        labelKey: 'profile.menu.tools',
        // 「工具箱」—— 这一页是它手上有哪些家伙事，以及怎么递到它面前。
        // 不用扳手：那个比喻指的是「调整设置」，而整个偏好设置都在调整设置
        icon: PhToolbox
      },
      {
        key: 'personalization',
        labelKey: 'profile.menu.personalization',
        // 「一张写着这个人是谁的卡片」—— 这一页正是这个东西：我明说的那段说明，
        // 加上它自己记下来的那些。不用大脑图标：那只覆盖了「记忆」那一半
        icon: PhIdentificationCard
      },
      {
        key: 'voice',
        labelKey: 'profile.menu.voice',
        icon: PhMicrophone
      },
      {
        key: 'mcp',
        labelKey: 'profile.menu.mcp',
        // 与「模型」的插头区分开：MCP 是接进来的外部服务网络
        icon: PhShareNetwork
      },
      {
        key: 'cli',
        labelKey: 'profile.menu.cli',
        icon: PhTerminalWindow
      },
      {
        key: 'remote',
        labelKey: 'profile.menu.remote',
        icon: PhDeviceMobile
      },
      ...(WORKSTATION_ENTRY_VISIBLE
        ? [
            {
              key: 'workstation',
              labelKey: 'profile.menu.workstation',
              icon: PhCloud
            }
          ]
        : []),
      {
        key: 'usage',
        labelKey: 'profile.menu.usage',
        // 用量是「花了多少」，不是「跑得快不快」—— 用图表而不是仪表盘
        icon: PhChartBar
      },
      ...(showAgentDebugPanel
        ? [
            {
              key: 'agentV3Debug',
              labelKey: 'profile.menu.agentV3Debug',
              icon: PhFlask
            }
          ]
        : [])
    ]
  },
  {
    key: 'workspace',
    titleKey: 'profile.menuGroup.workspace',
    items: [
      {
        key: 'project',
        labelKey: 'profile.menu.project',
        icon: PhFolders
      },
      {
        key: 'asset',
        labelKey: 'profile.menu.asset',
        icon: PhDatabase
      },
      {
        key: 'notebook',
        labelKey: 'profile.menu.notebook',
        icon: PhBookOpenText
      },
      {
        key: 'objectStorage',
        labelKey: 'profile.menu.objectStorage',
        icon: PhCloudArrowUp
      },
      {
        key: 'screenRecorder',
        labelKey: 'profile.menu.screenRecorder',
        icon: PhVideoCamera
      }
    ]
  }
]

const query = ref('')

/** 按页面名筛，不分大小写；没有命中的组整组不显示，分割线也跟着少一条 */
const visibleGroups = computed<MenuGroup[]>(() => {
  const needle = query.value.trim().toLowerCase()
  if (!needle) return menuGroups
  return menuGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => t(item.labelKey).toLowerCase().includes(needle))
    }))
    .filter((group) => group.items.length > 0)
})

/**
 * 处理菜单点击
 * @param key 菜单项 Key
 */
function handleMenuClick(key: string): void {
  emit('change', key)
}

/** 回车打开第一个命中的页面 */
function openFirstMatch(): void {
  const first = visibleGroups.value[0]?.items[0]
  if (first) handleMenuClick(first.key)
}
</script>

<template>
  <aside class="preferences-sidebar">
    <label class="sidebar-search">
      <PhMagnifyingGlass class="search-icon" />
      <input
        v-model="query"
        type="search"
        class="search-input"
        :placeholder="$t('common.search')"
        :aria-label="$t('common.search')"
        @keydown.enter="openFirstMatch"
        @keydown.esc="query = ''"
      />
    </label>

    <!-- 导航菜单 -->
    <nav class="sidebar-nav">
      <div
        v-for="group in visibleGroups"
        :key="group.key"
        class="nav-group"
        role="group"
        :aria-label="$t(group.titleKey)"
      >
        <button
          v-for="item in group.items"
          :key="item.key"
          type="button"
          class="nav-item"
          :class="{ active: props.activeKey === item.key }"
          @click="handleMenuClick(item.key)"
        >
          <component :is="item.icon" class="nav-icon" />
          <span class="nav-label">{{ $t(item.labelKey) }}</span>
        </button>
      </div>
      <p v-if="visibleGroups.length === 0" class="nav-empty">
        {{ $t('profile.menuSearchNoMatch') }}
      </p>
    </nav>
  </aside>
</template>

<style scoped lang="less">
.preferences-sidebar {
  width: 220px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  padding: var(--space-4) var(--space-3);
  height: 100%;
  min-height: 0;
}

.sidebar-search {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 32px;
  margin-bottom: var(--space-4);
  padding: 0 var(--space-3);
  border-radius: var(--radius-md);
  background: var(--color-bg-sunken);
  flex-shrink: 0;
  cursor: text;

  &:focus-within {
    box-shadow: inset 0 0 0 1px var(--color-border-strong);
  }
}

.search-icon {
  font-size: 16px;
  color: var(--color-text-muted);
  flex-shrink: 0;
}

.search-input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);

  &::placeholder {
    color: var(--color-text-muted);
  }

  &::-webkit-search-cancel-button {
    display: none;
  }
}

.sidebar-nav {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;

  > * {
    flex-shrink: 0;
  }
}

.nav-group {
  display: flex;
  flex-direction: column;
  gap: 2px;

  /* 分割线两头各缩进一点，上下留同样的空 */
  & + &::before {
    content: '';
    display: block;
    height: 1px;
    margin: var(--space-3) var(--space-3);
    background: var(--color-separator);
  }
}

.nav-item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  background: transparent;
  border: none;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
  text-align: left;
  color: var(--color-text-secondary);

  &:hover {
    background: var(--color-bg-surface-hover);
    color: var(--color-text-primary);
  }

  &.active {
    background: var(--color-bg-selected);
    color: var(--color-text-selected);

    .nav-icon {
      color: var(--color-text-selected);
    }
  }
}

.nav-icon {
  font-size: 16px;
  color: var(--color-text-secondary);
  flex-shrink: 0;
}

.nav-label {
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-normal);
  letter-spacing: 0.02em;
}

.nav-empty {
  margin: var(--space-2) var(--space-3);
  font-size: var(--font-size-sm);
  color: var(--color-text-muted);
}
</style>
