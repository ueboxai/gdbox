/**
 * Hook 配置：`hooks.json` 的读取和校验。
 *
 * 两份配置同时生效：个人的 `<userData>/hooks.json`（跟人走）和工程的
 * `<工程根>/.gdbox/hooks.json`（跟仓库走）。结构兼容 Claude Code 的 hooks 配置，
 * 盒子自己加的字段只有 `failClosed`。字段和写法见随包技能 `resources/skills/hooks/SKILL.md`。
 *
 * 读坏了不抛：一份写错的配置只让它自己那几条不生效，错误原样交给界面，
 * 不能让整条会话起不来。
 */

import { stat, readFile } from 'fs/promises'
import { basename, dirname, join } from 'path'

export const HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'UserPromptSubmit',
  'SessionStart',
  'Stop'
] as const

export type HookEvent = (typeof HOOK_EVENTS)[number]

/** 按工具名匹配的事件。其余事件忽略 matcher */
const TOOL_EVENTS: ReadonlySet<HookEvent> = new Set([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure'
])

export type HookOrigin = 'personal' | 'project'

/** 盒子默认超时。P4 走网络，签一个大目录要时间 */
export const DEFAULT_HOOK_TIMEOUT_MS = 60_000

export interface HookCommand {
  event: HookEvent
  /** 已锚定的工具名正则；没写或写 `*` 表示全部 */
  matcher?: RegExp
  /** 用户写的 matcher 原文，设置页照原样显示 */
  matcherSource?: string
  command: string
  timeoutMs: number
  /** hook 自己出错（崩、超时、起不来）时是否拦下这一步 */
  failClosed: boolean
  origin: HookOrigin
  /** 界面和时间线上用的短名，取自命令里的脚本名 */
  label: string
}

export interface HookConfig {
  hooks: HookCommand[]
  /** 配置里写错的地方，一条一句，给界面显示 */
  errors: string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * 命令的短名：最后一个像路径的片段去掉扩展名。
 * `python .gdbox/hooks/git_lfs_lock.py` → `git_lfs_lock`。只用于显示。
 */
export function hookLabel(command: string): string {
  const tokens = command.match(/"[^"]*"|'[^']*'|\S+/g) ?? []
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i].replace(/^["']|["']$/g, '')
    if (/[\\/]/.test(token) || /\.\w{1,5}$/.test(token)) {
      const name = basename(token.replace(/\\/g, '/')).replace(/\.\w{1,5}$/, '')
      if (name) return name
    }
  }
  const first = command.trim().slice(0, 40)
  return first || 'hook'
}

/**
 * matcher → 锚定的正则。
 *
 * 锚定整段：`editor_play` 只认 `editor_play`，不顺带认名字更长的；要前缀匹配就写 `editor_.*`。
 */
function compileMatcher(source: string): RegExp {
  return new RegExp(`^(?:${source})$`)
}

/** 解析一份 `hooks.json` 的文本 */
export function parseHooksConfig(text: string, origin: HookOrigin, path: string): HookConfig {
  const errors: string[] = []
  const hooks: HookCommand[] = []
  let root: unknown
  try {
    root = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { hooks, errors: [`${path} 不是合法的 JSON：${message}`] }
  }
  if (!isRecord(root) || !isRecord(root.hooks)) {
    return { hooks, errors: [`${path} 里没有 "hooks" 对象`] }
  }

  for (const [event, groups] of Object.entries(root.hooks)) {
    if (!(HOOK_EVENTS as readonly string[]).includes(event)) {
      errors.push(`${path}：不支持的事件 ${event}`)
      continue
    }
    if (!Array.isArray(groups)) {
      errors.push(`${path}：${event} 应是数组`)
      continue
    }
    for (const group of groups) {
      if (!isRecord(group) || !Array.isArray(group.hooks)) {
        errors.push(`${path}：${event} 里有一项缺少 hooks 数组`)
        continue
      }
      let matcher: RegExp | undefined
      const source = typeof group.matcher === 'string' ? group.matcher.trim() : ''
      if (source && source !== '*' && TOOL_EVENTS.has(event as HookEvent)) {
        try {
          matcher = compileMatcher(source)
        } catch {
          errors.push(`${path}：${event} 的 matcher「${source}」不是合法的正则`)
          continue
        }
      }
      for (const entry of group.hooks) {
        if (!isRecord(entry) || entry.type !== 'command') {
          errors.push(`${path}：${event} 里只支持 "type": "command"`)
          continue
        }
        const command = typeof entry.command === 'string' ? entry.command.trim() : ''
        if (!command) {
          errors.push(`${path}：${event} 里有一条 command 为空`)
          continue
        }
        const seconds = typeof entry.timeout === 'number' && entry.timeout > 0 ? entry.timeout : 0
        hooks.push({
          event: event as HookEvent,
          ...(matcher ? { matcher, matcherSource: source } : {}),
          command,
          timeoutMs: seconds ? Math.round(seconds * 1000) : DEFAULT_HOOK_TIMEOUT_MS,
          failClosed: entry.failClosed === true,
          origin,
          label: hookLabel(command)
        })
      }
    }
  }
  return { hooks, errors }
}

/** 个人配置的位置 */
export function personalHooksPath(userDataDir: string): string {
  return join(userDataDir, 'hooks.json')
}

/**
 * 工程根目录。传进来的可能是 `<工程>/project.godot` 文件路径（只认这个文件名，
 * 不认 `myproject.godot` 这种目录）。工程技能目录（`projectSkillsDir`）也走这里。
 * 路径说不清就不认，免得在盘根下找 `.gdbox`。
 */
export function projectRootOf(projectPath: string | undefined): string | undefined {
  if (!projectPath) return undefined
  const root = /[\\/]project\.godot$/i.test(projectPath) ? dirname(projectPath) : projectPath
  if (!root || basename(root) === '') return undefined
  return root
}

export function projectHooksPath(projectRoot: string): string {
  return join(projectRoot, '.gdbox', 'hooks.json')
}

const EMPTY: HookConfig = { hooks: [], errors: [] }

/**
 * 按修改时间缓存的读取。
 *
 * 每次工具调用都要查一遍配置：用户随时可能改文件，改完下一步就该生效。
 * 一次 `stat` 很便宜，没变就用上次解析的结果。
 */
export function createHookConfigReader(): (
  path: string,
  origin: HookOrigin
) => Promise<HookConfig> {
  const cache = new Map<string, { mtimeMs: number; size: number; config: HookConfig }>()
  return async (path, origin) => {
    let info
    try {
      info = await stat(path)
    } catch {
      cache.delete(path)
      return EMPTY
    }
    const hit = cache.get(path)
    if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) return hit.config
    let config: HookConfig
    try {
      config = parseHooksConfig(await readFile(path, 'utf-8'), origin, path)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      config = { hooks: [], errors: [`${path} 读不出来：${message}`] }
    }
    cache.set(path, { mtimeMs: info.mtimeMs, size: info.size, config })
    return config
  }
}
