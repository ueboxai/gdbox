<script setup lang="ts">
import AppTooltip from '@renderer/components/AppTooltip.vue'
import {
  PhArrowSquareOut,
  PhBooks,
  PhChatCircle,
  PhCubeFocus,
  PhCubeTransparent,
  PhGear,
  PhCube,
  PhHardDrives,
  PhSphere,
  PhHouse,
  PhImages,
  PhFolders,
  PhPlus,
  PhPushPin,
  PhSparkle,
  PhStorefront,
  PhGraph,
  PhUser,
  PhX
} from '@phosphor-icons/vue'
import type { Component } from 'vue'
import { computed, watch, ref, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { chatSidOfTab, newChatRoute } from '@renderer/common/chatRoute'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import { chatWindowAPI } from '@renderer/api/chatWindow'
import { useTabsStore, DEFAULT_TAB_KEY, isTabUserClosable } from '@renderer/store/modules/tabs'
import { useI18n } from '@renderer/hooks/useI18n'
import ContextMenu from '@renderer/components/ContextMenu/ContextMenu.vue'
import type { MenuItem } from '@renderer/components/ContextMenu/types'
import collapseIcon from '@renderer/assets/icon/ic_collapse.png'

const isMac = window.api?.platform === 'darwin'
const router = useRouter()
const route = useRoute()
const tabsStore = useTabsStore()
const { t } = useI18n()

interface Props {
  collapsed?: boolean
  /** 没有侧边栏的页面（如全屏编辑器）不需要这个开关 */
  showSidebarToggle?: boolean
}

interface Emits {
  (e: 'active-tab-change', key: string): void
  (e: 'toggle-collapsed'): void
  /** 悬停这枚按钮就把收起的侧边栏浮出来，移开再收回去 */
  (e: 'peek-enter'): void
  (e: 'peek-leave'): void
}

defineProps<Props>()
const emit = defineEmits<Emits>()

// 拖拽相关状态
const draggedTab = ref<string | null>(null)
const dragOverTab = ref<string | null>(null)

// Tabs滚动容器与渐隐显示状态
const tabsScrollRef = ref<HTMLElement | null>(null)
const showLeftFade = ref(false)
const showRightFade = ref(false)

// 标题截断检测
const truncatedMap = ref<Record<string, boolean>>({})
const titleElMap = new Map<string, HTMLElement>()

/**
 * 记录标题元素引用
 */
const registerTitleEl = (el: HTMLElement | null, key: string) => {
  if (el) {
    titleElMap.set(key, el)
  } else {
    titleElMap.delete(key)
  }
}

/**
 * 检测某个标签标题是否发生截断
 */
const checkTruncation = (key: string) => {
  const el = titleElMap.get(key)
  truncatedMap.value[key] = !!el && el.scrollWidth > el.clientWidth
}

// 计算属性：使用store中的排序标签页
const sortedTabs = computed(() => {
  return tabsStore.sortedTabs
})

/**
 * 根据标签页路径获取对应的图标组件
 * 与左侧菜单栏保持一致
 * @param path 标签页路径
 * @returns 对应的图标组件
 */
const getTabIcon = (path: string): Component => {
  // 项目库
  if (path === '' || path === '/' || path.startsWith('/home')) {
    return PhFolders
  }
  // 共创市场
  if (path.includes('co-create-market')) {
    return PhStorefront
  }
  // 资产库 (与 routeUtils.ts 保持一致)
  if (path.includes('reference-board')) {
    return PhImages
  }

  if (path.includes('asset-management')) {
    return PhCube
  }
  // 蓝图库
  if (path.includes('blueprint-library')) {
    return PhGraph
  }
  // 材质库 (与 routeUtils.ts 保持一致)
  if (path.includes('material-library')) {
    return PhSphere
  }
  // 3D 查看器
  if (path.includes('model-3d-viewer')) {
    return PhCubeFocus
  }
  // 3D工作室
  if (path.includes('model-3d-studio')) {
    return PhCubeTransparent
  }
  // 知识库 (与 routeUtils.ts 保持一致)
  if (path.includes('notebooks')) {
    return PhBooks
  }
  // AI 创作 (AIGC Studio) (与 routeUtils.ts 保持一致)
  if (path.includes('aigc-studio')) {
    return PhSparkle
  }
  // AI 助手
  if (path.includes('dev-assistant') || path.includes('assistant')) {
    return PhChatCircle
  }
  // 个人中心
  if (path.includes('profile') || path.includes('user')) {
    return PhUser
  }
  // 设置/偏好
  if (path.includes('setting') || path.includes('preferences')) {
    return PhGear
  }
  // 服务器管理
  if (path.includes('server-management')) {
    return PhHardDrives
  }
  // 默认图标
  return PhHouse
}

// 设置当前激活的tab
/**
 * 设置激活标签并通知父组件
 */
const setActiveTab = (key: string) => {
  tabsStore.setActiveTab(key)
  emit('active-tab-change', key)
}

const handleTabClick = (key: string) => {
  const hasDedicatedTabInstance = (tabKey: string) => tabKey.includes('_tab_id=')

  // 实时检测并修正被污染的嵌套路由 tab key
  // Notebooks 的详情页 isShowInTab=false，tab key 应该只是基础路径
  let sanitizedKey = key
  const nestedRoutePatterns = [{ base: '/notebooks', pattern: /^\/notebooks\/[^/?]+/ }]

  for (const { base, pattern } of nestedRoutePatterns) {
    if (pattern.test(key) && key !== base && !hasDedicatedTabInstance(key)) {
      console.log(`[TabsHeader] 检测到污染的 tab key: ${key}，修正为: ${base}`)
      sanitizedKey = base

      // 同时更新 tabs store 中的 key
      const tab = tabsStore.historyTabs.find((t) => t.key === key)
      if (tab) {
        tab.key = base
        tab.path = base
      }
      break
    }
  }

  // 立即更新UI状态，不等待路由完成
  setActiveTab(sanitizedKey)
  // 使用nextTick确保UI更新在路由跳转之前完成
  nextTick(() => {
    router.push(sanitizedKey).catch(() => {
      // 忽略路由错误（如重复导航）
    })
  })
}

const handleTabRemove = (targetKey: string, event: Event) => {
  event.stopPropagation()

  const newActiveTabKey = tabsStore.removeTab(targetKey)

  // 如果需要切换到新的激活标签页
  if (newActiveTabKey) {
    setActiveTab(newActiveTabKey)
    router.push(newActiveTabKey)
  } else if (tabsStore.historyTabs.length === 0) {
    // 关掉了最后一个标签页。项目库现在也能关，所以这里会真的空掉 ——
    // 不接管的话标签栏空了、内容区还留着上一页，落回项目库
    router.push(DEFAULT_TAB_KEY)
  }
  triggerWidthFreeze()
}

/**
 * 鼠标中键点击关闭标签页（类似 Chrome）
 */
const handleMiddleClick = (event: MouseEvent, tabKey: string) => {
  // button === 1 代表鼠标中键
  if (event.button !== 1) return
  event.preventDefault()
  event.stopPropagation()

  // 检查标签页是否可关闭
  const tab = tabsStore.historyTabs.find((t) => t.key === tabKey)
  if (!tab || !isTabUserClosable(tab)) return

  handleTabRemove(tabKey, event)
}

// 拖拽事件处理
/**
 * 开始拖拽标签
 */
const handleDragStart = (event: DragEvent, tabKey: string) => {
  const tab = tabsStore.historyTabs.find((t) => t.key === tabKey)

  // 固定标签页不允许拖拽
  if (tab?.fixed) {
    event.preventDefault()
    return
  }

  draggedTab.value = tabKey
  droppedOnTab = false
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    // 不用 text/plain：拖到输入框上松手，浏览器会把标签的路径当文字插进去
    event.dataTransfer.setData(TAB_DRAG_MIME, tabKey)
  }
}

const handleDragOver = (event: DragEvent, tabKey: string) => {
  event.preventDefault()
  const tab = tabsStore.historyTabs.find((t) => t.key === tabKey)
  // 固定标签页不允许作为拖拽目标
  if (tab?.fixed) {
    return
  }

  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move'
  }
  dragOverTab.value = tabKey
}

const handleDragLeave = () => {
  dragOverTab.value = null
}

const handleDrop = (event: DragEvent, targetTabKey: string) => {
  event.preventDefault()

  const sourceTabKey = draggedTab.value
  if (!sourceTabKey || sourceTabKey === targetTabKey) {
    resetDragState()
    return
  }

  // 使用store的重排序方法
  droppedOnTab = true
  tabsStore.reorderTabs(sourceTabKey, targetTabKey)
  resetDragState()
}

const handleDragEnd = (event: DragEvent): void => {
  const tabKey = draggedTab.value
  resetDragState()
  if (!tabKey || droppedOnTab) return
  // 对话标签拖离标签栏松手：拎出来成独立窗口，像浏览器那样
  if (chatSidOfTab(tabKey) && isDraggedOffTabBar(event)) {
    void detachTab(tabKey, { screenX: event.screenX, screenY: event.screenY })
  }
}

/** 拖动标签用的数据类型 */
const TAB_DRAG_MIME = 'application/x-gdbox-tab'

/**
 * 往下拖出标签栏多远才算「拎出来」。
 *
 * 太近的话，用户只是排序时手抖往下偏了一点，松手就弹出一个窗口。
 */
const DETACH_DISTANCE_PX = 48

/** 这一次拖动落在了另一个标签上（是排序，不是拎出来） */
let droppedOnTab = false

const headerRef = ref<HTMLElement | null>(null)

function isDraggedOffTabBar(event: DragEvent): boolean {
  const { clientX, clientY } = event
  const outsideWindow =
    clientX < 0 || clientY < 0 || clientX > window.innerWidth || clientY > window.innerHeight
  const bottom = headerRef.value?.getBoundingClientRect().bottom ?? 0
  return outsideWindow || clientY > bottom + DETACH_DISTANCE_PX
}

/**
 * 把这个对话标签挪进独立窗口：窗口开出来之后才从标签栏摘掉。
 *
 * 顺序反过来的话，窗口没开成（主进程那边出错）标签却已经没了，用户只能去侧边栏找。
 */
async function detachTab(
  tabKey: string,
  point?: { screenX: number; screenY: number }
): Promise<void> {
  const sid = chatSidOfTab(tabKey)
  if (!sid) return
  try {
    if (!(await chatWindowAPI.open(sid, point))) return
  } catch (error) {
    console.error('[TabsHeader] 打开独立窗口失败:', error)
    return
  }
  handleTabRemove(tabKey, new Event('click'))
}

const resetDragState = () => {
  draggedTab.value = null
  dragOverTab.value = null
}

/**
 * 更新渐隐显示状态（使用防抖优化性能）
 */
let fadeUpdateTimer: number | null = null
const updateFade = () => {
  if (fadeUpdateTimer) {
    cancelAnimationFrame(fadeUpdateTimer)
  }
  fadeUpdateTimer = requestAnimationFrame(() => {
    const el = tabsScrollRef.value
    if (!el) return
    const scrollLeft = el.scrollLeft
    const maxScroll = el.scrollWidth - el.clientWidth
    showLeftFade.value = scrollLeft > 0
    showRightFade.value = scrollLeft < maxScroll
    fadeUpdateTimer = null
  })
}

/**
 * 处理Tabs滚动事件（使用节流优化性能）
 */
let scrollTimer: number | null = null
const onTabsScroll = () => {
  if (scrollTimer) {
    cancelAnimationFrame(scrollTimer)
  }
  scrollTimer = requestAnimationFrame(() => {
    updateFade()
    scrollTimer = null
  })
}

/**
 * 选择“更多标签”中的某一项
 */
const handleSelectMoreTab = (key: string) => {
  setActiveTab(key)
  router.push(key)
}

// 监听路由变化，自动添加和激活tab
watch(
  () => route.fullPath,
  () => {
    const tabKey = tabsStore.addTab(route)
    if (tabKey) {
      tabsStore.setActiveTab(tabKey)
      emit('active-tab-change', tabKey)
    }
    // 使用requestAnimationFrame优化DOM更新
    requestAnimationFrame(() => {
      updateFade()
    })
  },
  { immediate: true }
)

// 初始化渐隐显示
/**
 * 初始化滚动渐隐状态
 */
watch(
  () => tabsStore.historyTabs,
  () => {
    // 使用requestAnimationFrame优化DOM更新
    requestAnimationFrame(() => {
      updateFade()
    })
  },
  { deep: true }
)

// 右键菜单相关
const contextMenuRef = ref<InstanceType<typeof ContextMenu> | null>(null)
const contextMenuTabKey = ref<string>('')

// 右键菜单项配置
const getContextMenuItems = (tabKey: string): MenuItem[] => {
  const tab = tabsStore.historyTabs.find((t) => t.key === tabKey)
  if (!tab) return []

  const sortedTabsList = [...tabsStore.sortedTabs]
  const currentIndex = sortedTabsList.findIndex((t) => t.key === tabKey)
  const hasRightTabs = currentIndex < sortedTabsList.length - 1
  const hasOtherTabs = tabsStore.historyTabs.length > 1

  // 被路由钉死的标签页：固定且不可删除，固定状态也不许取消
  const isLockedTab = tab.fixed && !tab.isCanDelete

  return [
    // 对话标签多一项：拖出去成独立窗口的另一个入口（不方便拖、或者不知道能拖的时候）
    ...(chatSidOfTab(tab.key)
      ? [
          {
            key: 'open-in-window',
            label: t('tabs.openInNewWindow'),
            icon: PhArrowSquareOut
          },
          { type: 'divider' as const }
        ]
      : []),
    {
      key: 'close',
      label: t('tabs.close'),
      icon: PhX,
      disabled: !isTabUserClosable(tab)
    },
    {
      key: 'close-other',
      label: t('tabs.closeOther'),
      icon: PhX,
      disabled: !hasOtherTabs
    },
    {
      key: 'close-right',
      label: t('tabs.closeRight'),
      icon: PhX,
      disabled: !hasRightTabs
    },
    {
      type: 'divider'
    },
    // TODO: 暂时隐藏复制选项
    // {
    //   key: 'copy',
    //   label: t('tabs.copy'),
    //   icon: CopyOutlined,
    //   disabled: isLockedTab // 钉死的标签页不允许复制
    // },
    {
      key: 'pin',
      label: tab.fixed ? t('tabs.unpin') : t('tabs.pin'),
      icon: PhPushPin,
      disabled: isLockedTab
    }
  ]
}

// 处理右键点击
const handleContextMenu = (event: MouseEvent, tabKey: string) => {
  event.preventDefault()
  event.stopPropagation()
  contextMenuTabKey.value = tabKey
  contextMenuRef.value?.show(event.clientX, event.clientY)
}

// 处理菜单项点击
const handleMenuClick = (key: string) => {
  const tabKey = contextMenuTabKey.value
  if (!tabKey) return

  switch (key) {
    case 'open-in-window':
      void detachTab(tabKey)
      break
    case 'close':
      handleTabRemove(tabKey, new Event('click'))
      break
    case 'close-other': {
      const newActiveTabKey = tabsStore.closeOtherTabs(tabKey)
      if (newActiveTabKey) {
        setActiveTab(newActiveTabKey)
        router.push(newActiveTabKey)
      }
      triggerWidthFreeze()
      break
    }
    case 'close-right': {
      const newActiveTabKey = tabsStore.closeRightTabs(tabKey)
      if (newActiveTabKey) {
        setActiveTab(newActiveTabKey)
        router.push(newActiveTabKey)
      }
      triggerWidthFreeze()
      break
    }
    case 'copy': {
      // 复制标签页：创建新的标签页实例并切换到新标签页
      const tab = tabsStore.historyTabs.find((t) => t.key === tabKey)
      if (tab) {
        // 从被复制的标签页的key中提取tabId
        let sourceTabId = 'default'
        try {
          const url = new URL(tabKey, 'http://dummy')
          const tabIdParam = url.searchParams.get('_tab_id')
          if (tabIdParam) {
            sourceTabId = tabIdParam
          }
        } catch {
          // 如果解析失败，尝试手动解析
          const match = tabKey.match(/[?&]_tab_id=([^&]+)/)
          if (match && match[1]) {
            sourceTabId = match[1]
          }
        }

        // 在复制前，先保存被复制标签页的所有状态
        // 这样可以确保状态被正确复制
        Promise.all([
          import('@renderer/store/modules/assetViewStore')
            .then(({ useAssetViewStore }) => {
              const assetViewStore = useAssetViewStore()
              // 切换到被复制的标签页状态，确保状态已保存
              assetViewStore.setTabId(sourceTabId)
              // 触发状态保存
              assetViewStore.setMode(assetViewStore.mode)
            })
            .catch(() => {}),

          import('@renderer/store/modules/assetNavigationStore')
            .then(({ useAssetNavigationStore }) => {
              const navStore = useAssetNavigationStore()
              // 切换到被复制的标签页状态，确保状态已保存
              navStore.setTabId(sourceTabId)
              // 触发状态保存（通过 push 当前路径）
              if (navStore.current) {
                navStore.push(navStore.current)
              }
            })
            .catch(() => {}),

          import('@renderer/store/modules/assetSelectionStore')
            .then(({ useAssetSelectionStore }) => {
              const selectionStore = useAssetSelectionStore()
              // 切换到被复制的标签页状态，确保状态已保存
              selectionStore.setTabId(sourceTabId)
              // 触发状态保存
              if (selectionStore.selectedShortcut) {
                selectionStore.setShortcut(selectionStore.selectedShortcut)
              } else if (selectionStore.selectedTreeKey) {
                selectionStore.setTreeKey(selectionStore.selectedTreeKey)
              }
            })
            .catch(() => {}),

          // 保存树状态（如果被复制的标签页当前是激活的）
          import('@renderer/views/AssetManagement/utils/tabStateManager')
            .then(() => {
              // 注意：这里无法直接访问组件状态，状态会在组件内部自动保存
              // 但我们可以确保在复制时，如果被复制的标签页是激活的，状态会被保存
            })
            .catch(() => {})
        ])
          .then(() => {
            // 状态保存完成后，创建新的标签页
            const newTabKey = tabsStore.duplicateTab(tabKey)
            if (newTabKey) {
              // 切换到新创建的标签页
              setActiveTab(newTabKey)
              router.push(newTabKey).then(() => {
                // 导航完成后，确保激活新创建的标签页
                setActiveTab(newTabKey)
                emit('active-tab-change', newTabKey)
              })
              triggerWidthFreeze()
            }
          })
          .catch(() => {
            // 即使保存失败，也继续复制标签页
            const newTabKey = tabsStore.duplicateTab(tabKey)
            if (newTabKey) {
              setActiveTab(newTabKey)
              router.push(newTabKey).then(() => {
                setActiveTab(newTabKey)
                emit('active-tab-change', newTabKey)
              })
              triggerWidthFreeze()
            }
          })
      }
      break
    }
    case 'pin':
      tabsStore.toggleTabFixed(tabKey)
      break
  }
}

/**
 * 创建新对话
 */
const createNewChat = (): void => {
  const sessions = useChatSessionsStore()
  const chatMessages = useChatMessagesStore()
  router.push(
    newChatRoute(
      tabsStore.historyTabs.map((tab) => tab.path),
      (id) => !sessions.sessionById(id) && chatMessages.getMessages(id).length === 0
    )
  )
}

// 暴露方法给父组件
defineExpose({
  setActiveTab: (key: string) => {
    tabsStore.setActiveTab(key)
    emit('active-tab-change', key)
  },
  getActiveTab: () => tabsStore.activeTab,
  getHistoryTabs: () => tabsStore.historyTabs
})

/**
 * 最小化窗口
 */
const minimizeWindow = () => {
  window.api.window.minimize()
}

/**
 * 最大化或还原窗口
 */
const maximizeWindow = () => {
  window.api.window.maximize()
}

/**
 * 关闭窗口（隐藏到托盘）
 */
const closeWindow = () => {
  window.api.window.close()
}

// 统一的标签宽度与延迟重排逻辑
const tabWidth = ref<number>(180)
const widthFreeze = ref<boolean>(false)
const freezeTimer = ref<number | null>(null)

/**
 * 计算并设置统一的标签宽度
 */
const recalcTabWidth = () => {
  if (widthFreeze.value) return
  const container = tabsScrollRef.value
  const count = sortedTabs.value.length
  if (!container || count === 0) return
  // 预留 + 号按钮的宽度 (36px + margin)
  const available = container.clientWidth - 40
  const min = 60
  const max = 180
  const target = Math.max(min, Math.min(max, Math.floor(available / count)))
  tabWidth.value = target
}

/**
 * 触发宽度冻结，并在2秒无进一步关闭后统一重排
 */
const triggerWidthFreeze = () => {
  widthFreeze.value = true
  if (freezeTimer.value) {
    clearTimeout(freezeTimer.value)
  }
  freezeTimer.value = window.setTimeout(() => {
    widthFreeze.value = false
    recalcTabWidth()
    updateFade()
    freezeTimer.value = null
  }, 2000)
}

/**
 * 窗口尺寸变化时，非冻结状态下重算宽度
 */
const handleResize = () => {
  if (!widthFreeze.value) {
    recalcTabWidth()
    updateFade()
  }
}

/**
 * 监听标签数量变化：新增时立即重算，关闭时由冻结逻辑处理
 */
watch(
  () => sortedTabs.value.length,
  (newLen, oldLen) => {
    if (newLen > oldLen && !widthFreeze.value) {
      recalcTabWidth()
      updateFade()
    }
  }
)

onMounted(() => {
  nextTick(() => {
    recalcTabWidth()
    updateFade()
  })
  window.addEventListener('resize', handleResize)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', handleResize)
  if (freezeTimer.value) {
    clearTimeout(freezeTimer.value)
    freezeTimer.value = null
  }
  if (fadeUpdateTimer) {
    cancelAnimationFrame(fadeUpdateTimer)
    fadeUpdateTimer = null
  }
  if (scrollTimer) {
    cancelAnimationFrame(scrollTimer)
    scrollTimer = null
  }
})
</script>

<template>
  <div
    ref="headerRef"
    class="header"
    :class="{ 'mac-controls-inset': isMac && (collapsed || !showSidebarToggle) }"
  >
    <!-- 只在侧边栏收起时出现的展开按钮。展开时这枚开关在侧边栏 logo 右边，
         收起后侧边栏整块不见了，才由标签栏这头接手。
         不挂 Tooltip：悬停它本来就会把侧边栏浮出来，再弹一条提示是重复的干扰 -->
    <button
      v-if="showSidebarToggle && collapsed"
      class="sidebar-toggle"
      :aria-label="t('layout.showSidebar')"
      @click="emit('toggle-collapsed')"
      @mouseenter="emit('peek-enter')"
      @mouseleave="emit('peek-leave')"
    >
      <span
        class="mono-icon sidebar-toggle-icon"
        role="img"
        :aria-label="t('layout.toggleSidebar')"
        :style="{ '--mono-icon': `url(${collapseIcon})` }"
      />
    </button>

    <!-- 历史标签页 -->
    <div
      class="tabs-container"
      :class="{ 'show-left-fade': showLeftFade, 'show-right-fade': showRightFade }"
    >
      <div
        ref="tabsScrollRef"
        class="custom-tabs"
        :style="{ '--tab-width': tabWidth + 'px' }"
        @scroll="onTabsScroll"
      >
        <div
          v-for="tab in sortedTabs"
          :key="tab.key"
          class="tab-item"
          :class="{
            'tab-active': tab.key === tabsStore.activeTab,
            'tab-dragging': draggedTab === tab.key,
            'tab-drag-over': dragOverTab === tab.key,
            'tab-fixed': tab.fixed,
            draggable: !tab.fixed
          }"
          :draggable="!tab.fixed"
          @click="handleTabClick(tab.key)"
          @mousedown.middle="handleMiddleClick($event, tab.key)"
          @contextmenu="handleContextMenu($event, tab.key)"
          @dragstart="handleDragStart($event, tab.key)"
          @dragover="handleDragOver($event, tab.key)"
          @dragleave="handleDragLeave"
          @drop="handleDrop($event, tab.key)"
          @dragend="handleDragEnd"
        >
          <component :is="getTabIcon(tab.path)" class="tab-icon" />
          <AppTooltip v-if="truncatedMap[tab.key]" :title="t(tab.title)">
            <span
              :ref="(el) => registerTitleEl(el as HTMLElement, tab.key)"
              class="tab-title"
              @mouseenter="checkTruncation(tab.key)"
            >
              {{ t(tab.title) }}
            </span>
          </AppTooltip>
          <span
            v-else
            :ref="(el) => registerTitleEl(el as HTMLElement, tab.key)"
            class="tab-title"
            @mouseenter="checkTruncation(tab.key)"
          >
            {{ t(tab.title) }}
          </span>
          <PhPushPin
            v-if="tab.fixed"
            class="tab-pin"
            weight="fill"
            :aria-label="t('tabs.pinned')"
            role="img"
          />
          <button
            v-else-if="isTabUserClosable(tab)"
            type="button"
            class="tab-close"
            :aria-label="t('tabs.closeTab')"
            :title="t('tabs.closeTab')"
            draggable="false"
            @click="handleTabRemove(tab.key, $event)"
          >
            <PhX />
          </button>
        </div>
        <AppTooltip placement="bottom" :title="t('tabs.newChat')">
          <div class="add-tab-btn" @click="createNewChat">
            <PhPlus />
          </div>
        </AppTooltip>
      </div>
    </div>
    <!-- 可拖动空间（确保标签页很多时仍有拖动区域） -->
    <div class="header-spacer"></div>
    <div v-if="!isMac" class="window-controls">
      <button
        type="button"
        class="window-button"
        :aria-label="t('chatWindow.minimize')"
        :title="t('chatWindow.minimize')"
        @click="minimizeWindow"
      >
        <svg width="12" height="12" viewBox="0 0 12 12">
          <rect x="2" y="5" width="8" height="2" fill="currentColor" />
        </svg>
      </button>
      <button
        type="button"
        class="window-button"
        :aria-label="t('chatWindow.maximize')"
        :title="t('chatWindow.maximize')"
        @click="maximizeWindow"
      >
        <svg width="12" height="12" viewBox="0 0 12 12">
          <rect
            x="2"
            y="2"
            width="8"
            height="8"
            stroke="currentColor"
            stroke-width="1"
            fill="none"
          />
        </svg>
      </button>
      <button
        type="button"
        class="window-button close"
        :aria-label="t('chatWindow.close')"
        :title="t('chatWindow.close')"
        @click="closeWindow"
      >
        <svg width="12" height="12" viewBox="0 0 12 12">
          <path
            d="M2 2L10 10M10 2L2 10"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </div>
    <!-- 右键菜单 -->
    <ContextMenu
      ref="contextMenuRef"
      :menu-items="getContextMenuItems(contextMenuTabKey)"
      @click="handleMenuClick"
    />
  </div>
</template>

<style scoped lang="less">
.header {
  padding: 0;
  display: flex;
  align-items: center;

  height: 100%;
  transition: all 0.15s ease;
  background: var(--color-bg-page);
  backdrop-filter: blur(var(--blur-lg));
  -webkit-app-region: drag;
}

.mac-controls-inset {
  padding-left: var(--space-20);
}

/* 侧边栏开关：标签栏最左边那枚常驻按钮，收起和展开都用它 */
.sidebar-toggle {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin: 0 var(--space-1) 0 var(--space-2);
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  cursor: pointer;
  opacity: 0.75;
  transition:
    opacity 0.2s ease,
    background-color 0.2s ease;
  /* 标签栏整条是窗口拖拽区，按钮得挖出来才点得到 */
  -webkit-app-region: no-drag;

  &:hover {
    opacity: 1;
    background: var(--color-bg-surface-hover);
  }
}

.sidebar-toggle-icon {
  width: 20px;
  height: 20px;
  display: block;
  /* 图标本身是「往左收」，这里的语义反过来是「拉出来」，翻个面 */
  transform: scaleX(-1);
}

.tabs-container {
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow: hidden;
  position: relative;
}

.custom-tabs {
  display: flex;
  height: 100%;
  align-items: center;
  overflow: hidden;
  width: 100%;
  gap: 0;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.add-tab-btn {
  flex: 0 0 36px;
  width: 36px;
  height: 36px;
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 0;
  cursor: pointer;
  color: var(--color-text-secondary);
  background: transparent;
  border-radius: 2px;
  transition:
    background 0.15s ease,
    color 0.15s ease;
  -webkit-app-region: no-drag;
  margin-left: 4px;

  &:hover {
    background: var(--color-bg-surface-hover);
    color: var(--color-text-primary);
  }
}

.custom-tabs::-webkit-scrollbar {
  width: 0;
  height: 0;
  display: none;
}

.tab-item {
  display: flex;
  align-items: center;
  padding: 0 10px;
  min-width: 0;
  width: var(--tab-width);
  flex: 0 0 var(--tab-width);
  color: var(--color-text-secondary);
  cursor: pointer;
  transition:
    width 0.15s ease,
    background 0.15s cubic-bezier(0.4, 0, 0.2, 1),
    color 0.15s ease,
    transform 0.15s ease;
  position: relative;
  border-radius: 2px;
  border-right: 1px solid var(--color-border-subtle);
  height: 36px;
  margin-right: 0;
  will-change: background, color, transform;

  -webkit-app-region: no-drag;

  /* 四个状态以前抢同一个底色：悬停、激活、固定、拖放目标全是
     --color-accent-bg，激活态另外糊了一层写死的浅灰渐变（18% 的
     rgb(215 215 215)）—— 那个值只对深色底成立，浅色主题下它压在浅灰
     标签栏上等于没有，「我现在在哪个标签」当场看不出来。

     现在分开：悬停是中性的（悬停不是一种状态，只是「鼠标在这」），
     激活用卡片色从标签栏上浮起来、底下再加一道强调色横杠，
     固定用强调色竖杠当标记。悬停不许盖掉激活。 */
  &:hover:not(.tab-active) {
    background: var(--color-bg-selected);
    color: var(--color-text-primary);
  }

  &.tab-active {
    background: var(--color-bg-surface);
    color: var(--color-text-primary);
    z-index: 2;

    /* 底下这道横杠才是「当前标签」真正的信号 ——
       底色差一档在浅色主题下只有 1.07:1，不能只靠它 */
    &::after {
      content: '';
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      height: 2px;
      background: var(--color-accent-solid);
    }
  }

  &.tab-drag-over {
    background: var(--color-accent-bg);
    border: 1px dashed var(--color-border-focus);
  }

  &.tab-fixed {
    border-left: 3px solid var(--color-accent-solid);
    flex: 0 0 var(--tab-width);
    min-width: 0;

    .tab-title {
      font-weight: 600;
    }
  }

  &.tab-dragging {
    opacity: 0.5;
    transform: rotate(2deg);
    z-index: 10;
    cursor: grabbing;
  }

  &:first-child {
    border-left: none;
    margin-left: 0;

    &.tab-fixed {
      border-left: 1px solid var(--color-border);
    }
  }

  &:last-child {
    border-right: none;
    margin-right: 6px;
  }
}

.tab-icon {
  margin-right: 6px;
  font-size: 14px;
  line-height: 1;
  flex-shrink: 0;
}

.tab-title {
  flex: 1;
  font-size: 13px;
  font-weight: inherit;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-right: 6px;
  line-height: 1.5;
  transition: color 0.15s ease;
  min-width: 0;
  text-align: left;
}

.tab-pin {
  font-size: 12px;
  color: var(--color-accent-text);
  margin-right: 4px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
}

/* 点击区 24px，负边距把占位压回原来的 16px，标签宽度不变 */
.tab-close {
  font-size: 11px;
  color: var(--color-text-primary);
  opacity: 0;
  transition: all 0.15s ease;
  padding: 0;
  margin: -4px;
  border: none;
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  -webkit-app-region: no-drag;

  &:focus-visible {
    opacity: 1;
    outline: 2px solid var(--color-border-focus);
    outline-offset: -2px;
  }

  &:hover {
    opacity: 1;
    background: var(--color-danger-bg);
    color: var(--color-danger-text);
    transform: scale(1.1);
  }
}

.tab-item:hover .tab-close {
  opacity: 1;
}

.tab-pin {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--color-text-secondary);
}

/* 渐隐遮罩 */
.tabs-container::before,
.tabs-container::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  width: 0;
  pointer-events: none;
  transition: opacity var(--motion-fast) var(--easing-standard);
  opacity: 0;
}

/* 往标签栏自己的底色上渐隐，不是往黑上渐隐 ——
   写死的半透明黑只对深色底成立，浅色主题下是一道脏灰边 */
.tabs-container::before {
  left: 0;
  background: linear-gradient(to right, var(--color-bg-page), transparent);
}

.tabs-container::after {
  right: 0;
  background: linear-gradient(to left, var(--color-bg-page), transparent);
}

.tabs-container.show-left-fade::before {
  opacity: 1;
}
.tabs-container.show-right-fade::after {
  opacity: 1;
}

.more-button {
  -webkit-app-region: no-drag;
  border: none;
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
  padding: 0 6px;
  height: 32px;
  border-radius: 6px;
  transition:
    background 0.15s ease,
    color 0.15s ease;

  &:hover {
    background: var(--color-bg-surface-hover);
    color: var(--color-text-primary);
  }
}

.header-spacer {
  flex: 0 0 auto;
  min-width: 60px;
  height: 100%;
  -webkit-app-region: drag;
}

.window-controls {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  -webkit-app-region: no-drag;
}

.window-button {
  width: 36px;
  height: 32px;
  border: none;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: all var(--motion-fast) var(--easing-standard);
  border-radius: 0;

  // 12 而不是原来的 10：Phosphor 的墨迹占框比 antd 小约一成七，照搬 px 会变虚
  svg {
    width: 12px;
    height: 12px;
    opacity: 0.7;
    transition: opacity var(--motion-fast) var(--easing-standard);
  }

  &:hover {
    background: var(--color-bg-surface-hover);
    color: var(--color-text-primary);

    svg {
      opacity: 1;
    }
  }

  &:active {
    background: var(--color-bg-surface-hover);
  }

  &.close:hover {
    background: var(--color-danger-solid);
    color: var(--color-text-on-solid);

    svg {
      opacity: 1;
    }
  }

  &.close:active {
    background: var(--color-danger-solid);
  }
}

/* 当标签页很多时的响应式处理 */
@media (max-width: 1200px) {
  .tab-item {
    padding: 0 6px;
    margin-right: 2px;

    .tab-title {
      font-size: 12px;
      margin-right: 2px;
    }

    .tab-close {
      width: 14px;
      height: 14px;
      font-size: 12px;
      padding: 1px;
      margin: 0;
    }
  }
  .tab-home-icon {
    margin-right: 4px;
  }
}

@media (max-width: 900px) {
  .tab-item {
    padding: 0 4px;
    margin-right: 1px;
    min-width: 30px;

    .tab-title {
      font-size: 11px;
      margin-right: 1px;
    }

    .tab-close {
      width: 12px;
      height: 12px;
      font-size: 9px;
      padding: 1px;
    }
  }
  .tab-home-icon {
    margin-right: 3px;
  }
}

@media (max-width: 600px) {
  .tab-item {
    padding: 0 2px;
    margin-right: 0;
    min-width: 24px;

    .tab-title {
      font-size: 12px;
      margin-right: 0;
    }

    .tab-close {
      width: 10px;
      height: 10px;
      font-size: 8px;
      padding: 0;
    }
  }
  .tab-home-icon {
    margin-right: 2px;
  }
}
</style>
