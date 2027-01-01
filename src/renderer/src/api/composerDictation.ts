/**
 * 语音热键 → 对话输入框的听写。
 *
 * 都是即发即忘的通知，没有要解包的结果，所以不走 `unwrapResult`。
 * 拿不到桥（单测、浏览器预览）就当没有热键，点按钮照样能听写。
 */
const bridge = (): Window['api']['composerDictation'] | undefined => window.api?.composerDictation

export const composerDictationAPI = {
  setReady(ready: boolean): void {
    bridge()?.setReady(ready)
  },
  released(): void {
    bridge()?.released()
  },
  onToggle(handler: () => void): () => void {
    return bridge()?.onToggle(handler) ?? (() => {})
  },
  onHold(handler: () => void): () => void {
    return bridge()?.onHold(handler) ?? (() => {})
  },
  onHidden(handler: () => void): () => void {
    return bridge()?.onHidden(handler) ?? (() => {})
  }
}
