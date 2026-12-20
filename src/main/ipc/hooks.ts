/**
 * 设置页「Hook」分区的后端：列出个人 hook 和表过态的工程，打开个人配置，撤销对一个工程的表态。
 *
 * hook 本身是用户写在 `hooks.json` 里的东西，盘上那份是唯一真相源（AGENTS.md 硬规则 10）。
 * 这里不提供增删改：改 hook 就是改那个文件，界面只给「打开它」。
 */

import { app, ipcMain, shell } from 'electron'
import { access, mkdir, readFile, writeFile } from 'fs/promises'
import { dirname } from 'path'

import { parseHooksConfig, personalHooksPath } from '../agent-v3/capabilities/hooks/config'
import { hookTrustPath, listHookTrust, writeHookTrust } from '../agent-v3/capabilities/hooks/trust'

export interface HookListItem {
  event: string
  matcher?: string
  command: string
}

export interface HooksOverview {
  personalPath: string
  hooks: HookListItem[]
  errors: string[]
  projects: Array<{ projectRoot: string; trust: 'trusted' | 'denied' }>
}

async function readPersonal(path: string): Promise<{ hooks: HookListItem[]; errors: string[] }> {
  let text: string
  try {
    text = await readFile(path, 'utf-8')
  } catch {
    return { hooks: [], errors: [] }
  }
  const config = parseHooksConfig(text, 'personal', path)
  return {
    hooks: config.hooks.map((hook) => ({
      event: hook.event,
      ...(hook.matcherSource ? { matcher: hook.matcherSource } : {}),
      command: hook.command
    })),
    errors: config.errors
  }
}

export function registerHooksIPC(): void {
  ipcMain.handle('hooks:overview', async (): Promise<HooksOverview> => {
    const userData = app.getPath('userData')
    const personalPath = personalHooksPath(userData)
    const personal = await readPersonal(personalPath)
    return {
      personalPath,
      ...personal,
      projects: await listHookTrust(hookTrustPath(userData))
    }
  })

  /** 打开个人配置。还没有就先建一份空的，不然「打开」点了没反应 */
  ipcMain.handle('hooks:open-personal', async () => {
    const path = personalHooksPath(app.getPath('userData'))
    try {
      await access(path)
    } catch {
      try {
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, JSON.stringify({ hooks: {} }, null, 2), 'utf-8')
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    const failure = await shell.openPath(path)
    return failure ? { success: false, error: failure } : { success: true }
  })

  /** 撤销对一个工程的表态：下次这个工程的 hook 要跑时重新问 */
  ipcMain.handle('hooks:forget-trust', async (_event, projectRoot: unknown) => {
    if (typeof projectRoot !== 'string' || !projectRoot) {
      return { success: false, error: '工程路径无效' }
    }
    try {
      await writeHookTrust(hookTrustPath(app.getPath('userData')), projectRoot, undefined)
      return { success: true }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}
