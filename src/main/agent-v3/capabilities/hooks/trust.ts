/**
 * 工程 hook 的信任记录：`<userData>/hook-trust.json`。
 *
 * 按工程信任，不按文件哈希：只记 `hooks.json` 的哈希挡不住同事改 `.py`，
 * 绑定每个脚本的哈希又会让每次 `git pull` 都弹窗（设计稿 5.2）。
 * 和 VS Code、Claude Code 的工作区信任同一个粒度。
 *
 * 信任与否跟权限档位无关：「全部放行」是用户对 agent 的授权，不等于信任每个拉下来的仓库。
 */

import { mkdir, readFile, writeFile } from 'fs/promises'
import { dirname, join, resolve } from 'path'

import type { HookTrust } from './engine'

type TrustFile = { projects: Record<string, 'trusted' | 'denied'> }

export function hookTrustPath(userDataDir: string): string {
  return join(userDataDir, 'hook-trust.json')
}

/** Windows 上路径大小写不敏感，同一个工程换个写法不该再问一次 */
function keyOf(projectRoot: string): string {
  const normalized = resolve(projectRoot)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

async function readTrustFile(path: string): Promise<TrustFile> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf-8'))
    const projects = (parsed as { projects?: unknown })?.projects
    if (projects && typeof projects === 'object' && !Array.isArray(projects)) {
      return { projects: projects as TrustFile['projects'] }
    }
  } catch {
    // 没有或读坏了：当作一个都没信任过，下次照常问
  }
  return { projects: {} }
}

export async function readHookTrust(path: string, projectRoot: string): Promise<HookTrust> {
  const value = (await readTrustFile(path)).projects[keyOf(projectRoot)]
  return value === 'trusted' || value === 'denied' ? value : undefined
}

/**
 * 同一个工程同时只问一次。并行工具调用一批十几个都会走到这里，
 * 不合并的话用户会被同一个问题连弹十几次
 */
const pending = new Map<string, Promise<HookTrust>>()

/**
 * 这个工程的 hook 能不能跑：表过态就照记录；没表过态且能问，就问一次并记下来。
 *
 * @param confirm 问用户。回 undefined 表示没能问到（窗口关了），不记，下次再问
 */
export async function resolveHookTrust(
  path: string,
  projectRoot: string,
  commands: readonly string[],
  confirm?: (projectRoot: string, commands: readonly string[]) => Promise<boolean | undefined>
): Promise<HookTrust> {
  const recorded = await readHookTrust(path, projectRoot)
  if (recorded || !confirm) return recorded
  const key = keyOf(projectRoot)
  const existing = pending.get(key)
  if (existing) return existing
  const asking = (async (): Promise<HookTrust> => {
    const answer = await confirm(projectRoot, commands)
    if (answer === undefined) return undefined
    const value = answer ? 'trusted' : 'denied'
    await writeHookTrust(path, projectRoot, value).catch(() => undefined)
    return value
  })()
  pending.set(key, asking)
  try {
    return await asking
  } finally {
    pending.delete(key)
  }
}

/** 表过态的全部工程，设置页列出来，让用户能撤销 */
export async function listHookTrust(
  path: string
): Promise<Array<{ projectRoot: string; trust: 'trusted' | 'denied' }>> {
  const { projects } = await readTrustFile(path)
  return Object.entries(projects)
    .filter(([, value]) => value === 'trusted' || value === 'denied')
    .map(([projectRoot, trust]) => ({ projectRoot, trust }))
}

export async function writeHookTrust(
  path: string,
  projectRoot: string,
  value: 'trusted' | 'denied' | undefined
): Promise<void> {
  const file = await readTrustFile(path)
  if (value) file.projects[keyOf(projectRoot)] = value
  else delete file.projects[keyOf(projectRoot)]
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(file, null, 2), 'utf-8')
}
