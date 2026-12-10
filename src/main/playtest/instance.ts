/**
 * 发布试玩的进程内单例：界面（ipc/playtest.ts）和助手工具（publish_playtest）共用一份，
 * 同一个项目不会被两边同时发布，进度也都推给界面。
 */

import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'

import type { PlaytestProgress } from '../../shared/playtest'
import { PLAYTEST_API_ORIGIN } from '../ai/creatorPlan/endpoint'
import { planConnection } from '../ai/creatorPlan/refresh'
import { appSettingsManager } from '../appSettingsManager'
import { locateGodot } from '../godot/locate'
import { checkWebBuild } from './selfCheck'
import { PlaytestService } from './service'

let service: PlaytestService | null = null

export function playtests(): PlaytestService {
  service ??= new PlaytestService({
    apiKey: async () => (await planConnection())?.apiKey ?? null,
    apiOrigin: PLAYTEST_API_ORIGIN,
    godot: () =>
      locateGodot(
        appSettingsManager.getGodotPath() || undefined,
        appSettingsManager.getGodotEngines()
      ),
    templateCache: join(app.getPath('userData'), 'godot-web-templates'),
    checkWebBuild
  })
  return service
}

/** 进度推给所有窗口。`projectPath` 用界面认得的那个路径，弹窗按它认是不是自己这个项目 */
export function broadcastProgress(projectPath: string, progress: PlaytestProgress): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('playtest:progress', { ...progress, projectPath })
    }
  }
}
