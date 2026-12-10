/**
 * 发布试玩的项目级设置，存在用户数据目录的 playtest-prefs.json。
 *
 * 目前只有一项：手机上要不要加触屏按键。默认加，只记关掉了的项目（按 projectKey）。
 */

import { app } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { projectKey } from './service'

interface Prefs {
  touchControlsOff: string[]
}

const file = (): string => join(app.getPath('userData'), 'playtest-prefs.json')

async function read(): Promise<Prefs> {
  try {
    const data = JSON.parse(await readFile(file(), 'utf8')) as Partial<Prefs>
    return { touchControlsOff: Array.isArray(data.touchControlsOff) ? data.touchControlsOff : [] }
  } catch {
    return { touchControlsOff: [] }
  }
}

export async function touchControlsFor(projectPath: string): Promise<boolean> {
  return !(await read()).touchControlsOff.includes(projectKey(projectPath))
}

export async function setTouchControls(projectPath: string, on: boolean): Promise<void> {
  const prefs = await read()
  const key = projectKey(projectPath)
  const off = new Set(prefs.touchControlsOff)
  if (on) off.delete(key)
  else off.add(key)
  await writeFile(file(), JSON.stringify({ ...prefs, touchControlsOff: [...off] }, null, 2), 'utf8')
}
