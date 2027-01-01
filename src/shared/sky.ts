import type { ModelBinding } from './aiProvider'
/**
 * Sky 各部分共用的数据形状。设计见 docs/Sky完整能力计划-2026-12-28.md。
 *
 * 坐标只有一种：**屏幕物理像素**（多显示器虚拟桌面，左边和上边的屏可以是负数）。
 * Godot 插件、桌面驱动和鼠标位置都用它；只有画到 Electron 窗口上那一步才换算成 DIP。
 */

export interface SkyRect {
  x: number
  y: number
  width: number
  height: number
}

/** 目标是从哪儿认出来的。前面的比后面的准 */
export type SkyTargetSource = 'ue' | 'uia' | 'ocr' | 'vision'

/** 屏幕上一个能指、能点的东西 */
export interface SkyTarget {
  /** 同一来源里稳定的编号：Godot 是插件给的句柄，其余是当次观察的编号 */
  id: string
  source: SkyTargetSource
  name: string
  /** button / checkbox / combo / text / menu / tab / property / node / pin / … */
  role: string
  /** 当前值（勾没勾、下拉选中项、输入框内容） */
  value?: string
  /** 从外到内的位置，例如「细节 > 碰撞 > 模拟生成命中事件」 */
  path?: string
  rect: SkyRect
  pid?: number
  windowId?: number
  /** 有这个控件，但窗口被别的程序挡着，要先切到前面 */
  covered?: boolean
  /** 名字里只是带着要找的字（要「保存」找到「保存全部」），动手前得先确认 */
  partial?: boolean
  /** 按画面上的点指的，这个点在编辑器里 */
  editor?: boolean
}

export interface SkyWindow {
  pid: number
  windowId: number
  app: string
  title: string
  bounds: SkyRect
  minimized: boolean
  visible: boolean
  /** 越大越靠前。系统没给时是 null，不许按数组顺序猜 */
  z: number | null
}

/** 一帧画面。只在内存里，不存盘 */
export interface SkyFrame {
  id: number
  at: number
  displayId: number
  /** 图片像素 */
  width: number
  height: number
  /** 这张图对应的屏幕区域 */
  bounds: SkyRect
  jpeg: Uint8Array
  /** 和上一帧相比变了多大一块，0~1 */
  changed: number
}

export type SkyInkKind =
  | 'circle'
  | 'box'
  | 'arrow'
  | 'step'
  | 'label'
  | 'card'
  | 'highlight'
  | 'pen'

/** 画在屏幕上的一样东西 */
export interface SkyInk {
  /** 同一个编号再画一次就是挪过去 */
  id: string
  kind: SkyInkKind
  /** 圈、框、荧光笔围住的区域；箭头、编号、标签、卡片指着的区域 */
  rect: SkyRect
  text?: string
  /** 步骤编号 */
  step?: number
  /** 手绘的折线，屏幕物理像素 */
  points?: { x: number; y: number }[]
  /** 不自动消失，直到擦掉 */
  keep?: boolean
}

/** 浮条上的一眼状态 */
export type SkyPhase = 'off' | 'idle' | 'listening' | 'thinking' | 'acting' | 'paused' | 'error'

/** 主进程发给主窗口的：字幕、状态、要交给盒子助手的活 */
export type SkyEvent =
  | { type: 'say'; text: string }
  | { type: 'phase'; phase: SkyPhase }
  | { type: 'countdown'; text: string; left: number }
  | { type: 'dispatch'; id: number; name: string; text: string }
  | { type: 'stop-tasks' }

export interface SkySettings {
  /** 一直开麦，还是按住快捷键才收音 */
  micMode: 'open' | 'hold'
  /** `fast`：小光标不等飞到就动手 */
  speed: 'normal' | 'fast'
  scope: 'screen' | 'editor'
  /** 录屏软件拍不拍得到屏幕上的标记 */
  showInRecording: boolean
  /** 看屏幕、听指令、动手用的模型。null 是自动挑最快的 */
  lookModel: ModelBinding | null
  /** 交出去的活用的模型。null 是跟对话里选的一样 */
  workModel: ModelBinding | null
}

export const DEFAULT_SKY_SETTINGS: SkySettings = {
  micMode: 'open',
  speed: 'normal',
  scope: 'screen',
  showInRecording: false,
  lookModel: null,
  workModel: null
}

/** 读到的设置只认写死的那几个值，其余按默认 */
function binding(value: unknown): ModelBinding | null {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const { providerId, modelId } = raw
  return typeof providerId === 'string' && providerId && typeof modelId === 'string' && modelId
    ? { providerId, modelId }
    : null
}

export function normalizeSkySettings(value: unknown): SkySettings {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  return {
    micMode: raw.micMode === 'hold' ? 'hold' : 'open',
    speed: raw.speed === 'fast' ? 'fast' : 'normal',
    scope: raw.scope === 'editor' ? 'editor' : 'screen',
    showInRecording: raw.showInRecording === true,
    lookModel: binding(raw.lookModel),
    workModel: binding(raw.workModel)
  }
}

export interface SkyMemory {
  id: string
  text: string
  /** 只在这个工程里算数。没有就是到处都算数 */
  project?: string
  at: number
}

export interface SkyRoutine {
  name: string
  steps: string
  project?: string
  at: number
}

export interface SkyMemoryView {
  memories: SkyMemory[]
  routines: SkyRoutine[]
}
