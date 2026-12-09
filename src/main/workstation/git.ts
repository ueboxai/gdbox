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
  /**
   * 令牌只发给这个地址（`http.<url>.extraHeader`）。远端被改成别的地址、或者跳转到别处时，
   * git 不会把令牌带过去。带了 token 就必须给
   */
  tokenUrl?: string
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
    if (!options.tokenUrl) throw new Error('tokenUrl is required with token')
    env.GIT_CONFIG_COUNT = '2'
    env.GIT_CONFIG_KEY_1 = `http.${options.tokenUrl}.extraHeader`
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

/**
 * 有没有做到一半的合并、变基、拣选、还原。这时候替用户 `add -A` 再提交，
 * 会把带冲突标记的文件当成已解决，直接结束用户自己的合并
 */
export async function unfinishedOperation(cwd: string): Promise<boolean> {
  if ((await mustGit(cwd, ['ls-files', '--unmerged'])).length > 0) return true
  for (const marker of [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply'
  ]) {
    const path = (await mustGit(cwd, ['rev-parse', '--git-path', marker])).trim()
    if (existsSync(resolve(cwd, path))) return true
  }
  return false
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

/** 文件名一看就是凭据的 */
const SECRET_NAMES = [
  /(^|\/)\.env(\.[^/]*)?$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/i,
  /\.(pem|p12|pfx|keystore|jks)$/i,
  /(^|\/)(credentials|secrets?)\.(json|ya?ml|toml|ini|cfg)$/i,
  /(^|\/)export_credentials\.cfg$/i
]

/** 内容里的常见令牌格式。宁可漏报也不乱报：误报一多，用户就不看了 */
const SECRET_CONTENT =
  '-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{20,}|' +
  'gh[pousr]_[A-Za-z0-9]{30,}|xox[abpr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}'

/** 还没提交、下一次 `add -A` 会带上的文件：改过的、新加的（不含被忽略的）、已暂存的 */
async function pendingFiles(cwd: string): Promise<string[]> {
  const split = (out: string): string[] => out.split('\0').filter(Boolean)
  const worktree = split(
    await mustGit(cwd, ['ls-files', '-z', '--modified', '--others', '--exclude-standard'])
  )
  const staged = (await head(cwd))
    ? split(await mustGit(cwd, ['diff', '--cached', '--name-only', '-z']))
    : split(await mustGit(cwd, ['ls-files', '-z', '--cached']))
  return [...new Set([...worktree, ...staged])]
}

/**
 * 这次要推送的内容里（含历史）疑似凭据的文件。
 *
 * `.gitignore` 管不了已经提交过的文件：用户早就删掉的密钥还在旧提交里，推上去照样传走。
 * 所以扫的是 `remote` 上还没有的全部提交，而不只是当前文件（设计稿第 9 节「上传」）；
 * 还没提交的改动也一起扫，在替用户提交之前就停下。返回去重后的路径，没有就是空数组。
 */
export async function findSecrets(cwd: string, remote: string | null): Promise<string[]> {
  // 没有远端（推给一个新建的空工作台）就扫全部历史
  const notOnRemote = remote ? ['--not', `--remotes=${remote}`] : []
  const found = new Set<string>()
  const named = (path: string): void => {
    if (path && SECRET_NAMES.some((pattern) => pattern.test(path))) found.add(path)
  }

  const pending = await pendingFiles(cwd)
  pending.forEach(named)
  for (let i = 0; i < pending.length; i += 100) {
    const hits = await git(cwd, [
      'grep',
      '--untracked',
      '-I',
      '-l',
      '-E',
      '-e',
      SECRET_CONTENT,
      '--',
      ...pending.slice(i, i + 100)
    ])
    for (const path of hits.stdout.split('\n')) if (path) found.add(path)
  }

  // 新建的仓库还没有提交，没有历史可扫
  const listed = (await head(cwd)) ? await git(cwd, ['rev-list', 'HEAD', ...notOnRemote]) : null
  const commits = listed?.code === 0 ? listed.stdout.split('\n').filter(Boolean) : []
  if (!commits.length) return [...found].sort()

  const names = await mustGit(cwd, ['log', '--name-only', '--format=', 'HEAD', ...notOnRemote])
  names.split('\n').forEach(named)
  // 一次给 git grep 的提交别太多，命令行有长度上限
  for (let i = 0; i < commits.length; i += 100) {
    const hits = await git(cwd, [
      'grep',
      '-I',
      '-l',
      '-E',
      // 规则以 - 开头，不用 -e 会被当成选项
      '-e',
      SECRET_CONTENT,
      ...commits.slice(i, i + 100)
    ])
    // 输出是「提交:路径」
    for (const line of hits.stdout.split('\n')) {
      const path = line.slice(line.indexOf(':') + 1)
      if (line && path) found.add(path)
    }
  }
  return [...found].sort()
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
