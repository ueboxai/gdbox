/**
 * 发布试玩：把「本机导出 → 自检 → 上传 → 设为当前版本」串起来，外加弹窗里的状态、回滚、换链接、停止。
 *
 * 设计见 docs/云端工作台设计-2026-12-08.md 第 12 节。要点：
 * - 走 Box Plan：没连就不发任何请求，界面带用户去连接；
 * - 额度只听服务端的，能提前判的（个数、大小）在导出完、上传前就判，不白传；
 * - 同一个项目同时只跑一次发布，可以取消。
 *
 * 外部依赖（Box Plan 连接、Godot、导出、自检、HTTP）都从 deps 进来，测试里换成假的。
 */

import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFile, rm, writeFile } from 'node:fs/promises'

import type {
  PlaytestFailure,
  PlaytestGame,
  PlaytestOverview,
  PlaytestProgress,
  PlaytestProjectState,
  PlaytestResult
} from '../../shared/playtest'
import { PlaytestClient, PlaytestError, type LocalFile } from './client'
import { ensureTemplate, exportWeb, unsupportedReason, webTemplateVersion } from './exporter'
import { mirrorFiles, type putFile } from './mirrorUpload'

const COVER = 'index.cover.jpg'

/** 导出用的临时目录。项目登记会跳过这下面的路径（services/project/autoRegister.ts） */
export const PLAYTEST_WORK_ROOT = join(tmpdir(), 'gdbox-playtest')

export interface PlaytestDeps {
  /** Box Plan 的 Key；没连或 Key 读不出来回 null */
  apiKey: () => Promise<string | null>
  apiOrigin: string
  /** 找 Godot；没有回 null */
  godot: () => Promise<{ path: string; version: string } | null>
  templateCache: string
  workRoot?: string
  fetchImpl?: typeof fetch
  exportWeb?: typeof exportWeb
  ensureTemplate?: typeof ensureTemplate
  unsupportedReason?: typeof unsupportedReason
  /** 引擎起不来就抛；起来了回封面截图（JPEG），截不到回 null */
  checkWebBuild: (dir: string, signal?: AbortSignal) => Promise<Buffer | null | void>
  /** 国内镜像的上传（测试里换成假的） */
  mirrorPut?: typeof putFile
}

/** 项目在服务端的标识：本机路径的哈希。挪了位置算新项目 */
export function projectKey(projectPath: string): string {
  const normalized = projectPath.replace(/\\/g, '/').replace(/\/+$/, '')
  const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized
  return createHash('sha256').update(key).digest('hex').slice(0, 32)
}

/** 项目设置里的版本号（application/config/version），当这次发布的版本号；没设回 null */
export async function projectVersion(projectPath: string): Promise<string | null> {
  const text = await readFile(join(projectPath, 'project.godot'), 'utf8').catch(() => '')
  const m = /^config\/version="((?:[^"\\]|\\.)*)"/m.exec(text)
  return m?.[1]?.trim() || null
}

function failure(error: unknown): PlaytestFailure {
  if (error instanceof PlaytestError) return { code: error.code, detail: error.detail }
  return {
    code: 'unknown',
    detail: { message: error instanceof Error ? error.message : String(error) }
  }
}

export class PlaytestService {
  private readonly running = new Map<string, AbortController>()

  constructor(private readonly deps: PlaytestDeps) {}

  private async client(): Promise<PlaytestClient | null> {
    const key = await this.deps.apiKey()
    return key ? new PlaytestClient(this.deps.apiOrigin, key, this.deps.fetchImpl) : null
  }

  private async withClient<T>(
    run: (client: PlaytestClient) => Promise<T>
  ): Promise<PlaytestResult<T>> {
    try {
      const client = await this.client()
      if (!client) return { ok: false, error: { code: 'not_connected' } }
      return { ok: true, data: await run(client) }
    } catch (error) {
      return { ok: false, error: failure(error) }
    }
  }

  async state(projectPath: string): Promise<PlaytestResult<PlaytestProjectState>> {
    const client = await this.client().catch(() => null)
    if (!client) return { ok: true, data: { connected: false } }
    try {
      const overview = await client.overview()
      const key = projectKey(projectPath)
      return {
        ok: true,
        data: {
          connected: true,
          tier: overview.tier,
          limits: overview.limits,
          activeGames: overview.games.filter((g) => g.status !== 'suspended').length,
          rules: overview.rules ?? null,
          projectVersion: await projectVersion(projectPath),
          godotVersion: (await this.deps.godot().catch(() => null))?.version ?? null,
          game: overview.games.find((g) => g.project_key === key) ?? null
        }
      }
    } catch (error) {
      return { ok: false, error: failure(error) }
    }
  }

  isRunning(projectPath: string): boolean {
    return this.running.has(projectKey(projectPath))
  }

  cancel(projectPath: string): void {
    this.running.get(projectKey(projectPath))?.abort()
  }

  async publish(
    projectPath: string,
    title: string,
    onProgress: (progress: PlaytestProgress) => void,
    options: { touchControls?: boolean; note?: string } = {}
  ): Promise<PlaytestResult<PlaytestGame>> {
    const key = projectKey(projectPath)
    if (this.running.has(key)) return { ok: false, error: { code: 'busy' } }
    const controller = new AbortController()
    this.running.set(key, controller)
    const signal = controller.signal
    const workDir = join(this.deps.workRoot ?? PLAYTEST_WORK_ROOT, key)
    const report = (stage: PlaytestProgress['stage'], done?: number, total?: number): void =>
      onProgress({ projectPath, stage, done, total })
    try {
      const client = await this.client()
      if (!client) return { ok: false, error: { code: 'not_connected' } }

      const godot = await this.deps.godot()
      if (!godot) throw new PlaytestError('no_godot')
      const template = webTemplateVersion(godot.version)
      if ('error' in template) throw new PlaytestError(template.error)
      const unsupported = await (this.deps.unsupportedReason ?? unsupportedReason)(projectPath)
      if (unsupported) throw new PlaytestError(unsupported)

      // 新试玩先看个数还够不够，不够就别导出了
      const overview = await client.overview()
      // 没同意发布规范就别导出了，服务端反正会拒
      if (overview.rules && !overview.rules.accepted) {
        throw new PlaytestError('rules_required', {
          version: overview.rules.version,
          url: overview.rules.url
        })
      }
      let game = overview.games.find((g) => g.project_key === key) ?? null
      if (game?.status === 'suspended') {
        throw new PlaytestError('suspended', { delete_after: game.delete_after ?? undefined })
      }
      if (game?.status === 'taken_down') {
        throw new PlaytestError('taken_down', { reason: game.takedown_reason ?? undefined })
      }
      const active = overview.games.filter((g) => g.status !== 'suspended').length
      if (!game && active >= overview.limits.games) {
        throw new PlaytestError('games_limit', { limit: overview.limits.games })
      }

      report('template')
      const templatePath = await (this.deps.ensureTemplate ?? ensureTemplate)({
        version: template.version,
        cacheRoot: this.deps.templateCache,
        apiOrigin: this.deps.apiOrigin,
        fetchImpl: this.deps.fetchImpl,
        onProgress: (done, total) => report('template', done, total),
        signal
      })

      report('export')
      const { outDir, files } = await (this.deps.exportWeb ?? exportWeb)({
        godotPath: godot.path,
        projectDir: projectPath,
        templatePath,
        workDir,
        touchControls: options.touchControls,
        signal
      })
      const bytes = files.reduce((n, f) => n + f.size, 0)
      if (bytes > overview.limits.bytes) {
        throw new PlaytestError('too_large', { limit: overview.limits.bytes, bytes })
      }

      report('check')
      const cover = await this.deps.checkWebBuild(outDir, signal)
      if (cover && bytes + cover.length <= overview.limits.bytes) {
        // 分享卡片的封面，和游戏文件一起传；名字服务端认得。带上会超额度就不带
        const path = join(outDir, COVER)
        await writeFile(path, cover)
        files.push({
          name: COVER,
          path,
          size: cover.length,
          sha256: createHash('sha256').update(cover).digest('hex')
        })
      }

      game ??= await client.create(key, title)
      const draft = await client.draft(
        game.id,
        files,
        { label: await projectVersion(projectPath), note: options.note?.trim() || null },
        signal
      )
      const missing = new Map<string, LocalFile>()
      for (const file of files)
        if (draft.missing.includes(file.sha256)) missing.set(file.sha256, file)
      const total = [...missing.values()].reduce((n, f) => n + f.size, 0)
      let done = 0
      report('upload', 0, total)
      for (const file of missing.values()) {
        await client.upload(
          file,
          draft.part_bytes,
          (n) => {
            done += n
            report('upload', done, total)
          },
          signal
        )
      }

      report('publish')
      const published = await client.publish(game.id, draft.version.id, signal)
      // 给大陆玩家加速：传国内镜像。出错只是慢，不算发布失败
      report('mirror')
      await mirrorFiles(client, files, workDir, {
        put: this.deps.mirrorPut,
        signal,
        log: (message) => console.warn('[playtest]', message)
      })
      return { ok: true, data: published }
    } catch (error) {
      if (signal.aborted) return { ok: false, error: { code: 'cancelled' } }
      return { ok: false, error: failure(error) }
    } finally {
      this.running.delete(key)
      await rm(workDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  /** 这个账号的全部试玩、套餐和额度（助手的 playtest_status 用） */
  overview(): Promise<PlaytestResult<PlaytestOverview>> {
    return this.withClient((client) => client.overview())
  }

  rollback(gameId: string, versionId: string): Promise<PlaytestResult<PlaytestGame>> {
    return this.withClient((client) => client.rollback(gameId, versionId))
  }

  rotate(gameId: string): Promise<PlaytestResult<PlaytestGame>> {
    return this.withClient((client) => client.rotate(gameId))
  }

  /** 同意这一版《试玩发布规范》。只由发布弹窗里用户勾选后调用，助手不代为同意 */
  acceptRules(version: string): Promise<PlaytestResult<null>> {
    return this.withClient(async (client) => {
      await client.acceptRules(version)
      return null
    })
  }

  /** 下架：链接打不开，版本留着，还占名额 */
  pause(gameId: string): Promise<PlaytestResult<PlaytestGame>> {
    return this.withClient((client) => client.pause(gameId))
  }

  resume(gameId: string): Promise<PlaytestResult<PlaytestGame>> {
    return this.withClient((client) => client.resume(gameId))
  }

  /** 删除：全部版本删掉，腾出名额 */
  stop(gameId: string): Promise<PlaytestResult<null>> {
    return this.withClient(async (client) => {
      await client.stop(gameId)
      return null
    })
  }
}
