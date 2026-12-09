/**
 * 本地项目和云端工作台之间的同步（设计稿第 9 节）。
 *
 * - 交给工作台：没有 Git 就替用户建一个，提交当前文件，推到服务器的 `main`。
 * - 上传本地改动：先把没提交的改动提交掉，再推 `main`。
 * - 查看并合并云端改动：把服务器的 `workstation` 分支合进当前分支；有冲突就不合，
 *   原样退回并列出文件，让用户决定。
 * - 下载到本机：先克隆，成功后告诉服务器「有本地副本了」（之后工作台不再自己动 `main`）。
 *
 * 服务器在本机仓库里的远端叫 `gdbox-workstation`，不动用户自己的 `origin`。
 * 哪个本地项目对应哪个工作台，记在 userData 的 workstation-projects.json，按服务器分开记：
 * 换了服务器，旧服务器上的关联不算数。
 */

import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

import type { WorkstationResult } from '../../shared/workstation'
import type { WorkstationClient } from './client'
import {
  commitAll,
  conflictedFiles,
  ensureGodotIgnore,
  findSecrets,
  git,
  GitMissing,
  head,
  isDirty,
  mustGit,
  repoRoot,
  unfinishedOperation,
  WORK_BRANCH,
  MAIN_BRANCH,
  type GitOptions
} from './git'

export const REMOTE = 'gdbox-workstation'
const FALLBACK_AUTHOR = { name: 'GDBox', email: 'gdbox@localhost.invalid' }

export interface ProjectLink {
  projectPath: string
  workstation: string
  /** 工作台所在的服务器。和当前连着的不是同一台就不算 */
  server: string
  /** 工作台建好了、第一次推送还没成功。再点「交给工作台」时接着推这一个，不再新建 */
  pending?: boolean
}

export interface MergeOutcome {
  merged: boolean
  /** 有冲突时冲突的文件；没合并 */
  conflicts: string[]
}

export interface PushOptions {
  /** 用户看过疑似凭据的文件、仍然要推 */
  allowSecrets?: boolean
}

function key(path: string): string {
  const normalized = resolve(path).replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/**
 * 工作台的名字 → 一个合法的单层目录名。名字是用户随手起的，可能带 `/`、`..`、
 * Windows 不许的字符或保留名；原样 join 会落到用户选的目录外面，或者克隆失败
 */
export function folderName(name: string): string {
  const cleaned = [...name]
    .map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? '_' : ch))
    .join('')
    .trim()
    .replace(/[. ]+$/, '')
  if (!cleaned || /^\.+$/.test(cleaned)) return 'project'
  return WINDOWS_RESERVED.test(cleaned) ? `${cleaned}_` : cleaned
}

export class ProjectSync {
  constructor(
    private readonly client: WorkstationClient,
    private readonly linksPath: string
  ) {}

  private async allLinks(): Promise<ProjectLink[]> {
    try {
      const raw = JSON.parse(await readFile(this.linksPath, 'utf8')) as unknown
      return Array.isArray(raw)
        ? raw.filter(
            (l): l is ProjectLink =>
              typeof l?.projectPath === 'string' &&
              typeof l?.workstation === 'string' &&
              typeof l?.server === 'string'
          )
        : []
    } catch {
      return []
    }
  }

  private async save(links: ProjectLink[]): Promise<void> {
    await writeFile(this.linksPath, JSON.stringify(links, null, 2))
  }

  /** 当前服务器上已经交出去的项目（还没推上去的不算） */
  async links(): Promise<ProjectLink[]> {
    const server = await this.client.serverUrl()
    if (!server) return []
    return (await this.allLinks()).filter((l) => l.server === server && !l.pending)
  }

  private async entryOf(projectPath: string): Promise<ProjectLink | null> {
    const server = await this.client.serverUrl()
    if (!server) return null
    return (
      (await this.allLinks()).find(
        (l) => l.server === server && key(l.projectPath) === key(projectPath)
      ) ?? null
    )
  }

  async linkOf(projectPath: string): Promise<string | null> {
    const entry = await this.entryOf(projectPath)
    return entry && !entry.pending ? entry.workstation : null
  }

  private async link(
    projectPath: string,
    workstation: string,
    server: string,
    pending = false
  ): Promise<void> {
    const rest = (await this.allLinks()).filter(
      (l) => !(l.server === server && key(l.projectPath) === key(projectPath))
    )
    await this.save([
      ...rest,
      { projectPath, workstation, server, ...(pending ? { pending } : {}) }
    ])
  }

  /** 工作台在服务器上删掉了：本机这边的关联一起去掉，项目重新可以「交给工作台」 */
  async unlinkWorkstation(workstation: string): Promise<void> {
    const server = await this.client.serverUrl()
    const all = await this.allLinks()
    const rest = all.filter((l) => !(l.server === server && l.workstation === workstation))
    if (rest.length !== all.length) await this.save(rest)
  }

  /** 服务器上已经没有的工作台（在别的设备上删了），本机的关联一起去掉 */
  async forgetMissing(existing: string[]): Promise<void> {
    const server = await this.client.serverUrl()
    if (!server) return
    const keep = new Set(existing)
    const all = await this.allLinks()
    const rest = all.filter((l) => l.server !== server || keep.has(l.workstation))
    if (rest.length !== all.length) await this.save(rest)
  }

  /** 用户自己配了 git 署名就用他的，没配就署 GDBox，免得提交直接失败 */
  private async author(dir: string): Promise<GitOptions['author']> {
    const email = await git(dir, ['config', 'user.email'])
    return email.code === 0 && email.stdout.trim() ? undefined : FALLBACK_AUTHOR
  }

  private async access(
    workstation: string
  ): Promise<{ url: string; token: string; server: string }> {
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

  /** 保证是个 Git 仓库，而且眼下能替用户提交：没有做到一半的合并、变基 */
  private async prepareRepo(dir: string): Promise<void> {
    const root = await repoRoot(dir)
    // 项目在别的仓库里面：不在这里提交和推送，那会把外面整个仓库带走
    if (root.kind === 'inside') throw new Error(`insideAnotherRepo:${root.top}`)
    if (root.kind === 'none') {
      await mustGit(dir, ['init', '-q', `--initial-branch=${MAIN_BRANCH}`])
    }
    if (await unfinishedOperation(dir)) throw new Error('gitBusy')
    await ensureGodotIgnore(dir)
  }

  /** 没提交的改动提交掉，保证至少有一个提交 */
  private async snapshot(dir: string, message: string): Promise<void> {
    const author = await this.author(dir)
    if ((await isDirty(dir)) || !(await head(dir))) {
      await commitAll(dir, message, { author })
    }
  }

  /** 远端指向这次连着的服务器。地址变了（换了服务器、被手改过）就改回来，免得令牌发到别处 */
  private async pointRemote(dir: string, url: string): Promise<void> {
    const remotes = (await mustGit(dir, ['remote'])).split('\n')
    await mustGit(
      dir,
      remotes.includes(REMOTE) ? ['remote', 'set-url', REMOTE, url] : ['remote', 'add', REMOTE, url]
    )
  }

  /**
   * 推之前扫一遍这次要传的全部提交（含历史）。发现疑似凭据就停下，把文件交给界面问用户；
   * 用户看过还要推，再带 `allowSecrets` 来
   */
  private async checkSecrets(
    dir: string,
    workstation: string | undefined,
    options: PushOptions
  ): Promise<void> {
    if (options.allowSecrets) return
    let remote: string | null = null
    if (workstation) {
      // 远端上已有的不用再扫（用户上次已经看过、推过）：先取一下它现在有什么。
      // 新建的空仓库取不到东西，不算错
      const { url, token } = await this.access(workstation)
      await this.pointRemote(dir, url)
      await git(dir, ['fetch', '-q', REMOTE], { token, tokenUrl: url })
      remote = REMOTE
    }
    const found = await findSecrets(dir, remote)
    if (found.length) throw new Error(`secretsFound:${found.join('\n')}`)
  }

  private async pushMain(dir: string, workstation: string): Promise<void> {
    const { url, token } = await this.access(workstation)
    await this.pointRemote(dir, url)
    // 直接推到这次核过的地址：远端上单独配的 pushurl 会把整个项目推到别处
    const pushed = await git(dir, ['push', '-q', url, `HEAD:refs/heads/${MAIN_BRANCH}`], {
      token,
      tokenUrl: url
    })
    if (pushed.code !== 0) {
      throw new Error(
        /non-fast-forward|fetch first|rejected/.test(pushed.stderr)
          ? 'mainDiverged'
          : pushed.stderr.trim()
      )
    }
  }

  handOver(
    projectPath: string,
    options: PushOptions = {}
  ): Promise<WorkstationResult<{ workstation: string }>> {
    return this.run(async () => {
      const existing = await this.entryOf(projectPath)
      if (existing && !existing.pending) return { workstation: existing.workstation }
      await this.prepareRepo(projectPath)
      // 先查凭据再替用户提交：用户在提示框里点取消，他的分支上就不该多出一个带密钥的提交
      await this.checkSecrets(projectPath, existing?.workstation, options)
      await this.snapshot(projectPath, '交给工作台')
      let workstation = existing?.workstation
      if (!workstation) {
        const created = await this.client.create(basename(projectPath), true)
        if (!created.ok) throw new Error(created.error)
        workstation = created.data.id
        // 先记下来：第一次推送失败时，下次接着推这个工作台，不再新建一个空的
        const { server } = await this.access(workstation)
        await this.link(projectPath, workstation, server, true)
      }
      await this.pushMain(projectPath, workstation)
      const { server } = await this.access(workstation)
      await this.link(projectPath, workstation, server)
      return { workstation }
    })
  }

  upload(
    projectPath: string,
    options: PushOptions = {}
  ): Promise<WorkstationResult<{ workstation: string }>> {
    return this.run(async () => {
      const workstation = await this.linkOf(projectPath)
      if (!workstation) throw new Error('notLinked')
      await this.prepareRepo(projectPath)
      await this.checkSecrets(projectPath, workstation, options)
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
      await this.prepareRepo(projectPath)
      await this.snapshot(projectPath, '合并云端改动前的本地改动')
      await this.pointRemote(projectPath, url)
      await mustGit(projectPath, ['fetch', '-q', REMOTE], { token, tokenUrl: url })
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
      const { url, token, server } = await this.access(workstation)
      const auth = { token, tokenUrl: url }
      await mkdir(parentDir, { recursive: true })
      const folder = folderName(name)
      let target = join(parentDir, folder)
      for (let n = 2; existsSync(target); n += 1) target = join(parentDir, `${folder} (${n})`)
      // 只许落在用户选的那个目录下面一层
      if (key(dirname(target)) !== key(parentDir)) throw new Error('badFolderName')
      await mustGit(parentDir, ['clone', '-q', '-o', REMOTE, url, target], auth)
      // 克隆成功了才告诉服务器「有本地副本了」：这之后工作台不再推进 main，
      // 克隆失败还这么标的话，用户手上什么都没有，main 却再也不动了
      const marked = await this.client.markLocalCopy(workstation)
      if (!marked.ok) {
        await rm(target, { recursive: true, force: true })
        throw new Error(marked.error)
      }
      // 克隆和标记之间工作台可能又推进了 main，补上
      await mustGit(target, ['fetch', '-q', REMOTE], auth)
      await git(target, ['merge', '-q', '--ff-only', `${REMOTE}/${MAIN_BRANCH}`])
      await this.link(target, workstation, server)
      return { path: target }
    })
  }
}
