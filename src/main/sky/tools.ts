import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { contentText } from '@earendil-works/pi-ai'
import { runWithTargetConnectionId } from '../agent-v3/core/projectTargetContext'
import type { FocusContext } from '../agent-v3/core/focusContext'
import { effectiveRisk, type UnrealAgentTool } from '../agent-v3/tools/defineTool'
import { isSameProjectPath } from '../agent-v3/core/projectPathKey'
import { serviceManager } from '../services'
import { projectManager } from '../services/project'
import type { SkyActResult } from './contracts'

/**
 * 快脑直接用的 Godot 工具。
 *
 * 只挑「一句话一步」的那些，说明是手写的短版：完整定义上百个、几十万字，
 * 每句话都带上会把首字拖慢几秒。改场景、写脚本这类要很多步的活走 `task` 交给主 Agent。
 */
const USAGE: Readonly<Record<string, string>> = {
  editor_scene_tree: '{"max_depth":6}  编辑器里打开的场景有哪些节点，选中了什么，游戏在不在跑',
  editor_select: '{"paths":["Player/Sprite2D"]}  选中节点，检查器会跟着显示。路径相对场景根节点',
  editor_open_scene: '{"path":"res://….tscn"}  打开场景',
  editor_play: '{} 或 {"scene":"res://….tscn"}  在编辑器里运行游戏',
  editor_stop: '{}  停止运行',
  editor_save_all: '{}  保存打开的场景',
  godot_check: '{}  检查脚本和场景有没有报错',
  godot_run: '{"seconds":3}  在后台试跑几秒，回报错误和打印',
  find_local_files: '{"path":"项目目录","pattern":"**/*.gd"}  按文件名找',
  grep_local_files: '{"path":"项目目录","pattern":"关键词"}  在文件里搜内容',
  read_local_file: '{"path":"文件的完整路径"}  读脚本或场景文件'
}

const MAX_RESULT = 6_000
const RECONNECT_MS = 10_000

let cache: Map<string, UnrealAgentTool<never>> | undefined
async function registry(): Promise<Map<string, UnrealAgentTool<never>>> {
  if (cache) return cache
  // 工具注册表会叫醒半个主进程，打开 Sky 时才加载
  const { buildAllTools } = await import('../agent-v3/tools/registry')
  cache = new Map(buildAllTools().map((tool) => [tool.name, tool]))
  return cache
}

interface Target {
  connectionId: string
  projectPath: string
  name: string
}

/**
 * 改动有没有全部办成。工具的回执里凡是有一件没办成，都会带 ⚠️（见 tools/partialResult.ts）。
 * 没办成的要停下来让模型看到，不能接着念后面那句「做好了」。
 */
export const finished = (risk: string | undefined, text: string): boolean =>
  risk === 'safe' || !text.includes('⚠️')

export class SkyTools {
  private tools = new Map<string, UnrealAgentTool<never>>()
  /** 这次打开以来连上过工程 */
  private connected = false

  constructor(private projectPath?: string) {}

  /** @param disabled 用户在设置里关掉的工具，Sky 也不许用 */
  async load(disabled: readonly string[]): Promise<void> {
    const all = await registry()
    this.tools = new Map(
      Object.keys(USAGE).flatMap((name) => {
        const tool = all.get(name)
        return tool && !disabled.includes(name) ? [[name, tool] as const] : []
      })
    )
  }

  /** 给提示词的清单。没连着工程就一个都不给 */
  usage(): { name: string; usage: string }[] {
    if (!this.target()) return []
    return [...this.tools.keys()].map((name) => ({ name, usage: USAGE[name] }))
  }

  /** 连着的那个工程。同时开着几个又没指定时不猜，免得改错工程 */
  target(): Target | undefined {
    const projects = projectManager.getInteractiveProjects()
    const matches = this.projectPath
      ? projects.filter((item) => isSameProjectPath(item.projectPath, this.projectPath))
      : projects
    if (matches.length !== 1 || !matches[0].projectPath) return undefined
    const [project] = matches
    if (!this.projectPath) this.projectPath = project.projectPath
    this.connected = true
    return {
      connectionId: project.connectionId,
      projectPath: project.projectPath,
      name: project.projectName
    }
  }

  /** 为什么现在没有能操作的工程 */
  private missing(): string {
    const names = projectManager.getInteractiveProjects().map((item) => item.projectName)
    return !this.projectPath && names.length > 1
      ? `同时开着 ${names.length} 个项目（${names.join('、')}），不知道要操作哪个。请用户只留一个，或者从那个项目的对话里重新打开 Sky`
      : '没有连着的 Godot 项目'
  }

  /** 编辑器打开大资产时会卡住几秒，连接断开又马上连回来。等一等，不要直接说没连着 */
  private async reconnected(signal: AbortSignal): Promise<Target | undefined> {
    const deadline = Date.now() + RECONNECT_MS
    for (;;) {
      signal.throwIfAborted()
      const target = this.target()
      if (target || !this.connected || Date.now() >= deadline) return target
      await setTimeout(250, undefined, { signal })
    }
  }

  risk(name: string, args: unknown): 'safe' | 'mutating' | 'destructive' | undefined {
    const tool = this.tools.get(name)
    if (!tool) return undefined
    return effectiveRisk(tool.unrealBox, args)
  }

  async run(name: string, args: unknown, signal: AbortSignal): Promise<SkyActResult> {
    const tool = this.tools.get(name)
    const target = await this.reconnected(signal)
    if (!tool) return { ok: false, detail: `没有 ${name} 这个工具` }
    if (!target) return { ok: false, detail: this.missing() }
    signal.throwIfAborted()
    const result = await runWithTargetConnectionId(target, () =>
      tool.execute(randomUUID(), args as never, signal)
    )
    const text = contentText(result.content.filter((part) => part.type === 'text'))
    return {
      ok: !result.isError && finished(this.risk(name, args), text),
      detail:
        text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}…（后面省略了）` : text || '做好了'
    }
  }

  /** @param optional 读不到就算了的短请求，超时不算编辑器没响应 */
  async call<T>(
    command: string,
    params: object,
    timeoutMs = 5_000,
    optional = false
  ): Promise<T | undefined> {
    const target = this.target()
    if (!target) return undefined
    return serviceManager
      .getWebSocketService()
      .callRequest<T>(
        command,
        params as Record<string, unknown>,
        target.connectionId,
        timeoutMs,
        undefined,
        optional
      )
  }

  /** 现场信息里 Godot 那一行：开着什么、选中了什么。带路径，好让「这个」直接能用 */
  async focus(): Promise<string> {
    const target = this.target()
    if (!target) return this.missing()
    const focus = await this.call<FocusContext>('editor.get_focus_context', {}, 1_500, true)
    return [
      `项目 ${target.name}（${target.projectPath}）`,
      ...(focus ? describeFocus(focus) : [])
    ].join('；')
  }
}

export function describeFocus(focus: FocusContext): string[] {
  const list = (items: string[], total: number): string =>
    items.slice(0, 5).join('、') + (total > 5 ? ` 等 ${total} 个` : '')
  const out: string[] = []
  if (focus.editedScene?.path) out.push(`正开着场景 ${focus.editedScene.path}`)
  const nodes = focus.selectedNodes ?? []
  if (nodes.length) {
    out.push(
      `选中节点 ${list(
        nodes.map((node) => `${node.path}（${node.class}）`),
        focus.selectedNodeCount ?? nodes.length
      )}`
    )
  }
  const files = focus.fileSystem?.selectedFiles ?? []
  if (files.length) {
    out.push(
      `文件面板里选中 ${list(
        files.map((file) => file.path),
        focus.fileSystem?.selectedFileCount ?? files.length
      )}`
    )
  }
  return out
}
