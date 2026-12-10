/**
 * publish_playtest：把工程导出成网页版、发到试玩托管，回一条别人能打开就玩的链接。
 *
 * 和「我的项目」右键「发布试玩」是同一个服务实例（playtest/instance.ts）：同一个项目
 * 不会两边同时发，进度也推给界面。链接是公开的，每次发布都要用户当场批准。
 */

import { basename } from 'node:path'
import { z } from 'zod'

import type { PlaytestFailure, PlaytestGame } from '../../../../shared/playtest'
import { broadcastProgress, playtests } from '../../../playtest/instance'
import type { PlaytestService } from '../../../playtest/service'
import { defineTool, type UnrealAgentTool } from '../defineTool'
import { resolveProjectDir } from './project'

const MB = 1024 * 1024
const mb = (bytes: number): string => `${(bytes / MB).toFixed(1)} MB`

const STAGES: Record<string, string> = {
  template: 'Downloading the web export template',
  export: 'Exporting the web build',
  check: 'Starting the exported game in a browser',
  upload: 'Uploading',
  publish: 'Publishing'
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
      return `The account already has ${d.limit} playtest(s), its limit. The user can stop one in GDBox (My Projects → right-click → Publish Playtest) or subscribe.`
    case 'too_large':
      return `This build is ${mb(d.bytes ?? 0)}, over the ${mb(d.limit ?? 0)} limit per playtest.`
    case 'suspended':
      return 'This playtest is suspended because the subscription ended. Renewing restores it.'
    case 'taken_down':
      return `This playtest was taken down${d.reason ? `: ${d.reason}` : ''}.`
    case 'busy':
      return 'This project is already being published. Wait for that to finish.'
    case 'cancelled':
      return 'Publishing was cancelled.'
    default:
      return `Publishing failed (${error.code})${d.message ? `: ${d.message}` : ''}.`
  }
}

function describeGame(game: PlaytestGame): string {
  const live = game.versions.find((v) => v.live)
  return [
    `Published. Anyone with this link can play it in a browser: ${game.url}`,
    live ? `This version: ${mb(live.bytes)}. Versions kept: ${game.versions.length}.` : '',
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
      'publishing the same project again replaces the game behind the same link. ' +
      'Needs Box Plan. Only when the user asks to publish or share a playable build: the link is public.',
    input: z.object({
      project_path: z
        .string()
        .optional()
        .describe(
          'Godot project directory (contains project.godot). Defaults to the project of this chat'
        ),
      title: z.string().optional().describe('Game title. Defaults to the project folder name')
    }),
    async execute(args, ctx) {
      const dir = resolveProjectDir(args.project_path)
      const playtest = service()
      const stop = (): void => playtest.cancel(dir)
      ctx.signal?.addEventListener('abort', stop, { once: true })
      try {
        const result = await playtest.publish(dir, args.title?.trim() || basename(dir), (p) => {
          broadcastProgress(dir, p)
          const share = p.total ? ` ${Math.floor(((p.done ?? 0) / p.total) * 100)}%` : ''
          ctx.report({ text: `${STAGES[p.stage] ?? p.stage}${share}` })
        })
        return result.ok
          ? { text: describeGame(result.data), details: result.data }
          : { text: describeFailure(result.error), isError: true, details: result.error }
      } finally {
        ctx.signal?.removeEventListener('abort', stop)
      }
    }
  })
}
