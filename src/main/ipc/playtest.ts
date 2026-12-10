/**
 * 发布试玩 IPC（实现见 `playtest/service.ts`）。
 *
 * 每个调用回 `{ ok, data | error }`，不抛错。发布过程中推 `playtest:progress` 给所有窗口，
 * 弹窗关了再打开也能接上进度。
 */

import { ipcMain } from 'electron'

import { broadcastProgress, playtests } from '../playtest/instance'
import { setTouchControls, touchControlsFor } from '../playtest/prefs'
import { projectDirOf } from '../services/project/openProject'

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
/** 界面给的可能是 project.godot 的路径，服务按项目目录算 */
const dirOf = (value: unknown): string => (text(value) ? projectDirOf(text(value)) : '')

export function registerPlaytestIPC(): void {
  ipcMain.handle('playtest:state', (_event, projectPath: unknown) =>
    playtests().state(dirOf(projectPath))
  )
  ipcMain.handle('playtest:overview', () => playtests().overview())
  ipcMain.handle('playtest:running', (_event, projectPath: unknown) =>
    playtests().isRunning(dirOf(projectPath))
  )
  ipcMain.handle(
    'playtest:publish',
    async (_event, projectPath: unknown, title: unknown, note: unknown) => {
      const dir = dirOf(projectPath)
      return playtests().publish(
        dir,
        text(title) || 'Game',
        // 进度里带回界面给的原路径，弹窗按它认是不是自己这个项目
        (progress) => broadcastProgress(text(projectPath), progress),
        { note: text(note), touchControls: await touchControlsFor(dir) }
      )
    }
  )
  ipcMain.handle('playtest:cancel', (_event, projectPath: unknown) => {
    playtests().cancel(dirOf(projectPath))
  })
  ipcMain.handle('playtest:rollback', (_event, gameId: unknown, versionId: unknown) =>
    playtests().rollback(text(gameId), text(versionId))
  )
  ipcMain.handle('playtest:rotate', (_event, gameId: unknown) => playtests().rotate(text(gameId)))
  ipcMain.handle('playtest:acceptRules', (_event, version: unknown) =>
    playtests().acceptRules(text(version))
  )
  ipcMain.handle('playtest:pause', (_event, gameId: unknown) => playtests().pause(text(gameId)))
  ipcMain.handle('playtest:resume', (_event, gameId: unknown) => playtests().resume(text(gameId)))
  ipcMain.handle('playtest:stop', (_event, gameId: unknown) => playtests().stop(text(gameId)))
  ipcMain.handle('playtest:touchControls', (_event, projectPath: unknown) =>
    touchControlsFor(dirOf(projectPath))
  )
  ipcMain.handle('playtest:setTouchControls', (_event, projectPath: unknown, on: unknown) =>
    setTouchControls(dirOf(projectPath), on !== false)
  )
}
