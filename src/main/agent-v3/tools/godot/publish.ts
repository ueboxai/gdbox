/**
 * 发布试玩的三个助手工具，和「我的项目」右键「发布试玩」弹窗能做的事对齐：
 * - playtest_status：账号下全部试玩、链接、版本、额度和套餐（只读）；
 * - publish_playtest：导出网页版、自检、上传，回一条别人打开就能玩的链接；
 * - manage_playtest：停止发布、换链接、回滚到旧版本。
 *
 * 和弹窗是同一个服务实例（playtest/instance.ts）：同一个项目不会两边同时发，进度也推给界面。
 * 链接是公开的，发布和管理每次都要用户当场批准。
 */

import { basename } from 'node:path'
import { z } from 'zod'

import type { PlaytestFailure, PlaytestGame, PlaytestOverview } from '../../../../shared/playtest'
import { broadcastProgress, playtests } from '../../../playtest/instance'
import { touchControlsFor } from '../../../playtest/prefs'
import { projectKey, type PlaytestService } from '../../../playtest/service'
import { defineTool, type ToolOutcome, type UnrealAgentTool } from '../defineTool'
import { resolveProjectDir } from './project'

const MB = 1024 * 1024
const mb = (bytes: number): string => `${(bytes / MB).toFixed(1)} MB`

const STAGES: Record<string, string> = {
  template: 'Downloading the web export template',
  export: 'Exporting the web build',
  check: 'Starting the exported game in a browser',
  upload: 'Uploading',
  publish: 'Publishing',
  mirror: 'Copying to the mirror for players in China'
}

/** 失败原因写成模型能据此行动的话。不认识的 code 原样带出 */
export function describeFailure(error: PlaytestFailure): string {
  const d = error.detail ?? {}
  switch (error.code) {
    case 'not_connected':
    case 'unauthorized':
      return 'Box Plan is not connected (or its key was revoked). Publishing needs it: offer to connect with the box_plan tool.'
    case 'unreachable':
      return `Could not reach the playtest service: ${d.message ?? 'network error'}. Try again later.`
    case 'no_godot':
      return 'No Godot editor is set up in GDBox, so the project cannot be exported.'
    case 'godot_too_old':
      return 'Web publishing needs Godot 4.3 or newer.'
    case 'csharp':
      return 'C# projects cannot be exported to the web. Nothing was published.'
    case 'gdextension':
      return 'The project uses GDExtension native libraries, which the web build does not support. Nothing was published.'
    case 'template_unavailable':
      return 'The web export template for this Godot version could not be downloaded.'
    case 'export_failed':
      return ['Godot failed to export the web build:', ...(d.lines ?? [d.message ?? ''])].join('\n')
    case 'check_failed':
      return [
        'The exported game did not start in a browser, so it was not uploaded:',
        ...(d.lines ?? [])
      ].join('\n')
    case 'games_limit':
      return `The account already has ${d.limit} playtest(s), its limit. Check playtest_status; with the user's agreement delete one with manage_playtest (unpublishing keeps the slot), or the user can subscribe for more.`
    case 'too_large':
      return `This build is ${mb(d.bytes ?? 0)}, over the ${mb(d.limit ?? 0)} limit per playtest.`
    case 'suspended':
      return 'This playtest is suspended because the subscription ended. Renewing restores it.'
    case 'taken_down':
      return `This playtest was taken down${d.reason ? `: ${d.reason}` : ''}.`
    case 'rate_limited':
      return `Too many publishes in the last hour. Try again in ${Math.ceil((d.retry_after ?? 60) / 60)} min.`
    case 'rules_required':
      return (
        `The user has not accepted the playtest publishing rules (${d.url ?? 'gdbox.app/rules'}). ` +
        'Ask them to publish once from My Projects → right-click → Publish Playtest and tick the agreement there. ' +
        'Do not accept on their behalf.'
      )
    case 'busy':
      return 'This project is already being published. Wait for that to finish.'
    case 'cancelled':
      return 'Publishing was cancelled.'
    case 'not_found':
      return 'No such playtest or version on this account. Check playtest_status for current ids.'
    default:
      return `The playtest service refused (${error.code})${d.message ? `: ${d.message}` : ''}.`
  }
}

function describeGame(game: PlaytestGame): string {
  const live = game.versions.find((v) => v.live)
  return [
    `Published. Anyone with this link can play it in a browser: ${game.url}`,
    live
      ? `This version: ${live.label ? `${live.label}, ` : ''}${mb(live.bytes)}. Versions kept: ${game.versions.length}. ` +
        'Players get it the next time they open or reload the link.'
      : '',
    'Give the user the link exactly as written.'
  ]
    .filter(Boolean)
    .join('\n')
}

export function createPublishPlaytestTool(
  service: () => PlaytestService = playtests
): UnrealAgentTool<unknown> {
  return defineTool({
    name: 'publish_playtest',
    namespace: 'godot.publish',
    risk: 'destructive',
    // 每次发出去的内容都不一样，批准一次不能代表下一次
    requiresExplicitApproval: true,
    concurrency: 'sequential',
    description:
      'Publish the Godot project as a web playtest and return a public link anyone can open to play in a browser. ' +
      'Exports a single-threaded web build, checks that it starts in a browser, then uploads it; ' +
      'publishing the same project again releases a new version behind the same link; ' +
      'the version number comes from the project setting application/config/version. ' +
      'Needs Box Plan. Only when the user asks to publish or share a playable build: the link is public.',
    input: z.object({
      project_path: z
        .string()
        .optional()
        .describe(
          'Godot project directory (contains project.godot). Defaults to the project of this chat'
        ),
      title: z.string().optional().describe('Game title. Defaults to the project folder name'),
      note: z
        .string()
        .optional()
        .describe("What changed in this version, in the user's words. Shown in the version list"),
      touch_controls: z
        .boolean()
        .optional()
        .describe(
          "Show on-screen touch buttons for the game's keyboard controls when opened on a phone. " +
            "Defaults to the project's saved choice (on unless the user turned it off)"
        )
    }),
    async execute(args, ctx) {
      const dir = resolveProjectDir(args.project_path)
      const playtest = service()
      const stop = (): void => playtest.cancel(dir)
      ctx.signal?.addEventListener('abort', stop, { once: true })
      try {
        const touchControls = args.touch_controls ?? (await touchControlsFor(dir))
        const result = await playtest.publish(
          dir,
          args.title?.trim() || basename(dir),
          (p) => {
            broadcastProgress(dir, p)
            const share = p.total ? ` ${Math.floor(((p.done ?? 0) / p.total) * 100)}%` : ''
            ctx.report({ text: `${STAGES[p.stage] ?? p.stage}${share}` })
          },
          { note: args.note, touchControls }
        )
        return result.ok
          ? { text: describeGame(result.data), details: result.data }
          : { text: describeFailure(result.error), isError: true, details: result.error }
      } finally {
        ctx.signal?.removeEventListener('abort', stop)
      }
    }
  })
}

/** 秒级时间戳 → 本地时间「2026-12-10 08:30」 */
function when(seconds: number | null): string {
  if (!seconds) return '-'
  const t = new Date(seconds * 1000)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`
}

export interface LocalProject {
  path: string
  name: string
}

/** 「我的项目」里登记的工程。试玩在服务端只认路径哈希，靠它对回本机目录 */
async function registeredProjects(): Promise<LocalProject[]> {
  const { getPublicDatabase } = await import('../../../sqliteDataBase')
  const { getAllProjects } = await import('../../../sqliteDataBase/models/project')
  return getAllProjects(getPublicDatabase())
    .filter((p) => p.projectPath)
    .map((p) => ({ path: p.projectPath as string, name: p.projectName ?? '' }))
}

export function describeOverview(overview: PlaytestOverview, projects: LocalProject[]): string {
  const folders = new Map(projects.map((p) => [projectKey(p.path), p.path]))
  const active = overview.games.filter((g) => g.status !== 'suspended').length
  const lines = [
    overview.tier === 'paid'
      ? `Box Plan subscription, valid until ${when(overview.paid_until)}.`
      : 'Free Box Plan account.',
    `Playtests: ${active} of ${overview.limits.games} used; each version up to ${mb(overview.limits.bytes)}.`
  ]
  if (!overview.games.length) lines.push('No playtests published yet.')
  for (const game of overview.games) {
    const state =
      game.status === 'live'
        ? 'live'
        : game.status === 'paused'
          ? 'unpublished by the user (link does not open; still uses a slot)'
          : game.status === 'suspended'
            ? `stopped because the subscription ended; deleted on ${when(game.delete_after)} unless renewed`
            : game.status === 'taken_down'
              ? `taken down${game.takedown_reason ? `: ${game.takedown_reason}` : ''}`
              : 'no live version'
    // 对不上本机项目时不写这一行：可能是在别的电脑或别的目录发的，也可能只是这次没读到项目列表
    const folder = folders.get(game.project_key)
    lines.push(
      '',
      `- ${game.title} (id ${game.id}): ${state}`,
      `  Link: ${game.url}`,
      ...(folder ? [`  Project folder: ${folder}`] : []),
      ...(game.plays
        ? [`  Opened ${game.plays.total} times, ${game.plays.last_7_days} in the last 7 days`]
        : []),
      '  Versions, newest first:',
      ...game.versions.map(
        (v) =>
          `    ${v.id}  ${v.label ? `${v.label}  ` : ''}${when(v.published_at)}  ${mb(v.bytes)}` +
          `${v.live ? '  (live)' : ''}${v.note ? `  — ${v.note}` : ''}`
      )
    )
  }
  return lines.join('\n')
}

export function createPlaytestStatusTool(
  service: () => PlaytestService = playtests,
  projects: () => Promise<LocalProject[]> = registeredProjects
): UnrealAgentTool<unknown> {
  return defineTool({
    name: 'playtest_status',
    namespace: 'godot.publish',
    risk: 'safe',
    description:
      "List the user's published web playtests: link, status, how many times each was opened, versions (number, date, size, notes), " +
      'which local project each came from, ' +
      'and the Box Plan quota (playtests used / allowed, size limit, subscription end). Read-only.',
    input: z.object({}),
    async execute(): Promise<ToolOutcome> {
      const [result, local] = await Promise.all([service().overview(), projects().catch(() => [])])
      return result.ok
        ? { text: describeOverview(result.data, local), details: result.data }
        : { text: describeFailure(result.error), isError: true, details: result.error }
    }
  })
}

export function createManagePlaytestTool(
  service: () => PlaytestService = playtests
): UnrealAgentTool<unknown> {
  return defineTool({
    name: 'manage_playtest',
    namespace: 'godot.publish',
    risk: 'destructive',
    requiresExplicitApproval: true,
    concurrency: 'sequential',
    description:
      'Change a published playtest. Get ids from playtest_status first. ' +
      'unpublish: take it offline; the link stops working, versions are kept and it still uses a slot. ' +
      'republish: put an unpublished one back online at the same link. ' +
      'delete: delete it and all its versions; the link stops working and the slot is freed. ' +
      'new_link: give it a new link; the old link stops working at once (to withdraw a link that was shared too widely). ' +
      'rollback: make an older version the live one (needs version_id); the link stays the same. ' +
      'Only when the user asks for it.',
    input: z.object({
      action: z.enum(['unpublish', 'republish', 'delete', 'new_link', 'rollback']),
      game_id: z.string().describe('Playtest id from playtest_status'),
      version_id: z.string().optional().describe('For rollback: the version to make live')
    }),
    async execute(args): Promise<ToolOutcome> {
      if (args.action === 'rollback' && !args.version_id) {
        return { text: 'rollback needs version_id (see playtest_status).', isError: true }
      }
      const playtest = service()
      const run = {
        unpublish: () => playtest.pause(args.game_id),
        republish: () => playtest.resume(args.game_id),
        delete: () => playtest.stop(args.game_id),
        new_link: () => playtest.rotate(args.game_id),
        rollback: () => playtest.rollback(args.game_id, args.version_id as string)
      }[args.action]
      const result = await run()
      if (!result.ok) {
        return { text: describeFailure(result.error), isError: true, details: result.error }
      }
      const game = result.data
      const text = {
        unpublish:
          'Unpublished. The link no longer opens; versions are kept and it still uses a slot.',
        republish: `Back online at the same link: ${game?.url}`,
        delete: 'Deleted. The link no longer works, all versions are gone and the slot is free.',
        new_link: `New link: ${game?.url}\nThe old link no longer works. Give the user the new link exactly as written.`,
        rollback: `Version ${args.version_id} is live now at the same link: ${game?.url}`
      }[args.action]
      return { text, details: game }
    }
  })
}
