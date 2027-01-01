/**
 * Agent V3 的工作室模式（`/team`）：把团队挂到一轮运行上，以及任务板面板的那组 IPC。
 *
 * 从 `agentV3.ts` 拆出来。
 */

import { existsSync } from 'fs'
import { join } from 'path'
import { ipcMain } from 'electron'
import { notifyAgentRun } from '../agent-v3/host/runObserver'

import { midRunMessage } from '../agent-v3/core/midRunMessage'
import { projectPathKey } from '../agent-v3/core/projectPathKey'
import type { ToolMeta } from '../agent-v3/tools/defineTool'
import type { SessionContext } from '../agent-v3/core/createAgent'
import {
  applyPmResponse,
  pmWaitingOnClient,
  readPmContract,
  renderPmStatus,
  updatePmContract,
  type PmResponse
} from '../agent-v3/core/team/pmContract'
import { runWithEditorKey } from '../agent-v3/core/team/editorKey'
import { createTeamStore } from '../agent-v3/core/team/teamStore'
import { runningHybridTeam } from '../agent-v3/core/team/hybridTeam'
import { createTeamLive, type TeamLive } from '../agent-v3/core/team/teamLive'
import { awaitTeamWork } from '../agent-v3/core/team/teamWait'
import {
  assignMemberModel,
  assignMemberThinking,
  loadTeamModels,
  recordReopen
} from '../agent-v3/core/team/teamModels'
import { createTrackRecord } from '../agent-v3/core/team/trackRecord'
import { loadModelDossiers, recheckModel } from '../agent-v3/core/team/modelDossier'
import {
  isMemberThinkingLevel,
  teamModelCandidates,
  type TeamChampionView,
  type TeamStateView
} from '../../shared/agentTeam'
import { readSettings as readAiSettings } from '../ai/store'
import { buildCrashNotice, type EditorWatchEvent } from '../agent-v3/core/team/editorWatch'
import { startTeamEditorWatch } from './teamEditorWatch'
import {
  endExternalTeam,
  externalTeamExists,
  isExternalTeamId,
  isHybridTeam,
  listExternalTeams,
  readExternalTeamState
} from './externalTeams'
import { createTeamSnapshots } from './teamSnapshots'
import {
  applyVerdict,
  createTeamGate,
  noteWrite,
  teamDirsFor,
  trackRecordFile,
  type TeamState
} from '../agent-v3/core/team/teamSession'
import {
  buildBoardNudge,
  carryOverTasks,
  changedSince,
  formatBoardCarryOver,
  reopenedJobTask,
  verdictIsStale
} from '../agent-v3/core/team/boardRecap'
import {
  DismissalError,
  dismissMember,
  formatUserDismissals
} from '../agent-v3/core/team/dismissal'
import {
  loadExecutionOptions,
  saveExecutionOptions,
  type SessionExecutionOptions
} from '../agent-v3/core/sessionExecutionOptions'
import type { Agent } from '@earendil-works/pi-agent-core'
import { activeAgents, callRiskOf, type ActiveAgentRun } from './agentV3Runs'
import { PM_CONTRACT_BLOCK } from '../../shared/contextMarkers'

/**
 * 工作室模式（`/team`）挂到这一轮的 ctx 上。必须在 `createUnrealAgent` 之前：
 * 团队工具和制作人的那段提示词是装配时就定下来的。
 *
 * 只读模式不进工作室：理由同 `/goal`（`checkGoalPreconditions`）—— 什么都改不了的
 * 团队做不出游戏，这一轮按普通对话跑。
 */
export async function prepareTeam(
  ctx: SessionContext,
  options: SessionExecutionOptions,
  emit: (channel: string, payload: unknown) => void
): Promise<void> {
  const team = options.team
  if (!team || options.mode === 'ask') return
  // 名册、任务板、留言一变就告诉界面去重读 —— 任务板面板靠它跟上，不用轮询
  const changed = (): void => {
    emit('agent-v3:team-board', { sessionId: ctx.sessionId })
    notifyAgentRun({ type: 'team', sessionId: ctx.sessionId })
  }
  const store = createTeamStore(teamDirsFor(ctx.sessionId), Date.now, changed)
  await store.ensure()
  // 上一轮断网收工时，派到后台的队员不会跟着停，还在这个进程里干。接着用那一份 live：
  // 换新的话界面看不到它们在跑，制作人收工前也不会等它们交活
  const previous = liveTeams.get(ctx.sessionId)
  const carried = previous && previous.pendingJobs().length > 0 ? previous : undefined
  const stillRunning = new Set(carried?.pendingJobs().map((job) => teamKey(job.member)) ?? [])
  // 上次运行没交回的活（盒子关了、崩了）不会再交回来了；不收掉，界面上会一直挂着「正在写」。
  // 还在跑的不收：收成停下后它交回来也改不回去
  await store
    .closeOpenJobs('上次运行中断，这件活没有交回', (job) => stillRunning.has(teamKey(job.member)))
    .catch(() => undefined)
  ctx.pacedRequests = true
  // 团队模式统一全放行：制作人和队员都不弹确认框，由模型自己判断。
  // 队员经 `...parent` 继承这一档。和混合团队的默认一致，三种跑法同一个规矩
  ctx.approvalMode = 'yolo'
  // 谁开始跑、谁在等也告诉界面（任务板上的办公室）。派活时几个人同时开工，合并成一次
  let liveTimer: ReturnType<typeof setTimeout> | null = null
  const live =
    carried ??
    createTeamLive(
      store,
      () => {
        if (liveTimer) return
        liveTimer = setTimeout(() => {
          liveTimer = null
          changed()
        }, TEAM_LIVE_COALESCE_MS)
      },
      // 队员的动态当场推，不让界面为一行字重读整份任务板
      (activity) => {
        emit('agent-v3:team-activity', { sessionId: ctx.sessionId, ...activity })
        notifyAgentRun({ type: 'team-activity', sessionId: ctx.sessionId, ...activity })
      }
    )
  liveTeams.set(ctx.sessionId, live)
  ctx.team = {
    objective: team.objective,
    // 拷一份：中途插的话由 `noteLaterRequest` 同时追加到这里和执行记录里
    ...(team.requests?.length ? { requests: [...team.requests] } : {}),
    store,
    live,
    // 队员交回改动时存一份工程快照，制作人用 team_snapshot 列出来、退回
    snapshots: createTeamSnapshots(),
    ...(team.mode === 'pm'
      ? {
          pm: {
            // 交付（pm_report final）前要过验收，且验收之后没再改过工程
            verdict: async () => {
              const current = options.team ?? team
              const activity = await store.activity(TEAM_ACTIVITY_LOOKBACK).catch(() => [])
              return {
                verdict: current.verdict,
                stale: verdictIsStale(current.verdictAt, current.lastWriteAt, activity)
              }
            },
            onChange: changed
          }
        }
      : {}),
    onVerdict: async (verdict) => {
      options.team = applyVerdict(options.team ?? team, verdict)
      await saveExecutionOptions(ctx.sessionId, options)
      // 执行记录只留最近一次；每次的结论进团队事件，往来记录里一条一条看得到（落盘失败不影响交付闸）
      await store
        .recordEvent({ kind: 'verdict', verdict: options.team.verdict ?? 'fail' })
        .catch(() => undefined)
      changed()
    }
  }
}

/** 面板上最多显示多少条留言。它是近况，不是档案 —— 全量在 `<会话>.team/mail.json` */
const TEAM_PANEL_MAIL = 30
/** 面板上最多显示多少件活、多少条团队事件。同上，是近况 */
const TEAM_PANEL_JOBS = 60
const TEAM_PANEL_EVENTS = 20

/** 动静通知合并的窗口。人眼看不出这一点延迟，几个人同时开工只重读一次 */
const TEAM_LIVE_COALESCE_MS = 120

/**
 * 每条工作室对话最近一次运行的 `TeamLive`。面板读「谁在跑」要它，而它只挂在这一轮的
 * ctx 上。下一轮 `prepareTeam` 换成新的；结束团队模式时删掉
 */
export const liveTeams = new Map<string, TeamLive>()

/** 任务板面板要的一整份。不是工作室的会话返回 null */
export async function readTeamState(sessionId: string): Promise<TeamStateView | null> {
  // 外部团队（Claude Code 当大脑）没有盒子侧的对话，账在 external.json 里
  if (isExternalTeamId(sessionId)) return readExternalTeamState(sessionId)
  const options = await loadExecutionOptions(sessionId)
  const team = options?.team
  if (!team) return null
  const champion = await readChampionView(teamProjectDir(options))
  const store = createTeamStore(teamDirsFor(sessionId))
  const [members, dismissals, board, mail, activity, jobs, events, usage] = await Promise.all([
    store.roster(),
    store.dismissals(),
    store.board(),
    store.mail(),
    store.activity(TEAM_ACTIVITY_LOOKBACK),
    store.jobs(TEAM_PANEL_JOBS),
    store.events(TEAM_PANEL_EVENTS),
    store.usage()
  ])
  return {
    objective: team.objective,
    ...(team.mode === 'pm' ? { pm: await readPmContract(store.dirs.stateDir) } : {}),
    // 任务板只显示最后一句；全部的话给验收员
    ...(team.requests?.length ? { latestRequest: team.requests[team.requests.length - 1] } : {}),
    verdict: team.verdict,
    ...(team.verdictAt !== undefined ? { verdictAt: team.verdictAt } : {}),
    verdictStale: verdictIsStale(team.verdictAt, team.lastWriteAt, activity),
    deliveries: team.deliveries,
    ...(team.roundStartedAt !== undefined ? { roundStartedAt: team.roundStartedAt } : {}),
    members,
    ...(dismissals.length ? { dismissals } : {}),
    board,
    mail: mail.slice(-TEAM_PANEL_MAIL),
    jobs,
    events,
    ...(usage.total.total > 0 || usage.total.cost > 0 ? { usage } : {}),
    ...(liveTeams.has(sessionId) ? { live: liveTeams.get(sessionId)!.view() } : {}),
    ...(champion ? { champion } : {})
  }
}

/**
 * 任务板上「重开」那两个入口认的「这是一个团队」：盒子里的看执行记录，外部团队看 external.json。
 * 换模型不走这里 —— 外部团队的队员在 Claude Code 里，盒子换不了它的模型
 */
export async function isTeamSession(sessionId: string): Promise<boolean> {
  if (isExternalTeamId(sessionId)) return externalTeamExists(sessionId)
  return Boolean((await loadExecutionOptions(sessionId))?.team)
}

/** 判「这一轮改没改过工程」「验收后改没改过」时，往回看多少条队员交活记录 */
const TEAM_ACTIVITY_LOOKBACK = 50

/**
 * 交付闸：没过验收就收尾时，替制作人补一句（见 `core/team/teamSession.ts`）。
 *
 * 顺带记下制作人自己改工程的时刻（队员的改动 `team_send` 已经记在 activity 里），
 * 收尾时拿它对任务板：这一轮改了工程、旧账却没人动，补一句（见 `core/team/boardRecap.ts`）。
 */
export function attachTeamGate(
  agent: Agent,
  ctx: SessionContext,
  options: SessionExecutionOptions,
  allTools: Array<{ name: string; unrealBox: ToolMeta }>,
  emit: (channel: string, payload: unknown) => void
): void {
  const team = ctx.team
  if (!team || !options.team) return
  const riskOf = callRiskOf(allTools)
  const setState = async (next: TeamState): Promise<void> => {
    options.team = next
    await saveExecutionOptions(ctx.sessionId, options)
  }
  // 开始事件上才有参数（按参数算风险，dry_run 不算写），结束事件上才知道成没成
  const writing = new Set<string>()
  agent.subscribe(async (event) => {
    if (event.type === 'tool_execution_start') {
      // 不认识的工具按写算，同审批门：不认识的一律从严
      if ((riskOf(event.toolName, event.args) ?? 'destructive') !== 'safe') {
        writing.add(event.toolCallId)
      }
      return
    }
    if (event.type !== 'tool_execution_end' || !writing.delete(event.toolCallId)) return
    if (event.isError || !options.team) return
    const next = noteWrite(options.team)
    if (next) {
      await setState(next)
      // 验收标签要从「未过」变成「改动后未重验」
      emit('agent-v3:team-board', { sessionId: ctx.sessionId })
    }
  })
  agent.subscribe(
    createTeamGate({
      getState: () => options.team!,
      setState,
      followUp: (text) => agent.followUp(midRunMessage(text)),
      report: (message) =>
        emit('agent-v3:notice', { sessionId: ctx.sessionId, message, level: 'info' }),
      awaitTeam: (signal) => awaitTeamWork(ctx.team, signal, () => agent.hasQueuedMessages()),
      ...(options.team.mode === 'pm'
        ? {
            waitingOnClient: async () =>
              pmWaitingOnClient(await readPmContract(team.store.dirs.stateDir))
          }
        : {}),
      checkBoard: async (state) => {
        const since = state.roundStartedAt
        if (since === undefined) return null
        const activity = await team.store.activity(TEAM_ACTIVITY_LOOKBACK)
        if (!changedSince(since, state.lastWriteAt, activity)) return null
        const stale = carryOverTasks(await team.store.board(), since)
        return stale.length > 0 ? buildBoardNudge(stale, Date.now()) : null
      }
    })
  )
}

/**
 * 开局摆给制作人看的任务板旧账（见 `core/team/boardRecap.ts`）。
 * 不是工作室、没有旧账、读不到任务板都给空串 —— 它是提醒，不能挡住这一轮。
 */
export async function teamCarryOverBlock(
  ctx: SessionContext,
  options: SessionExecutionOptions
): Promise<{ text: string; delivered: () => Promise<void> }> {
  const since = options.team?.roundStartedAt
  if (!ctx.team) return { text: '', delivered: async () => undefined }
  const store = ctx.team.store
  // 用户在任务板上辞了人：告诉制作人一声（只说一次），免得它接着给这个人派活。
  // 这句话真进了这一轮的消息才标成已告诉，没发出去下一轮再说
  const records = await store.unnotifiedDismissals().catch(() => [])
  const delivered = (): Promise<void> =>
    store.markDismissalsNotified(records).catch(() => undefined)
  let dismissed = formatUserDismissals(records)
  // 项目经理模式：每轮开局把确认单和阶段成果的现状摆出来 —— 甲方点了确认、回答了哪一问，都在这里
  if (options.team?.mode === 'pm') {
    const status = renderPmStatus(await readPmContract(ctx.team.store.dirs.stateDir))
    if (status) {
      dismissed = [
        dismissed,
        `${PM_CONTRACT_BLOCK.open}\nGDBox note, not the user: the confirmation sheet and stage results as they stand now.\n${status}\n${PM_CONTRACT_BLOCK.close}`
      ]
        .filter(Boolean)
        .join('\n\n')
    }
  }
  if (since === undefined) return { text: dismissed, delivered }
  try {
    const board = formatBoardCarryOver(carryOverTasks(await store.board(), since), Date.now())
    return { text: [dismissed, board].filter(Boolean).join('\n\n'), delivered }
  } catch {
    return { text: dismissed, delivered }
  }
}

/** 正在看护的编辑器，按会话记。一轮结束（`finally` 里）就停 */
const editorWatchBySession = new Map<string, () => void>()

export function stopEditorWatch(sessionId: string): void {
  editorWatchBySession.get(sessionId)?.()
  editorWatchBySession.delete(sessionId)
}

/** 给用户看的那一句（界面提示）。给制作人看的在 `buildCrashNotice` */
function watchNotice(event: EditorWatchEvent): string {
  if (event.kind === 'crashed') {
    return `编辑器已崩溃${event.reason ? `（${event.reason.slice(0, 120)}）` : ''}，正在自动重新打开工程…`
  }
  if (event.kind === 'recovered') {
    return `编辑器已重新打开并连接（用时 ${Math.round(event.waitedMs / 1000)} 秒），已通知制作人。`
  }
  return `编辑器自动恢复失败：${event.why}`
}

/**
 * 工作室模式下看护这一局的编辑器：崩了自动重开，并把经过告诉制作人
 * （见 `core/team/editorWatch.ts`）。只管这一局此刻在干的那个工程。
 */
export function attachEditorWatch(
  agent: Agent,
  ctx: SessionContext,
  run: ActiveAgentRun,
  emit: (channel: string, payload: unknown) => void
): void {
  if (!ctx.team) return
  stopEditorWatch(ctx.sessionId)
  const isOurs = (projectDir: string): boolean => {
    const current = run.scope?.connectedProject?.projectPath
    return Boolean(current) && projectPathKey(current!) === projectPathKey(projectDir)
  }
  const stop = startTeamEditorWatch(isOurs, {
    onEvent: (event) => {
      // 记进团队的账：任务板上画成一条贯穿所有人的线（落盘失败不影响看护）
      void ctx.team?.store
        .recordEvent(
          event.kind === 'crashed'
            ? { kind: 'crashed', ...(event.reason ? { detail: event.reason.slice(0, 200) } : {}) }
            : event.kind === 'recovered'
              ? { kind: 'recovered' }
              : { kind: 'recoverFailed', detail: event.why.slice(0, 200) }
        )
        .catch(() => undefined)
      emit('agent-v3:notice', {
        sessionId: ctx.sessionId,
        message: watchNotice(event),
        level: event.kind === 'recovered' ? 'info' : 'warning'
      })
      agent.steer(midRunMessage(buildCrashNotice(event), Date.now()))
    }
  })
  editorWatchBySession.set(ctx.sessionId, stop)
}

/**
 * 工作室模式下整轮跑在编辑器钥匙的作用域里：制作人和它派出去的每个队员，
 * 改编辑器都要排队（见 `core/team/editorKey.ts`）。普通会话原样执行。
 */
export function withTeamScope<T>(
  options: SessionExecutionOptions,
  fn: () => Promise<T>
): Promise<T> {
  return options.team && options.mode !== 'ask' ? runWithEditorKey(fn) : fn()
}

/** 队员名不分大小写，同 `teamStore.ts` */
const teamKey = (name: string): string => name.trim().toLowerCase()

/** 这条团队对话绑的 Godot 工程。没绑、或者目录里没有 project.godot 给 null */
function teamProjectDir(options: SessionExecutionOptions | null | undefined): string | null {
  const dir = options?.sessionProject?.projectPath
  return dir && existsSync(join(dir, 'project.godot')) ? dir : null
}

/**
 * 面板上的「冠军」区。起 Godot 那一侧（`tools/godot/regression.ts`）懒加载；
 * 读不到（没绑工程、没用例也没冠军、文件坏了）就不给，不挡住整块面板
 */
async function readChampionView(projectDir: string | null): Promise<TeamChampionView | undefined> {
  if (!projectDir) return undefined
  try {
    const { regressionStoreFor } = await import('../agent-v3/tools/godot/regression')
    const store = regressionStoreFor(projectDir)
    const [{ cases, tampered }, record] = await Promise.all([store.list(), store.champion()])
    if (!cases.length && !record.current) return undefined
    const current = record.current
    return {
      current: current
        ? {
            snapshot: current.commit.slice(0, 7),
            promotedAt: current.promotedAt,
            passed: current.evidence.cases.passed,
            total: current.evidence.cases.total,
            reason: current.evidence.acceptance.reason
          }
        : null,
      promotions: record.history.length,
      cases: cases.map((c) => ({
        id: c.id,
        title: c.title,
        status: c.status,
        ...(c.retired ? { note: c.retired.reason } : c.flakyReason ? { note: c.flakyReason } : {})
      })),
      tampered
    }
  } catch {
    return undefined
  }
}

export function registerAgentV3TeamIPC(): void {
  /** 工作室模式的任务板面板：名册、任务、留言、验收结论。不是工作室的会话给 null */
  /** 「外部团队」页：Claude Code 当大脑的那些团队（`ext-*`），最近的在前 */
  ipcMain.handle('agent-v3:external-teams', async () => ({
    success: true,
    teams: await listExternalTeams()
  }))

  /**
   * 项目经理模式：甲方在卡片上点了确认、选了一项、确认或签收了一份成果。
   * 记进 `pm.json`（代码闸门读它），界面随后把同一件事作为一条消息发给项目经理。
   * 旧卡片（作废的版本、被取代的成果）点了会被拒。
   */
  ipcMain.handle(
    'agent-v3:pm-respond',
    async (event, args: { sessionId?: string; response?: PmResponse }) => {
      const sessionId = args?.sessionId
      const response = args?.response
      if (typeof sessionId !== 'string' || !sessionId || !response) {
        return { success: false, error: 'sessionId 和 response 都要给' }
      }
      if ((await loadExecutionOptions(sessionId))?.team?.mode !== 'pm') {
        return { success: false, error: '这条对话不是项目经理模式' }
      }
      try {
        await updatePmContract(teamDirsFor(sessionId).stateDir, (contract) =>
          applyPmResponse(contract, response)
        )
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
      }
      event.sender.send('agent-v3:team-board', { sessionId })
      return { success: true }
    }
  )

  ipcMain.handle('agent-v3:team-state', async (_event, args: { sessionId?: string }) => {
    if (typeof args?.sessionId !== 'string' || !args.sessionId) return { success: true, team: null }
    return { success: true, team: await readTeamState(args.sessionId) }
  })

  /**
   * 用户在任务板上点「重开」：卡住的那件改回待办，下一轮开局制作人会看到
   * （`boardRecap.ts` 的旧账里带「用户重开」）。
   *
   * 这一轮正跑着也允许：任务板是一份文件，这里只改一项。制作人下一轮开局一定看得到；
   * 这一轮要是改过工程，收尾对账会重读任务板，当场就能看到 —— 这是好事，不用拦。
   */
  ipcMain.handle(
    'agent-v3:team-task-reopen',
    async (event, args: { sessionId?: string; taskId?: string }) => {
      const sessionId = args?.sessionId
      const taskId = args?.taskId
      if (typeof sessionId !== 'string' || !sessionId || typeof taskId !== 'string' || !taskId) {
        return { success: false, error: 'sessionId 和 taskId 都要给' }
      }
      if (!(await isTeamSession(sessionId))) {
        return { success: false, error: '这条 session 不是团队模式' }
      }
      const store = createTeamStore(teamDirsFor(sessionId))
      const before = (await store.board()).find((task) => task.id === taskId)
      if (!before) {
        return { success: false, error: `任务板上没有 ${taskId}` }
      }
      await store.patchBoard([{ id: taskId, status: 'todo', reopenedAt: Date.now() }])
      // 打回是履历里分量最重的一条：记到干这件活的那个模型头上。记不上不影响重开本身。
      // 只有交过货（done）的才算「被用户打回」：卡住（blocked）重开多半是环境问题，
      // 而且活动记录分不清是哪件活，记下去只会冤枉上一件交货的模型
      if (before.status === 'done') {
        await recordReopen(store, taskId, createTrackRecord(trackRecordFile()).add).catch(
          (error: unknown) => console.warn('[team] 打回没记进履历:', error)
        )
      }
      event.sender.send('agent-v3:team-board', { sessionId })
      return { success: true }
    }
  )

  /**
   * 用户在成果架上「重开」一件停下的活：任务板上加一项挂着「用户重开」的待办，
   * 下一轮开局制作人在旧账里看到它，派不派、派给谁它定（见 `reopenedJobTask`）。
   *
   * 和上面的任务重开一样，这一轮正跑着也允许：改的只是两本账。
   */
  ipcMain.handle(
    'agent-v3:team-job-reopen',
    async (event, args: { sessionId?: string; jobId?: string }) => {
      const sessionId = args?.sessionId
      const jobId = args?.jobId
      if (typeof sessionId !== 'string' || !sessionId || typeof jobId !== 'string' || !jobId) {
        return { success: false, error: 'sessionId 和 jobId 都要给' }
      }
      if (!(await isTeamSession(sessionId))) {
        return { success: false, error: '这条 session 不是团队模式' }
      }
      const store = createTeamStore(teamDirsFor(sessionId))
      const job = await store.reopenJob(jobId)
      if (!job) {
        return { success: false, error: `${jobId} 不是一件停下的活` }
      }
      await store.patchBoard([reopenedJobTask(job, job.reopenedAt ?? Date.now())])
      event.sender.send('agent-v3:team-board', { sessionId })
      return { success: true }
    }
  )

  /**
   * 用户在任务板上给一个队员换模型。
   *
   * 这一轮正跑着也允许：派活在轮到它开工那一刻才读名册定模型，所以正在干的那件不受影响，
   * 下一件就用新的。记成「用户定的」，制作人改设定时会看到、除非用户开口不再改。
   */
  ipcMain.handle(
    'agent-v3:team-member-model',
    async (
      event,
      args: { sessionId?: string; name?: string; providerId?: string; modelId?: string }
    ) => {
      const { sessionId, name, providerId, modelId } = args ?? {}
      if (!sessionId || !name || !providerId || !modelId) {
        return { success: false, error: 'sessionId、name、providerId、modelId 都要给' }
      }
      if (!(await loadExecutionOptions(sessionId))?.team && !(await isHybridTeam(sessionId))) {
        return { success: false, error: '这条 session 不是团队模式' }
      }
      // 先过入职体检：不会调工具的模型换上去也干不了活，当场说清卡在哪比派活时才出错好
      const models = await loadTeamModels()
      const result = await assignMemberModel(
        createTeamStore(teamDirsFor(sessionId)),
        models?.candidates ?? teamModelCandidates((await readAiSettings()).providers),
        name,
        { providerId, modelId },
        models?.checkup,
        models?.thinkingLevels
      )
      if (!result.success) return result
      event.sender.send('agent-v3:team-board', { sessionId })
      return { success: true }
    }
  )

  /**
   * 用户在任务板上给一个队员定思考档位。`level` 为 null = 不钉，跟团队那一档。
   * 同换模型：正跑着也允许，它下一件活开始用。
   */
  ipcMain.handle(
    'agent-v3:team-member-thinking',
    async (event, args: { sessionId?: string; name?: string; level?: string | null }) => {
      const { sessionId, name, level = null } = args ?? {}
      if (!sessionId || !name || (level !== null && !isMemberThinkingLevel(level))) {
        return { success: false, error: 'sessionId、name 都要给，level 是档位或 null' }
      }
      if (!(await loadExecutionOptions(sessionId))?.team && !(await isHybridTeam(sessionId))) {
        return { success: false, error: '这条 session 不是团队模式' }
      }
      const result = await assignMemberThinking(
        createTeamStore(teamDirsFor(sessionId)),
        name,
        level,
        (await loadTeamModels())?.thinkingLevels
      )
      if (!result.success) return result
      event.sender.send('agent-v3:team-board', { sessionId })
      return { success: true }
    }
  )

  /**
   * 用户在任务板上辞退一个队员。规矩和制作人的 `team_dismiss` 同一份（`dismissal.ts`）：
   * 理由必填，手上有活的不能辞，没做完的任务清掉负责人，档案留底。
   *
   * 这一轮正跑着也允许，只要这个人手上没活：派活在轮到它开工时才读名册，
   * 排着队的那件会因为它不在名册上而不开工。下一轮开局制作人会被告知（`teamCarryOverBlock`）。
   */
  ipcMain.handle(
    'agent-v3:team-member-dismiss',
    async (event, args: { sessionId?: string; name?: string; reason?: string }) => {
      const { sessionId, name, reason } = args ?? {}
      if (!sessionId || !name || typeof reason !== 'string') {
        return { success: false, error: 'sessionId、name、reason 都要给' }
      }
      const hybrid = await isHybridTeam(sessionId)
      if (!hybrid && !(await loadExecutionOptions(sessionId))?.team) {
        return { success: false, error: '这条 session 不是团队模式' }
      }
      const store = createTeamStore(teamDirsFor(sessionId))
      // 混合团队的队员跑在宿主上（`core/team/hybridTeam.ts`），谁在跑问它
      const live = hybrid ? runningHybridTeam(sessionId)?.live : liveTeams.get(sessionId)
      // 没在跑的时候，账上挂着的「在干」是上次被打断留下的，下一轮开局会收掉，不算手上有活
      const running = hybrid ? live !== undefined : activeAgents.has(sessionId)
      const openJobs = running
        ? (await store.jobs()).filter((job) => job.endedAt === undefined)
        : []
      try {
        await dismissMember(store, {
          name,
          by: 'user',
          grounds: 'user',
          reason: reason.slice(0, 500),
          isBusy: (who) =>
            running &&
            (!!live?.isRunning(who) ||
              openJobs.some((job) => job.member.toLowerCase() === who.toLowerCase()))
        })
      } catch (error) {
        if (error instanceof DismissalError) {
          return { success: false, error: error.message, errorKey: error.code }
        }
        throw error
      }
      event.sender.send('agent-v3:team-board', { sessionId })
      return { success: true }
    }
  )

  ipcMain.handle('agent-v3:team-models', async () => ({
    success: true,
    models: await loadModelDossiers()
  }))

  /** 设置「团队」页的「重新检测」 */
  ipcMain.handle(
    'agent-v3:team-model-checkup',
    async (_event, args: { providerId?: string; modelId?: string }) => {
      const { providerId, modelId } = args ?? {}
      if (!providerId || !modelId) return { success: false, error: 'providerId、modelId 都要给' }
      return recheckModel({ providerId, modelId })
    }
  )

  /**
   * 结束团队模式：之后这条对话回到普通对话，交付闸不再催。
   *
   * 任务板、队员和他们的记忆都留在盘上 —— 下次在这条对话里 `/team` 还接得上。
   * 正在跑的时候不让结束：这一轮手上拿着团队状态，收尾时会把它写回去，等于没结束。
   */
  ipcMain.handle('agent-v3:team-end', async (event, args: { sessionId?: string }) => {
    const sessionId = args?.sessionId
    if (typeof sessionId !== 'string' || !sessionId)
      return { success: false, error: '缺 sessionId' }
    // 外部团队只是标记结束：它的循环在 Claude Code 里，盒子停不了
    if (isExternalTeamId(sessionId)) {
      const found = await endExternalTeam(sessionId)
      if (found) event.sender.send('agent-v3:team-board', { sessionId })
      return found ? { success: true } : { success: false, error: '没有这个外部团队' }
    }
    if (activeAgents.has(sessionId)) return { success: false, errorKey: 'running' }
    const options = await loadExecutionOptions(sessionId)
    if (!options?.team) return { success: true }
    delete options.team
    liveTeams.delete(sessionId)
    await saveExecutionOptions(sessionId, options)
    event.sender.send('agent-v3:team-board', { sessionId })
    return { success: true }
  })

  /** 设置「团队」页：每个模型的体检结论和履历汇总（`modelDossier.ts`） */
  /**
   * 面板上的「恢复到冠军」：把工程退回到冠军那一份。退之前存一份眼下的，能反悔。
   * 正在跑的时候不行：队员可能正在写文件
   */
  ipcMain.handle('agent-v3:team-champion-restore', async (event, args: { sessionId?: string }) => {
    const sessionId = args?.sessionId
    if (!sessionId) return { success: false, error: 'sessionId 要给' }
    if (activeAgents.has(sessionId)) return { success: false, errorKey: 'running' }
    const dir = teamProjectDir(await loadExecutionOptions(sessionId))
    if (!dir) return { success: false, error: '这条对话没绑工程' }
    const { regressionStoreFor } = await import('../agent-v3/tools/godot/regression')
    const current = (await regressionStoreFor(dir).champion()).current
    if (!current) return { success: false, errorKey: 'no-champion' }
    try {
      const { rollbackProject } = await import('./teamSnapshots')
      const text = await rollbackProject(dir, current.commit.slice(0, 12), () => undefined)
      event.sender.send('agent-v3:team-board', { sessionId })
      return { success: true, text }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}
