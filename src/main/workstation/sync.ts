/**
 * 本地项目和云端工作台之间的同步（设计稿第 9 节）。
 *
 * - 交给工作台：没有 Git 就替用户建一个，提交当前文件，推到服务器的 `main`。
 * - 上传本地改动：先把没提交的改动提交掉，再推 `main`。
 * - 查看并合并云端改动：把服务器的 `workstation` 分支合进当前分支；有冲突就不合，
 *   原样退回并列出文件，让用户决定。
 * - 下载到本机：先告诉服务器「有本地副本了」（之后工作台不再自己动 `main`），再克隆。
 *
 * 服务器在本机仓库里的远端叫 `gdbox-workstation`，不动用户自己的 `origin`。
 * 哪个本地项目对应哪个工作台，记在 userData 的 workstation-projects.json。
 */

import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

import type { WorkstationResult } from '../../shared/workstation'
import type { WorkstationClient } from './client'
import {
  commitAll,
  conflictedFiles,
  ensureGodotIgnore,
  git,
  GitMissing,
  head,
  isDirty,
  mustGit,
  repoRoot,
  WORK_BRANCH,
  MAIN_BRANCH,
  type GitOptions
} from './git'

export const REMOTE = 'gdbox-workstation'
const FALLBACK_AUTHOR = { name: 'GDBox', email: 'gdbox@localhost.invalid' }

export interface ProjectLink {
  projectPath: string
  workstation: string
}

export interface MergeOutcome {
  merged: boolean
  /** 有冲突时冲突的文件；没合并 */
  conflicts: string[]
}

function key(path: string): string {
  const normalized = resolve(path).replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

export class ProjectSync {
  constructor(
    private readonly client: WorkstationClient,
    private readonly linksPath: string
  ) {}

  async links(): Promise<ProjectLink[]> {
    try {
      const raw = JSON.parse(await readFile(this.linksPath, 'utf8')) as unknown
      return Array.isArray(raw)
        ? raw.filter(
            (l): l is ProjectLink =>
              typeof l?.projectPath === 'string' && typeof l?.workstation === 'string'
          )
        : []
    } catch {
      return []
    }
  }

  async linkOf(projectPath: string): Promise<string | null> {
    return (
      (await this.links()).find((l) => key(l.projectPath) === key(projectPath))?.workstation ?? null
    )
  }

  private async link(projectPath: string, workstation: string): Promise<void> {
    const rest = (await this.links()).filter((l) => key(l.projectPath) !== key(projectPath))
    await writeFile(
      this.linksPath,
      JSON.stringify([...rest, { projectPath, workstation }], null, 2)
    )
  }

  /** 用户自己配了 git 署名就用他的，没配就署 GDBox，免得提交直接失败 */
  private async author(dir: string): Promise<GitOptions['author']> {
    const email = await git(dir, ['config', 'user.email'])
    return email.code === 0 && email.stdout.trim() ? undefined : FALLBACK_AUTHOR
  }

  private async access(workstation: string): Promise<{ url: string; token: string }> {
    const access = await this.client.repoAccess(workstation)
    if (!access) throw new Error('loggedOut')
    return access
  }

  private async run<T>(work: () => Promise<T>): Promise<WorkstationResult<T>> {
    try {
      return { ok: true, data: await work() }
    } catch (error) {
      if (error instanceof GitMissing) return { ok: false, error: 'gitMissing' }
      return { ok: false, error: (error as Error).message }
    }
  }

  /** 保证是个有提交的 Git 仓库，没提交的改动先提交掉 */
  private async snapshot(dir: string, message: string): Promise<void> {
    const root = await repoRoot(dir)
    // 项目在别的仓库里面：不在这里提交和推送，那会把外面整个仓库带走
    if (root.kind === 'inside') throw new Error(`insideAnotherRepo:${root.top}`)
    if (root.kind === 'none') {
      await mustGit(dir, ['init', '-q', `--initial-branch=${MAIN_BRANCH}`])
    }
    await ensureGodotIgnore(dir)
    const author = await this.author(dir)
    if ((await isDirty(dir)) || !(await head(dir))) {
      await commitAll(dir, message, { author })
    }
  }

  private async pushMain(dir: string, workstation: string): Promise<void> {
    const { url, token } = await this.access(workstation)
    const remotes = (await mustGit(dir, ['remote'])).split('\n')
    await mustGit(
      dir,
      remotes.includes(REMOTE) ? ['remote', 'set-url', REMOTE, url] : ['remote', 'add', REMOTE, url]
    )
    const pushed = await git(dir, ['push', '-q', REMOTE, `HEAD:refs/heads/${MAIN_BRANCH}`], {
      token
    })
    if (pushed.code !== 0) {
      throw new Error(
        /non-fast-forward|fetch first|rejected/.test(pushed.stderr)
          ? 'mainDiverged'
          : pushed.stderr.trim()
      )
    }
  }

  handOver(projectPath: string): Promise<WorkstationResult<{ workstation: string }>> {
    return this.run(async () => {
      const existing = await this.linkOf(projectPath)
      if (existing) return { workstation: existing }
      await this.snapshot(projectPath, '交给工作台')
      const created = await this.client.create(basename(projectPath), true)
      if (!created.ok) throw new Error(created.error)
      await this.pushMain(projectPath, created.data.id)
      await this.link(projectPath, created.data.id)
      return { workstation: created.data.id }
    })
  }

  upload(projectPath: string): Promise<WorkstationResult<{ workstation: string }>> {
    return this.run(async () => {
      const workstation = await this.linkOf(projectPath)
      if (!workstation) throw new Error('notLinked')
      await this.snapshot(projectPath, '上传到工作台')
      await this.pushMain(projectPath, workstation)
      return { workstation }
    })
  }

  mergeChanges(projectPath: string): Promise<WorkstationResult<MergeOutcome>> {
    return this.run(async () => {
      const workstation = await this.linkOf(projectPath)
      if (!workstation) throw new Error('notLinked')
      const { url, token } = await this.access(workstation)
      await this.snapshot(projectPath, '合并云端改动前的本地改动')
      const remotes = (await mustGit(projectPath, ['remote'])).split('\n')
      if (!remotes.includes(REMOTE)) await mustGit(projectPath, ['remote', 'add', REMOTE, url])
      await mustGit(projectPath, ['fetch', '-q', REMOTE], { token })
      const author = await this.author(projectPath)
      const merged = await git(
        projectPath,
        ['merge', '-q', '--no-edit', `${REMOTE}/${WORK_BRANCH}`],
        {
          author
        }
      )
      if (merged.code === 0) return { merged: true, conflicts: [] }
      const conflicts = await conflictedFiles(projectPath)
      await git(projectPath, ['merge', '--abort'])
      if (!conflicts.length) throw new Error(merged.stderr.trim() || 'mergeFailed')
      return { merged: false, conflicts }
    })
  }

  download(
    workstation: string,
    parentDir: string,
    name: string
  ): Promise<WorkstationResult<{ path: string }>> {
    return this.run(async () => {
      const marked = await this.client.markLocalCopy(workstation)
      if (!marked.ok) throw new Error(marked.error)
      const { url, token } = await this.access(workstation)
      await mkdir(parentDir, { recursive: true })
      let target = join(parentDir, name)
      for (let n = 2; existsSync(target); n += 1) target = join(parentDir, `${name} (${n})`)
      await mustGit(parentDir, ['clone', '-q', '-o', REMOTE, url, target], { token })
      await this.link(target, workstation)
      return { path: target }
    })
  }
}
