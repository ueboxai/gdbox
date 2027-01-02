/**
 * 用本机 Codex 跑对话的 IPC 一侧。`agentV3.ts` 认出这条对话绑的是 Codex 的模型就转到这里。
 *
 * 事件、审批、提问走的都是盒子助手那几条通道，所以界面和手机不用区分是谁在跑。
 */

import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'

import { app, ipcMain } from 'electron'

import { isCodexHarness, type CodexHarnessModel } from '../../shared/codexHarness'
import { CODEX_EFFORTS } from '../../shared/thinkingLevels'
import type { AgentStartRejectionCode, SteerRejectionCode } from '../../shared/agentRunRejection'
import { mcpServerStatus, mcpServerTool } from '../agent-v3/capabilities/mcp'
import { hostUrl, readHostSettings } from '../agent-v3/capabilities/mcp/hostStore'
import { createApprovalGate } from '../agent-v3/core/approval'
import { snapshotMatchesScope, type EditorSnapshot } from '../agent-v3/core/editorSnapshot'
import { parseGoalCommand } from '../agent-v3/core/goalLoop'
import { formatAttachmentBlock, savePromptAttachments } from '../agent-v3/core/promptAttachments'
import { describePromptMedia, type PromptMediaFile } from '../agent-v3/core/promptMedia'
import { isUserAbort } from '../agent-v3/core/resume'
import {
  getSessionBinding,
  hasSessionBinding,
  withBindingWrite
} from '../agent-v3/core/sessionBinding'
import {
  loadExecutionOptions,
  saveExecutionOptions
} from '../agent-v3/core/sessionExecutionOptions'
import type { SessionModel } from '../agent-v3/core/sessionModel'
import type { SessionProjectScope } from '../agent-v3/core/sessionScope'
import { parsePmCommand, parseTeamCommand } from '../agent-v3/core/team/teamCommand'
import { looserThan, type CodexPermissionMode } from '../agent-v3/external/codex/approvals'
import { prepareCodexThread, runCodexTurn, type CodexSteer } from '../agent-v3/external/codex/run'
import { CodexNotInstalledError, codexService } from '../agent-v3/external/codex/service'
import { createApprovalRequester } from '../agent-v3/host/approvalChannel'
import type { AgentV3Event } from '../agent-v3/host/eventBridge'
import { createQuestionRequester } from '../agent-v3/host/questionChannel'
import { notifyAgentRun, toRunSignal } from '../agent-v3/host/runObserver'
import { rememberRunOwner } from '../agent-v3/host/runOwners'
import { mt } from '../i18n'

import type { AgentV3ExecuteArgs } from './agentV3'
import { editorSnapshotBlock, resolveTargetProject } from './agentV3ProjectScope'
import { activeAgents, acceptsSteer, type ActiveAgentRun } from './agentV3Runs'

/** 这条对话是不是用 Codex 跑。渲染层没带模型（后台任务、续跑）就看执行记录 */
export async function usesCodex(sessionId: string, requested?: SessionModel): Promise<boolean> {
  if (requested) return isCodexHarness(requested)
  const saved = await loadExecutionOptions(sessionId).catch(() => undefined)
  return isCodexHarness(saved?.model)
}

/** 工程路径有时带着 `project.godot`，工作目录要的是它所在的文件夹 */
async function workingDirectory(scope: SessionProjectScope): Promise<string> {
  const project = scope.sessionProject?.path ?? scope.connectedProject?.projectPath
  if (project) {
    const dir = /[\\/]project\.godot$/i.test(project) ? dirname(project) : project
    if (
      await fs
        .stat(dir)
        .then((stat) => stat.isDirectory())
        .catch(() => false)
    )
      return dir
  }
  // 没归到工程的对话：用 Codex 桌面版给普通对话用的同一个文件夹
  const dir = join(app.getPath('documents'), 'Codex')
  await fs.mkdir(dir, { recursive: true })
  return dir
}

async function boxMcp(): Promise<{ url: string; headers: Record<string, string> } | undefined> {
  if (!mcpServerStatus().running) return undefined
  const settings = await readHostSettings()
  return { url: hostUrl(settings), headers: { Authorization: `Bearer ${settings.token}` } }
}

interface CodexPrompt {
  text: string
  images: string[]
}

async function buildPrompt(
  parts: {
    message: string
    images?: AgentV3ExecuteArgs['images']
    mediaFiles?: PromptMediaFile[]
    contextText?: string
    editorSnapshot?: EditorSnapshot | null
  },
  scope: SessionProjectScope | undefined,
  sessionId: string
): Promise<CodexPrompt> {
  const attachments = await savePromptAttachments(parts.images, sessionId)
  return {
    text: [
      scope ? editorSnapshotBlock(parts.editorSnapshot, scope, sessionId) : '',
      formatAttachmentBlock(attachments),
      describePromptMedia(parts.mediaFiles ?? [], new Set()),
      parts.contextText ?? '',
      parts.message
    ]
      .filter(Boolean)
      .join('\n\n'),
    images: attachments.map((item) => item.path)
  }
}

/** 占位由调用方抢下，释放在这里：和 `executeAgent` 同一个约定 */
export async function executeCodex(
  event: Electron.IpcMainInvokeEvent,
  args: AgentV3ExecuteArgs,
  scope: SessionProjectScope,
  run: ActiveAgentRun,
  mode: () => CodexPermissionMode,
  alwaysAllowed: Set<string>
): Promise<unknown> {
  const { sessionId } = args
  const { sender } = event
  const { signal } = run.controller
  const send = (channel: string, payload: unknown): void => {
    if (!sender.isDestroyed()) sender.send(channel, payload)
  }
  const emit = (message: AgentV3Event): void => {
    send(message.channel, message.payload)
    const signalOut = toRunSignal(message)
    if (signalOut) notifyAgentRun(signalOut)
  }

  try {
    if (
      parseGoalCommand(args.prompt) ||
      parseTeamCommand(args.prompt) ||
      parsePmCommand(args.prompt)
    ) {
      return {
        success: false,
        code: 'CODEX_COMMAND_UNSUPPORTED' satisfies AgentStartRejectionCode,
        error: 'Codex chats do not support this command'
      }
    }
    rememberRunOwner(sessionId, sender.id)
    emit({ channel: 'agent-v3:start', payload: { sessionId } })

    const saved = await loadExecutionOptions(sessionId)
    const model = args.sessionModel ?? saved?.model
    if (!model) throw new Error('No Codex model is selected')
    run.selection = { providerId: model.providerId, modelId: model.modelId }
    const [prompt, cwd, mcp] = await Promise.all([
      buildPrompt(
        {
          message: args.prompt,
          images: args.images,
          mediaFiles: args.mediaFiles,
          editorSnapshot: args.editorSnapshot
        },
        scope,
        sessionId
      ),
      workingDirectory(scope),
      boxMcp()
    ])
    signal.throwIfAborted()

    const editorScreenshotEnabled = args.editorScreenshotEnabled ?? saved?.editorScreenshotEnabled
    const requestApproval = createApprovalRequester(sender, null)
    const { appSettingsManager } = await import('../appSettingsManager')
    const approveCall = createApprovalGate({
      sessionId,
      mode: () => {
        const current = mode()
        return current === 'read-only' ? 'ask' : current
      },
      isReadOnly: () => mode() === 'read-only',
      alwaysAllowed,
      persistent: {
        has: (name) =>
          (appSettingsManager.getSettings().agentAlwaysAllowedTools ?? []).includes(name),
        add: (name) => appSettingsManager.addAgentAlwaysAllowedTool(name)
      },
      lookup: mcpServerTool,
      request: requestApproval
    })

    const connected = scope.connectedProject
    const project = connected
      ? { projectName: connected.projectName, projectPath: connected.projectPath }
      : scope.sessionProject
        ? { projectName: scope.sessionProject.name, projectPath: scope.sessionProject.path }
        : undefined
    const save = (threadId: string | undefined): Promise<void> =>
      withBindingWrite(sessionId, () => {
        // 线程可能几秒后才就绪。只固定本轮执行目录，归属跟随用户最新的选择（含解绑）。
        return saveExecutionOptions(sessionId, {
          ...saved,
          project,
          sessionProject: hasSessionBinding(sessionId)
            ? getSessionBinding(sessionId)
            : saved?.sessionProject,
          mode: mode() === 'read-only' ? 'ask' : 'agent',
          thinkingLevel: args.thinkingLevel ?? saved?.thinkingLevel,
          model: { providerId: model.providerId, modelId: model.modelId },
          ...(editorScreenshotEnabled === undefined ? {} : { editorScreenshotEnabled }),
          ...(threadId ? { codex: { threadId } } : {})
        })
      })
    await save(saved?.codex?.threadId)

    const result = await runCodexTurn(
      codexService,
      {
        sessionId,
        model: model.modelId,
        text: prompt.text,
        images: prompt.images,
        cwd,
        threadId: saved?.codex?.threadId,
        mode,
        thinkingLevel: args.thinkingLevel ?? saved?.thinkingLevel ?? 'auto',
        boxMcp: mcp,
        link: { projectPath: project?.projectPath, editorScreenshotEnabled, sessionId },
        signal
      },
      {
        emit,
        requestApproval,
        remembered: alwaysAllowed,
        requestQuestion: createQuestionRequester(sender),
        approveBoxTool: async ({ id, name, args: toolArgs }, abort) => {
          const blocked = await approveCall(
            {
              toolCall: { type: 'toolCall', id, name, arguments: toolArgs },
              args: toolArgs
            } as Parameters<typeof approveCall>[0],
            abort
          )
          return blocked?.block !== true
        },
        saveThread: save,
        onModeApplied: (applied) => {
          run.permissionChanged = () => {
            if (run.ending || signal.aborted || !looserThan(applied, mode())) return
            send('agent-v3:notice', {
              sessionId,
              message: mt('codex.permissionLowered'),
              level: 'warning'
            })
            run.ending = true
            run.controller.abort()
          }
        },
        onSteerable: (steer) => {
          run.steerExternal = steer
        },
        onEnding: () => {
          run.ending = true
        },
        onHistoryLost: () =>
          send('agent-v3:notice', {
            sessionId,
            message: mt('codex.historyLost'),
            level: 'warning'
          })
      }
    )
    run.pendingStop = result.pendingStop
    // error 事件已经让气泡收尾。仍在等待停止时不能再走「启动失败」释放队列。
    if (result.pendingStop) return { success: false, error: result.error, pendingStop: true }
    if (result.error) return { success: false, error: result.error }
    return result.stopped
      ? { success: true, stopped: true }
      : { success: true, providerId: model.providerId, modelId: model.modelId }
  } catch (error) {
    // 理由同 `executeAgent`：停止不是故障，但界面还等着一条收尾事件
    if (isUserAbort(error) || signal.aborted) {
      emit({ channel: 'agent-v3:stopped', payload: { sessionId } })
      return { success: true, stopped: true }
    }
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[Codex] 会话 ${sessionId} 失败:`, error)
    notifyAgentRun({ type: 'error', sessionId, message })
    return {
      success: false,
      error: message,
      ...(error instanceof CodexNotInstalledError
        ? { code: 'CODEX_NOT_INSTALLED' satisfies AgentStartRejectionCode }
        : {})
    }
  } finally {
    const release = (): void => {
      activeAgents.release(sessionId)
      notifyAgentRun({ type: 'released', sessionId })
      send('agent-v3:released', { sessionId })
    }
    if (run.pendingStop) void run.pendingStop.done.then(release)
    else release()
  }
}

export interface CodexSteerArgs {
  sessionId: string
  message: string
  editorSnapshot?: EditorSnapshot | null
  images?: AgentV3ExecuteArgs['images']
  mediaFiles?: PromptMediaFile[]
  contextText?: string
}

export async function steerCodex(
  entry: ActiveAgentRun,
  steer: CodexSteer,
  args: CodexSteerArgs
): Promise<{
  success: boolean
  steerId?: string
  code?: SteerRejectionCode
  error?: string
  errorParams?: Record<string, string>
}> {
  const snapshot = args.editorSnapshot
  if (snapshot && (!entry.scope || !snapshotMatchesScope(snapshot, entry.scope))) {
    return {
      success: false,
      code: 'PROJECT_MISMATCH',
      error: 'Editor snapshot does not match the running project',
      errorParams: {
        snapshotProject: snapshot.project.projectName ?? '',
        runProject: entry.scope?.connectedProject?.projectName ?? ''
      }
    }
  }
  const prompt = await buildPrompt(args, entry.scope, args.sessionId)
  const steerId = acceptsSteer(entry) ? await steer(args.message, prompt.text, prompt.images) : null
  return steerId
    ? { success: true, steerId }
    : { success: false, code: 'NOT_RUNNING', error: '没有正在执行的 session' }
}

export async function codexThinkingLevels(modelId: string): Promise<unknown> {
  const model = (await codexService.listModels()).find((item) => item.id === modelId)
  if (!model) return null
  return {
    levels: CODEX_EFFORTS.filter((level) => model.efforts.includes(level)),
    levelMap: {},
    modelId,
    fastMode: false
  }
}

export function registerAgentV3CodexIPC(): void {
  ipcMain.handle(
    'agent-v3:codex-models',
    (): Promise<CodexHarnessModel[]> => codexService.listModels()
  )
  ipcMain.handle(
    'agent-v3:codex-prepare',
    async (_event, args?: Pick<AgentV3ExecuteArgs, 'sessionProject'>): Promise<void> => {
      const [model] = await codexService.listModels()
      if (!model) return
      const scope = resolveTargetProject(args?.sessionProject)
      const [cwd, mcp] = await Promise.all([workingDirectory(scope), boxMcp()])
      await prepareCodexThread(codexService, { model: model.id, cwd, boxMcp: mcp })
    }
  )
}
