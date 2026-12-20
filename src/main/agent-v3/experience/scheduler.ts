/**
 * 什么时候叫整理员：会话真的空出来之后（`released`），排队，一次一个，不急。
 *
 * ## 为什么等、为什么一次一个
 *
 * 用户就在这台机器上干活。整理是后台的事，不该和用户的下一句话抢模型、抢磁盘。
 * 所以会话结束后先等一会儿，再按顺序一个一个整理；同一条会话连着结束好几轮，
 * 只在最后一轮之后整理一次（原始账是追加的，最后那次能看到全部）。
 *
 * ## 用哪个模型
 *
 * 这条会话绑的模型，没绑过才用当前的默认模型；不新增设置（设计稿 13.1）。
 * 用户在这条对话里选了 B、主模型是 A 时，整理它的钱该花在 B 上，不该替用户另扣 A。
 * 走 `resolveBinding` + `completeText`，和应用里别的一问一答同一条路。
 */

import { app } from 'electron'
import { join } from 'path'

import { observeAgentRuns } from '../host/runObserver'
import { curateSession, type CurateResult } from './curator'
import { createEditorProbe, type EditorProbe } from './probe'
import { ExperienceStore } from './store'
import {
  markCurated,
  pruneTrails,
  readTrail,
  TRAIL_SUBDIR,
  type TrailCall,
  type TrailHeader
} from './trail'
import { repairLayer } from './upkeep'

/** 会话结束后等多久再整理。用户常常紧接着再发一句，那一轮结束再说 */
export const CURATE_DELAY_MS = 60_000

/**
 * 经验的「家」：通用层目录，原始账在它的 `.trail/` 下。
 *
 * 拿不到 userData（测试里 electron 是桩）就回 undefined —— 那时经验系统退化成
 * 「只有本工程一层、不记账」，不该让会话因此失败。
 */
export function experienceHome(): string | undefined {
  try {
    return join(app.getPath('userData'), 'experience')
  } catch {
    return undefined
  }
}

/** 给宿主摊进 `SessionContext` 用：拿不到目录时不带这个键 */
export function experienceHomeContext(): { experienceHome?: string } {
  const home = experienceHome()
  return home ? { experienceHome: home } : {}
}

async function defaultComplete(system: string, user: string, sessionId?: string): Promise<string> {
  // 懒加载：模型配置这一串依赖不该在应用启动时就拉进来
  const { resolveBinding, completeText, userMessage } = await import('../../ai/piCompletion')
  const pin = sessionId ? await sessionPin(sessionId) : undefined
  const binding = await resolveBinding(pin ? { pin } : {})
  return completeText(binding.provider, binding.modelId, {
    system,
    messages: [userMessage(user)],
    temperature: 0.2,
    maxTokens: 2000
  })
}

/** 会话执行记录里绑的模型，还能用才给。读不到就当没绑，退回默认模型 */
async function sessionPin(
  sessionId: string
): Promise<{ providerId: string; modelId: string } | undefined> {
  try {
    const { loadExecutionOptions } = await import('../core/sessionExecutionOptions')
    const { pinnableSessionModel } = await import('../core/sessionModel')
    return await pinnableSessionModel((await loadExecutionOptions(sessionId))?.model)
  } catch (error) {
    console.warn(`[Experience] 读会话 ${sessionId} 绑的模型失败，改用默认模型:`, error)
    return undefined
  }
}

export interface CuratorSchedulerDeps {
  home?: string
  delayMs?: number
  /** `sessionId` 是正在整理的会话，用来挑它绑的模型 */
  complete?: (system: string, user: string, sessionId?: string) => Promise<string>
  /** 到引擎里验真。缺省用真的编辑器探针（见 `probe.ts`）；测试传桩 */
  probe?: EditorProbe
  onResult?: (sessionId: string, result: CurateResult) => void
}

export function startExperienceCurator(deps: CuratorSchedulerDeps = {}): () => void {
  const home = deps.home ?? experienceHome()
  if (!home) return () => {}
  const trailDir = join(home, TRAIL_SUBDIR)
  const delay = deps.delayMs ?? CURATE_DELAY_MS
  const complete = deps.complete ?? defaultComplete
  const probe = deps.probe ?? createEditorProbe()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  // 通用层的旧账启动时就修（见 upkeep.ts）：不等哪次会话结束，设置页一打开就是修好的样子。
  // 各工程那一层在整理员给它干活时修
  let chain: Promise<unknown> = repairLayer(new ExperienceStore(home)).catch((error) =>
    console.warn('[Experience] 修旧账失败，已忽略:', error)
  )

  const curate = async (sessionId: string): Promise<void> => {
    const trail = await readTrail(trailDir, sessionId)
    if (!trail || trail.calls.length <= trail.curatedThrough) return
    // 会话中途换过工程 / 引擎：按各自的 header 分开整理，经验才落到学到它的那个工程
    const groups = new Map<string, { header: TrailHeader; calls: TrailCall[] }>()
    for (let index = trail.curatedThrough; index < trail.calls.length; index++) {
      const header = trail.headers[index]!
      const key = `${header.projectRoot}\n${header.engineVersion ?? ''}`
      const group = groups.get(key) ?? { header, calls: [] }
      group.calls.push(trail.calls[index]!)
      groups.set(key, group)
    }
    const result: CurateResult = { calledModel: false, written: [] }
    for (const { header, calls } of groups.values()) {
      const part = await curateSession({
        header,
        calls,
        complete: (system, user) => complete(system, user, sessionId),
        globalDir: home,
        probe,
        // 期望动作里的工具必须是这次会话真的调过的，原始账本身就是那份名单
        knownTools: new Set(calls.map((call) => call.tool))
      })
      result.calledModel ||= part.calledModel
      result.written.push(...part.written)
    }
    await markCurated(trailDir, sessionId, trail.calls.length)
    if (result.written.length > 0) {
      console.log(`[Experience] 会话 ${sessionId} 整理出 ${result.written.length} 条经验`)
    }
    deps.onResult?.(sessionId, result)
    await pruneTrails(trailDir)
  }

  const unsubscribe = observeAgentRuns((signal) => {
    if (signal.type === 'started') {
      // 又开了一轮：等它结束再整理
      clearTimeout(timers.get(signal.sessionId))
      timers.delete(signal.sessionId)
      return
    }
    if (signal.type !== 'released' || signal.sessionId.includes(':')) return
    clearTimeout(timers.get(signal.sessionId))
    timers.set(
      signal.sessionId,
      setTimeout(() => {
        timers.delete(signal.sessionId)
        chain = chain
          .then(() => curate(signal.sessionId))
          .catch((error) => console.warn('[Experience] 整理失败，已忽略:', error))
      }, delay)
    )
  })

  return () => {
    unsubscribe()
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  }
}
