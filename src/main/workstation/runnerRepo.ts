/**
 * runner 这边的项目仓库：每个任务开始前对齐，结束后提交并推送。
 *
 * - 开始前：拉取，切到 `workstation` 分支，把用户的 `main` 合进来（用户上传了本地改动时
 *   工作台要在新的基础上干活）。合并有冲突就不开工，如实报告是哪几个文件。
 * - 结束后：不管完成、失败还是停止，改动都提交到 `workstation` 并推上去（停止时也要
 *   列出保留了哪些提交）。只有完成、而且项目没有本地副本时，才把 `main` 快进过去。
 */

import { mkdir } from 'node:fs/promises'

import {
  commitAll,
  conflictedFiles,
  ensureGodotIgnore,
  git,
  hasRef,
  head,
  isEmptyDir,
  MAIN_BRANCH,
  mustGit,
  repoRoot,
  WORK_BRANCH,
  type GitOptions
} from './git'

const AUTHOR = { name: 'GDBox 工作台', email: 'workstation@gdbox.invalid' }

export interface RepoOutcome {
  kept: string[]
  note: string
  /** 改动推上服务器了（或者本来就没有改动）。没推上去时提交只留在 runner 这边 */
  delivered: boolean
}

export class RunnerRepo {
  private startedAt: string | null = null
  private readonly options: GitOptions

  constructor(
    private readonly dir: string,
    private readonly url: string,
    token: string
  ) {
    this.options = { token, tokenUrl: url, author: AUTHOR }
  }

  /** 准备好这个任务的工作区。返回给人看的错误；没问题返回空串 */
  async prepare(): Promise<string> {
    const o = this.options
    if (await isEmptyDir(this.dir)) {
      await mkdir(this.dir, { recursive: true })
      await mustGit(this.dir, ['init', '-q', `--initial-branch=${WORK_BRANCH}`], o)
    } else if ((await repoRoot(this.dir)).kind !== 'own') {
      // 不是自己的仓库（或者落在别的仓库里面）：就地建一个，只管这个目录
      await mustGit(this.dir, ['init', '-q', `--initial-branch=${WORK_BRANCH}`], o)
    }
    const remotes = await mustGit(this.dir, ['remote'], o)
    if (!remotes.split('\n').includes('origin')) {
      await mustGit(this.dir, ['remote', 'add', 'origin', this.url], o)
    } else {
      await mustGit(this.dir, ['remote', 'set-url', 'origin', this.url], o)
    }
    await mustGit(this.dir, ['fetch', '-q', 'origin'], o)

    // 上次中断时可能留着半截合并
    if ((await git(this.dir, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], o)).code === 0) {
      await git(this.dir, ['merge', '--abort'], o)
    }
    const remoteWork = `origin/${WORK_BRANCH}`
    const remoteMain = `origin/${MAIN_BRANCH}`
    if (await hasRef(this.dir, `refs/heads/${WORK_BRANCH}`)) {
      await mustGit(this.dir, ['checkout', '-q', WORK_BRANCH], o)
      if (await hasRef(this.dir, remoteWork)) {
        // 快进不了：上次推送失败留下的本地提交，和服务器上别人推进过的分支分叉了。
        // 在过期的工作树上开工，最后只会推不上去。本地提交留着，不开工
        const synced = await git(this.dir, ['merge', '-q', '--ff-only', remoteWork], o)
        if (synced.code !== 0) {
          const local = await mustGit(this.dir, ['rev-list', `${remoteWork}..${WORK_BRANCH}`], o)
          const kept = local
            .split('\n')
            .filter(Boolean)
            .map((sha) => sha.slice(0, 12))
          return `工作台分支和服务器上的分叉了，没有开工。本地还留着没推上去的提交：${kept.join('、')}`
        }
      }
    } else if (await hasRef(this.dir, remoteWork)) {
      await mustGit(this.dir, ['checkout', '-q', '-b', WORK_BRANCH, remoteWork], o)
    } else if (await hasRef(this.dir, remoteMain)) {
      await mustGit(this.dir, ['checkout', '-q', '-b', WORK_BRANCH, remoteMain], o)
    } else {
      await git(this.dir, ['checkout', '-q', '-B', WORK_BRANCH], o)
    }

    if (await hasRef(this.dir, remoteMain)) {
      const merged = await git(this.dir, ['merge', '-q', '--no-edit', remoteMain], o)
      if (merged.code !== 0) {
        const files = await conflictedFiles(this.dir)
        await git(this.dir, ['merge', '--abort'], o)
        return `你上传的改动和工作台的改动有冲突，没有开工：${files.join('、') || merged.stderr.trim()}`
      }
    }
    await ensureGodotIgnore(this.dir)
    this.startedAt = await head(this.dir)
    return ''
  }

  /** 提交并推送这个任务的改动 */
  async complete(
    taskText: string,
    status: 'done' | 'failed' | 'stopped',
    localCopy: boolean
  ): Promise<RepoOutcome> {
    const o = this.options
    const title = taskText.split('\n')[0].slice(0, 72) || '工作台任务'
    const message =
      status === 'done' ? title : `${title}（${status === 'stopped' ? '已停止' : '未完成'}）`
    await commitAll(this.dir, message, o)
    const now = await head(this.dir)
    if (!now) return { kept: [], note: '', delivered: true }
    const range = this.startedAt ? `${this.startedAt}..${now}` : now
    const log = await mustGit(this.dir, ['rev-list', '--reverse', range], o)
    const kept = log ? log.split('\n').map((sha) => sha.slice(0, 12)) : []
    const notes: string[] = []
    const pushed = await git(this.dir, ['push', '-q', 'origin', `${WORK_BRANCH}:${WORK_BRANCH}`], o)
    if (pushed.code !== 0) {
      notes.push(`改动已提交但没推到服务器，下次推送时一起推：${pushed.stderr.trim()}`)
    } else if (status === 'done' && !localCopy) {
      const main = await git(this.dir, ['push', '-q', 'origin', `${WORK_BRANCH}:${MAIN_BRANCH}`], o)
      if (main.code !== 0) notes.push('主分支已有别的改动，结果留在工作台分支，没有合进主分支。')
    }
    return { kept, note: notes.join('\n'), delivered: pushed.code === 0 }
  }
}
