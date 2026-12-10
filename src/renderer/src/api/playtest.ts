/**
 * 发布试玩（项目右键）。
 *
 * 每个调用都是用户点一下发一次；失败（没连 Box Plan、超额度、导出失败）写在返回值的 `error` 里，
 * 弹窗按错误码给出说法，所以不走 unwrapResult。
 */

import type {
  PlaytestGame,
  PlaytestOverview,
  PlaytestProgress,
  PlaytestProjectState,
  PlaytestResult
} from '@core/shared/playtest'

export const playtestAPI = {
  state(projectPath: string): Promise<PlaytestResult<PlaytestProjectState>> {
    return window.api.playtest.state(projectPath)
  },
  overview(): Promise<PlaytestResult<PlaytestOverview>> {
    return window.api.playtest.overview()
  },
  running(projectPath: string): Promise<boolean> {
    return window.api.playtest.running(projectPath)
  },
  publish(
    projectPath: string,
    title: string,
    note?: string
  ): Promise<PlaytestResult<PlaytestGame>> {
    return window.api.playtest.publish(projectPath, title, note)
  },
  cancel(projectPath: string): Promise<void> {
    return window.api.playtest.cancel(projectPath)
  },
  rollback(gameId: string, versionId: string): Promise<PlaytestResult<PlaytestGame>> {
    return window.api.playtest.rollback(gameId, versionId)
  },
  rotate(gameId: string): Promise<PlaytestResult<PlaytestGame>> {
    return window.api.playtest.rotate(gameId)
  },
  acceptRules(version: string): Promise<PlaytestResult<null>> {
    return window.api.playtest.acceptRules(version)
  },
  pause(gameId: string): Promise<PlaytestResult<PlaytestGame>> {
    return window.api.playtest.pause(gameId)
  },
  resume(gameId: string): Promise<PlaytestResult<PlaytestGame>> {
    return window.api.playtest.resume(gameId)
  },
  stop(gameId: string): Promise<PlaytestResult<null>> {
    return window.api.playtest.stop(gameId)
  },
  touchControls(projectPath: string): Promise<boolean> {
    return window.api.playtest.touchControls(projectPath)
  },
  setTouchControls(projectPath: string, on: boolean): Promise<void> {
    return window.api.playtest.setTouchControls(projectPath, on)
  },
  onProgress(handler: (progress: PlaytestProgress) => void): () => void {
    return window.api.playtest.onProgress(handler)
  }
}
