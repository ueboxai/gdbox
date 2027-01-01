import type { SkyFrame, SkyInk, SkyRect, SkyTarget, SkyWindow } from '../../shared/sky'

/**
 * Sky 各部分之间的接口。每一部分只依赖这里，不互相 import 实现 ——
 * 快脑能在没有 Electron、没有 Godot 的测试里整套跑起来，靠的就是这一层。
 */

/** 模型正看着的画面中途不许看了：眼睛关了，或者编辑器窗口换了位置。它没写完的话不能当写完了用 */
export class ViewRevoked extends Error {}

/** 眼：持续看屏幕 */
export interface SkyEye {
  start(): Promise<void>
  stop(): void
  readonly running: boolean
  readonly viewSignal?: AbortSignal
  /** 最新一帧。刚启动还没有画面时是 undefined */
  latest(displayId?: number): SkyFrame | undefined
  /** 最近几秒里有变化的帧，从旧到新 */
  recent(sinceMs: number): SkyFrame[]
  /**
   * 等画面稳定：从 `since` 起出现过变化且安静了 `quietMs`，或者到了 `timeoutMs`。
   * 回 `changed: false` 表示动作之后屏幕根本没动 —— 多半没点到。
   * 眼睛关着、或者 `within` 那个窗口不在画面里时带 `blind`：没看到，不等于没变。
   */
  settle(options: {
    since: number
    /** 只认这一块（屏幕坐标）里的变化。别的窗口在动不算 */
    within?: SkyRect
    quietMs?: number
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<{ changed: boolean; blind?: boolean; frame?: SkyFrame }>
}

/** 认控件：名字 → 位置，位置 → 名字 */
export interface SkyFinder {
  windows(signal?: AbortSignal): Promise<SkyWindow[]>
  /** 某个点上是什么。认不出回 undefined */
  at(point: { x: number; y: number }, signal?: AbortSignal): Promise<SkyTarget | undefined>
  /**
   * 按名字找。`reveal` 为真时允许展开分组、切标签页、滚动到它，不改任何值。
   * 一个都没有回空数组；多个同名都回，由调用方决定问还是挑。
   */
  find(
    query: {
      name: string
      role?: string
      within?: string
      window?: SkyWindow
      reveal?: boolean
      /** 一个都没找到时，编辑器里名字最像的几个（路径） */
      near?: (paths: string[]) => void
    },
    signal?: AbortSignal
  ): Promise<SkyTarget[]>
  /** 同一个目标现在在哪。窗口动了、面板滚了用它跟；没了回 undefined */
  track(target: SkyTarget, signal?: AbortSignal): Promise<SkyTarget | undefined>
}

/** 笔：画在屏幕上，鼠标穿透 */
export interface SkyPen {
  /** 画一样东西。给了 `target` 就跟着它走，它消失就自动擦掉 */
  draw(ink: SkyInk, target?: SkyTarget): Promise<void>
  erase(id: string): void
  clear(): void
  /** 小光标飞到这里。到了才 resolve，好让用户先看到再动手 */
  fly(rect: SkyRect, label?: string): Promise<void>
  hideCursor(): void
  list(): SkyInk[]
}

export interface SkyActResult {
  ok: boolean
  /** 给模型看的一句话：做了什么、没做成是因为什么 */
  detail: string
  /** `sent`：发出去了但没人能证实，要看画面变没变才知道 */
  state?: 'done' | 'sent' | 'pending' | 'failed'
  /** 动的是哪一块：目标窗口的位置 */
  area?: SkyRect
}

/** 手：动界面。Godot 数据优先走 `SkyTools`，不走这里 */
export interface SkyHands {
  click(
    target: SkyTarget,
    options?: { button?: 'left' | 'right'; count?: number },
    signal?: AbortSignal
  ): Promise<SkyActResult>
  type(text: string, target: SkyTarget | undefined, signal?: AbortSignal): Promise<SkyActResult>
  /** 例如 `ctrl+s`、`delete` */
  press(chord: string, window: SkyWindow | undefined, signal?: AbortSignal): Promise<SkyActResult>
  scroll(
    window: SkyWindow | undefined,
    amount: { direction: 'up' | 'down' | 'left' | 'right'; pages: number },
    signal?: AbortSignal
  ): Promise<SkyActResult>
  drag(from: SkyTarget, to: SkyTarget, signal?: AbortSignal): Promise<SkyActResult>
  focus(window: SkyWindow, signal?: AbortSignal): Promise<SkyActResult>
}

/** 用户动了鼠标就让出来，停下来再继续 */
export interface SkyTakeover {
  /** Sky 自己要动真实鼠标时先报备，不然会把自己当成用户 */
  expect(point: { x: number; y: number }): void
  readonly userActive: boolean
  /** 正在操作哪个窗口。用户的鼠标进了它才算接手，在别的窗口里干活互不打扰 */
  guard(window: Pick<SkyWindow, 'pid' | 'windowId'>): void
  /** 要用真实鼠标、要切前台之前等用户的手停下。一直没停回 false */
  idle(signal?: AbortSignal): Promise<boolean>
  onTake(listener: () => void): () => void
  onRelease(listener: () => void): () => void
  start(): void
  stop(): void
}
