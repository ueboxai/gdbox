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

/**
 * 0.3.4 及以前导出时，临时副本会被 GDBox Link 连回来、登记进「我的项目」（现在导出前关掉了插件）。
 * 启动后把这类记录删掉：只删库里的记录，路径在系统临时目录、本来就会被清掉
 */
async function removePlaytestCopies(): Promise<void> {
  const { getPublicDatabase } = await import('../sqliteDataBase')
  const { deleteProjectByKey, getAllProjects } = await import('../sqliteDataBase/models/project')
  const { isPlaytestCopy } = await import('../services/project/autoRegister')
  const db = getPublicDatabase()
  for (const project of getAllProjects(db)) {
    if (project.projectPath && isPlaytestCopy(project.projectPath)) {
      deleteProjectByKey(db, project.projectKey)
    }
  }
}

export function registerPlaytestIPC(): void {
  // 等数据库就绪；失败了下次启动再删，不影响别的
  setTimeout(() => void removePlaytestCopies().catch(() => {}), 15_000)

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
