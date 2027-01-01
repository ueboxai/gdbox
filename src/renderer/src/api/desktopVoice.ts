import { unwrapResult } from '@renderer/common/utils'
import type { SkyEvent, SkyMemoryView } from '@core/shared/sky'

export const desktopVoiceAPI = {
  async open(model?: { providerId: string; modelId: string }, projectPath?: string): Promise<void> {
    unwrapResult(
      await window.api.realtimeVoice.openDesktop(
        // 只取这两个字段：store 里那份是响应式对象，整个传会过不了 IPC
        model && { providerId: model.providerId, modelId: model.modelId },
        projectPath
      )
    )
  },
  enabled: (): boolean => window.api.realtimeVoice?.desktopEnabled === true,
  draw: (view: import('@core/shared/voiceOverlay').VoiceOverlayView): void =>
    window.api.realtimeVoice.desktopView(view),
  onAction: (
    handler: (action: import('@core/shared/voiceOverlay').VoiceOverlayCommand) => void
  ): (() => void) => window.api.realtimeVoice.onDesktopAction(handler)
}

export const skyAPI = {
  onEvent: (handler: (event: SkyEvent) => void): (() => void) => window.api.sky.onEvent(handler),
  onLaunch: (handler: () => void): (() => void) => window.api.sky.onLaunch(handler),
  dispatched: (id: number, ok: boolean, detail: string): void =>
    window.api.sky.dispatched(id, ok, detail),
  async memory(): Promise<SkyMemoryView> {
    return unwrapResult(await window.api.sky.memory())
  },
  async editMemory(id: string, text: string): Promise<void> {
    unwrapResult(await window.api.sky.editMemory(id, text))
  },
  async clearMemory(): Promise<void> {
    unwrapResult(await window.api.sky.clearMemory())
  },
  async forgetRoutine(name: string, project?: string): Promise<void> {
    unwrapResult(await window.api.sky.forgetRoutine(name, project))
  }
}
