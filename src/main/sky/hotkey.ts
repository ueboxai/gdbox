/**
 * 按住快捷键说话。
 *
 * 系统只告诉我们「按下了」，不告诉「松开了」；但按住不放时键盘会自动重复，每次重复都会再来
 * 一下。所以：第一下算按下，之后不再来就是松开。首次重复最慢要等 1 秒（系统设置里最慢那档），
 * 重复起来之后约 31 毫秒一次。
 */
const FIRST_REPEAT_MS = 1_100
const REPEAT_MS = 200

export class HoldKey {
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly on: { press: () => void; release: () => void }) {}

  fire(): void {
    const held = this.timer !== undefined
    clearTimeout(this.timer)
    this.timer = setTimeout(
      () => {
        this.timer = undefined
        this.on.release()
      },
      held ? REPEAT_MS : FIRST_REPEAT_MS
    )
    if (!held) this.on.press()
  }
}
