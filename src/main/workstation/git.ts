/**
 * 云端工作台的 Git：runner 和桌面端共用。
 *
 * 用系统装的 git。服务器凭据走环境变量里的 `http.extraHeader`（GIT_CONFIG_COUNT 那一套），
 * 不进命令行参数（别的进程看得到），也不写进仓库配置（会跟着仓库被拷走）。
 *
 * 分支：`main` 是用户的，`workstation` 是工作台的。规矩由服务器的 pre-receive 钩子把关，
 * 见 `apps/cloud-bot/repos.py`。
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export const WORK_BRANCH = 'workstation'
export const MAIN_BRANCH = 'main'

export interface GitResult {
  code: number
  stdout: string
  stderr: string
}

export class GitMissing extends Error {
  constructor() {
    super('gitMissing')
  }
}

export interface GitOptions {
  token?: string
  /** 提交署名。runner 用「GDBox 工作台」，桌面端用用户自己的 git 配置（不传） */
  author?: { name: string; email: string }
}

export function git(cwd: string, args: string[], options: GitOptions = {}): Promise<GitResult> {
  // 服务器的凭据只有设备令牌这一种。清掉用户机器上的凭据助手（Windows 上是
  // Git Credential Manager）：否则令牌失效时 git 会弹出账号密码框，而不是如实报「登录失效」
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: ''
  }
  if (options.token) {
    env.GIT_CONFIG_COUNT = '2'
    env.GIT_CONFIG_KEY_1 = 'http.extraHeader'
    env.GIT_CONFIG_VALUE_1 = `Authorization: Bearer ${options.token}`
  }
  if (options.author) {
    env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = options.author.name
    env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = options.author.email
  }
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, env, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
          reject(new GitMissing())
          return
        }
        const code = error ? Number((error as { code?: unknown }).code ?? 1) || 1 : 0
        resolve({ code, stdout: String(stdout), stderr: String(stderr) })
      }
    )
  })
}

/** 跑一条必须成功的 git 命令；失败抛出带 stderr 的错误 */
export async function mustGit(
  cwd: string,
  args: string[],
  options: GitOptions = {}
): Promise<string> {
  const result = await git(cwd, args, options)
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || `git ${args[0]} 失败`)
  }
  return result.stdout.trim()
}

/**
 * 这个目录自己是不是一个仓库的根。
 *
 * - `own`：是，可以直接用。
 * - `none`：不在任何仓库里。
 * - `inside`：在别的仓库里面（`top` 是那个仓库的根）。这时绝不能在这里跑 add/commit/push ——
 *   动的是外面那个仓库，会把别的东西一起提交、推走。
 */
export async function repoRoot(
  dir: string
): Promise<{ kind: 'own' | 'none' } | { kind: 'inside'; top: string }> {
  const result = await git(dir, ['rev-parse', '--show-toplevel'])
  if (result.code !== 0) return { kind: 'none' }
  const top = result.stdout.trim()
  const norm = (p: string): string => {
    const n = resolve(p).replace(/\\/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? n.toLowerCase() : n
  }
  return norm(top) === norm(dir) ? { kind: 'own' } : { kind: 'inside', top }
}

export async function hasRef(cwd: string, ref: string): Promise<boolean> {
  return (await git(cwd, ['rev-parse', '--verify', '--quiet', ref])).code === 0
}

export async function head(cwd: string): Promise<string | null> {
  const result = await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'])
  return result.code === 0 ? result.stdout.trim() : null
}

/** 工作区里有没有没提交的改动（含新文件） */
export async function isDirty(cwd: string): Promise<boolean> {
  return (await mustGit(cwd, ['status', '--porcelain'])).length > 0
}

/** 合并冲突的文件 */
export async function conflictedFiles(cwd: string): Promise<string[]> {
  const out = await mustGit(cwd, ['diff', '--name-only', '--diff-filter=U'])
  return out ? out.split('\n') : []
}

/** Godot 的编辑器缓存不进仓库。没有 .gitignore 就建一个，有就补上这一行 */
export async function ensureGodotIgnore(dir: string): Promise<void> {
  const path = join(dir, '.gitignore')
  const current = existsSync(path) ? await readFile(path, 'utf8') : ''
  if (
    current.split(/\r?\n/).some((line) => line.trim() === '.godot/' || line.trim() === '/.godot/')
  )
    return
  await writeFile(path, `${current}${current && !current.endsWith('\n') ? '\n' : ''}.godot/\n`)
}

export async function isEmptyDir(dir: string): Promise<boolean> {
  if (!existsSync(dir)) return true
  return (await readdir(dir)).length === 0
}

/** 提交工作区里的全部改动；没有改动就什么都不做，返回 null */
export async function commitAll(
  cwd: string,
  message: string,
  options: GitOptions = {}
): Promise<string | null> {
  await mustGit(cwd, ['add', '-A'], options)
  if ((await git(cwd, ['diff', '--cached', '--quiet'], options)).code === 0) return null
  await mustGit(cwd, ['commit', '-q', '-m', message], options)
  return mustGit(cwd, ['rev-parse', 'HEAD'], options)
}
