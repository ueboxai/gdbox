/**
 * Agent V3 的工程作用域：这一轮该操作哪个 Godot 工程、给不给引擎工具、环境块里写什么。
 *
 * 从 `agentV3.ts` 拆出来。这里没有运行中的会话状态，全是「按当前连接和归属算一遍」。
 */

import { getSessionBinding } from '../agent-v3/core/sessionBinding'
import { getTargetConnectionId } from '../agent-v3/core/projectTargetContext'
import { projectPathKey } from '../agent-v3/core/projectPathKey'
import {
  resolveSessionScope,
  type ConnectedProjectRef,
  type LibraryProjectRef,
  type SessionProjectRef,
  type SessionProjectScope
} from '../agent-v3/core/sessionScope'
import { getPublicDatabase } from '../sqliteDataBase'
import { getAllProjects } from '../sqliteDataBase/models/project'
import { projectManager } from '../services/project/projectManager'
import type { EngineFacts } from '../agent-v3/core/createAgent'
import type { SessionProjectCandidate } from '../agent-v3/tools/builtin/setSessionProject'
import {
  formatEditorSnapshotBlock,
  snapshotMatchesScope,
  type EditorSnapshot
} from '../agent-v3/core/editorSnapshot'
import { formatLocalNow, type RuntimeEnvelope } from '../agent-v3/core/runtimeEnvelope'
import {
  saveExecutionOptions,
  type SessionExecutionOptions
} from '../agent-v3/core/sessionExecutionOptions'
import { serviceManager } from '../services'

/**
 * 项目库里登记过的工程（首页导入/新建时写进 SQLite 的那张 `projects` 表）。
 *
 * 对话上的工程戳只有名字，路径只有「盖戳那一刻正连着」才会记下来。
 * 但盒子其实是知道路径的 —— 用户自己在首页登记过。以前没人把这两边接上：
 * 一条归入 test222 的对话，模型为了找它的工程文件从 C:/ 开始整盘扫，
 * 而答案就躺在库里。
 */
export function projectLibrary(): LibraryProjectRef[] {
  try {
    return getAllProjects(getPublicDatabase()).map((record) => ({
      projectName: record.projectName,
      projectPath: record.projectPath,
      engineVersion: record.EngineAssociation
    }))
  } catch (error) {
    // 数据库没起来 / 表还没建时按「库里没有」处理。补路径是锦上添花，
    // 不该让整轮对话起不来
    console.warn('[AgentV3] 读取项目库失败，跳过路径补全:', error)
    return []
  }
}

/**
 * 算出这一轮该操作哪个 Godot 工程。
 *
 * **项目对项目**：对话归属哪个工程，指令就发给哪个工程；它没开着，
 * 这条对话就没有引擎能力（`engineAvailable: false`），而不是顺手操作旁边那个。
 * 没有归属的纯对话才跟着当前活跃项目走（projectManager 取最近连接的那个）。
 *
 * 算出来的 `targetConnectionId` 由调用方用 `runWithTargetConnectionId()`
 * 绑到本次执行流上 —— 不再写进模块级变量。两个会话并发时，模块级变量会被
 * 后来者覆盖，指令就静默发到别的工程上了（V2 时代出过一次，换个形式又会再出）。
 */
export function resolveTargetProject(
  sessionProject?: SessionProjectRef | null
): SessionProjectScope {
  try {
    return resolveSessionScope(
      sessionProject,
      projectManager.getInteractiveProjects(),
      currentProjectForFlow(),
      projectLibrary()
    )
  } catch {
    // 项目服务没起来时按「不指定」处理，别让整个请求失败
    return { engineAvailable: true, outOfScopeProjects: [] }
  }
}

/**
 * 纯对话该跟着哪个工程走。
 *
 * 默认是 `getCurrentProject()`（最近连上的那个）。但**执行流上已经绑了目标时
 * 以那个为准** —— `open_project` 打开新工程之后会把这一轮切过去
 * （见 `tools/adapted/project/awaitProjectLive.ts`），此时命令实际的去处是那个
 * 新工程，而「最近连上的」可能是同一时刻用户手动开的另一个。跑到一半重新体检
 * 引擎（`refreshEngine`）时如果按后者算，工具清单和环境块会指向一个和命令去处
 * 不同的工程 —— 那正是这套上下文机制要消灭的矛盾。
 *
 * 一轮**开始**时调用则拿不到目标（还没进 `runWithTargetConnectionId`），
 * 自然退回原来的行为。
 *
 * ## 绑着的编辑器中途没了就退回「最近连上的那个」，**但不动执行流**
 *
 * 这里一度会顺手把死目标摘掉，想让「环境块说 B、命令发往死掉的 A」这个矛盾
 * 消失。那样更糟：摘掉之后底层在恰好一个连接时会回退，命令**悄悄**落进 B；
 * 留着死 id 则会当场报「客户端不存在或已断开」，是能看见的失败。
 * 而且 `projectPath` 是崩溃重启自愈唯一的锚，删了就再也认不回那个工程。
 * 详见 `core/projectTargetContext.ts` 里那段说明。
 */
export function currentProjectForFlow(): ConnectedProjectRef | undefined {
  const targetId = getTargetConnectionId()
  const bound = targetId ? projectManager.getProject(targetId) : undefined
  if (bound?.isConnected && bound.interactive !== false) return bound

  return projectManager.getCurrentProject()
}

/**
 * 盒子知道的所有工程，给 `set_session_project` 挑。
 *
 * 两份合起来：项目库里登记过的（用户在首页导入/新建的，工程关着也查得到）
 * 加上此刻连着的（可能是用户手动打开、还没登记进库的）。少了任何一半，
 * 模型点名一个明明存在的工程会被回「盒子里没有这个工程」。
 */
export function sessionProjectCandidates(): SessionProjectCandidate[] {
  const connected = (() => {
    try {
      return projectManager.getInteractiveProjects()
    } catch {
      return []
    }
  })()
  const isLive = (projectPath?: string | null): boolean =>
    connected.some(
      (item) => projectPathKey(item.projectPath) === projectPathKey(projectPath ?? undefined)
    )

  const library = projectLibrary().map((record) => ({
    projectName: record.projectName ?? '',
    ...(record.projectPath ? { projectPath: record.projectPath } : {}),
    ...(record.engineVersion ? { engineVersion: record.engineVersion } : {}),
    connected: isLive(record.projectPath)
  }))

  const known = new Set(library.map((item) => projectPathKey(item.projectPath)))
  const extras = connected
    .filter((item) => !known.has(projectPathKey(item.projectPath)))
    .map((item) => ({
      projectName: item.projectName,
      ...(item.projectPath ? { projectPath: item.projectPath } : {}),
      ...(item.engineVersion ? { engineVersion: item.engineVersion } : {}),
      connected: true
    }))

  return [...library, ...extras].filter((item) => item.projectName)
}

/**
 * 把新归属写回执行记录，让「从断点继续」认同一个工程。
 *
 * ## 写的是 `sessionProject`，不是 `project`
 *
 * 那两个字段是两件事：`project` 是**这一轮打到了哪个工程**（`execute` 开局写的），
 * `sessionProject` 是**这条对话属于谁**（只有模型改归属时才写）。挤在一个字段里
 * 会出两种错：从没绑过、只是恰好在某个工程上跑过的对话，续跑时看起来像被钉住了；
 * 而模型明确「解除归属」之后那个字段被删掉，续跑的 `??` 就顺着掉到渲染层
 * 传下来的旧戳上，把刚解除的归属原样复活 —— 而工具刚跟用户说过「已解除」。
 * 所以解除要落成一个**显式的 `null`**，它和「从来没写过」必须分得开。
 *
 * ## 直接存调用方手上那一份，不再读一遍盘
 *
 * 以前这里是 load-modify-save。`await` 那一下留出一个窗口：`/goal` 的状态机
 * 在窗口里把轮次和改动台账写进了同一个文件，而这边拿着窗口**之前**读到的快照
 * 覆盖回去 —— 复核轮次回退，台账清空，续跑重跑一遍已经做完的复核。
 * 调用方给的 `live` 本来就是那个正在用、已经校验过的对象，直接存它，窗口就没了。
 *
 * 失败只记日志不抛：归属在执行流上和渲染层上都已经改过了，为了一次落盘失败
 * 让工具调用报错，会让模型以为换归属没成功而去重试。
 */
export async function persistSessionProject(
  sessionId: string,
  project: SessionProjectCandidate | null,
  live: SessionExecutionOptions,
  /**
   * 盘上那份 `mode`，续跑那条路要给。
   *
   * `resumeExecutionOptions` 把档位单向夹到 `ask`，那是**这一次运行**的约束，
   * 不是会话的属性。连着夹子一起落盘的话，一次只读续跑就把会话永久钉成只读。
   */
  modeOnDisk?: SessionExecutionOptions['mode']
): Promise<void> {
  /*
   * 只落盘，**不写表** —— 表（`core/sessionBinding.ts`）已经由调用方写过了，
   * 那是唯一的写入口。这里写的是它的影子，供盒子重启后重新灌回来。
   */
  live.sessionProject = project
    ? {
        projectName: project.projectName,
        ...(project.projectPath ? { projectPath: project.projectPath } : {}),
        // 引擎版本一起存：表里有、界面上渲得出来，这儿丢掉就是冷启动之后
        // 环境块里没有版本而胶囊上写着 5.5
        ...(project.engineVersion ? { engineVersion: project.engineVersion } : {})
      }
    : null

  try {
    await saveExecutionOptions(sessionId, modeOnDisk ? { ...live, mode: modeOnDisk } : live)
  } catch (error) {
    console.warn(
      `[AgentV3] 会话 ${sessionId} 的新工程归属没写进执行记录:`,
      (error as Error).message
    )
  }
}

/**
 * 跑到一半再体检一次引擎，状态没变就回 undefined。
 *
 * ## 为什么需要它
 *
 * 工具清单是一轮开始时按当时的连接状态定的。而这一轮里模型完全可能**自己把
 * 工程打开**：`project_manage` 的 `open_project` 会等编辑器连上、并把这一轮的
 * 目标切过去。不重新体检的话，模型手上仍然一个 `ue.*` 都没有，只能请用户
 * 再发一条消息 —— 而盒子该做的全做完了，就差把工具递给它。
 *
 * ## 归属以执行流上那份为准，不是随消息带下来的那份
 *
 * `sessionProject` 是渲染层在**收到消息那一刻**的快照。模型这一轮里调
 * `set_session_project` 换了归属之后它就过期了 —— 继续按它算的话，作用域会一直
 * 停在旧工程：旧工程没开着就永远是 `engineAvailable: false`（模型换完归属还是
 * 一个引擎工具都拿不到），旧工程开着更糟（环境块一直写着旧工程名，而命令已经
 * 发往新工程，提示词还告诉模型环境块比对话可信）。所以每次先问执行流。
 *
 * ## 判重分两层，先便宜的
 *
 * 换工具清单和系统提示词会改掉请求前缀，厂商的 Prompt Cache 要重算一次，
 * 所以只有真的变了才换。但**判重本身也不能贵**：完整的
 * `resolveTargetProject()` 里带一次 `SELECT * FROM projects`（连 `projectData`
 * 那几个大字段一起拉出来），一轮几十步就是几十次全表读，全压在主进程那条
 * 既跑 IPC 又跑编辑器 WebSocket 的事件循环上。
 *
 * 所以先算一个纯内存的粗签名（有没有连接、连着哪些、目标是谁、归属是谁）——
 * 它没变就直接回 undefined，一次库都不读。只有粗签名动了才去做完整解析，
 * 再用细签名确认这次变化确实影响到了模型看得见的东西。
 */
export function createEngineRefresher(
  sessionId: string,
  initial: SessionProjectScope,
  /** 作用域变了就通知一声。宿主拿它把 `run.scope` 更到最新，插话那条路才不会看错工程 */
  onScope?: (scope: SessionProjectScope) => void
): () => EngineFacts | undefined {
  /** 这一轮此刻真正的归属：模型改过就用改过的，没改过才用消息带下来的 */
  // 归属只有一个来源：那张表。以前这里要在「渲染层的戳」和「这一轮改过的值」
  // 之间挑一个，挑错就是工具清单和环境块停在旧工程上
  const currentStamp = (): SessionProjectRef | null | undefined => getSessionBinding(sessionId)

  /** 纯内存的粗签名。读它一次的代价是几个数组访问，不碰数据库 */
  const cheapSignature = (): string => {
    const stamp = currentStamp()
    const connected = (() => {
      try {
        return projectManager
          .getInteractiveProjects()
          .map((project) => project.connectionId)
          .sort()
          .join(',')
      } catch {
        return ''
      }
    })()
    return [
      isUeConnected(),
      connected,
      getTargetConnectionId() ?? '',
      stamp === null ? '(none)' : (stamp?.projectPath ?? stamp?.projectName ?? '')
    ].join('|')
  }

  /*
   * 细签名把**模型看得见的每一样**都算进去。
   *
   * 只看「有没有引擎工具」和「目标是谁」是不够的：对话钉在一个没开着的工程上、
   * 用户中途开了另一个工程时，这两样都没变（还是没工具、还是没目标），
   * 变的是 `outOfScopeProjects` —— 而环境块正是靠它才不会去劝一个明明连着引擎
   * 的人装插件。漏掉它，那句话就一直挂在那儿。
   *
   * **工程路径同理，而且更隐蔽。** 环境块会印出路径，还会在缺路径时专门说一句
   * 「盒子不知道 X 在哪，去问用户，别满盘找工程文件」。老对话的戳只有名字，
   * 模型用 `set_session_project` 给它补上路径之后，名字、连接、越界清单一样都
   * 没变 —— 漏掉路径的话这次刷新会被判成「没变化」，那句「去问用户」就一直
   * 挂在提示词里，问的是一个盒子刚刚记下来的路径。
   */
  const signature = (scope: SessionProjectScope): string =>
    [
      engineToolsAvailable(scope),
      scope.targetConnectionId ?? '',
      scope.connectedProject?.projectName ?? '',
      scope.connectedProject?.projectPath ?? '',
      scope.sessionProject?.name ?? '',
      scope.sessionProject?.path ?? '',
      scope.sessionProject?.engineVersion ?? '',
      scope.sessionProject?.connected ?? '',
      [...(scope.outOfScopeProjects ?? [])].sort().join(',')
    ].join('|')

  let lastCheap = cheapSignature()
  let last = signature(initial)

  return () => {
    const cheap = cheapSignature()
    if (cheap === lastCheap) return undefined
    lastCheap = cheap

    // 这里不用 try/catch：`resolveTargetProject` 自己整段兜住了，回的是
    // 「不指定」那份默认值，抛不出来
    const scope = resolveTargetProject(currentStamp())

    const next = signature(scope)
    if (next === last) return undefined
    last = next

    /*
     * 把新作用域交还给这一轮的运行记录。
     *
     * `run.scope` 是插话那条路唯一的判据：抓闪存时按它决定去问哪个编辑器，
     * 注入前又拿它核对「这张快照是不是这一轮盯着的工程」。它以前只在开跑那一刻
     * 写一次，于是 `open_project` 把这一轮切到新工程之后，用户对着**新**编辑器
     * 选中一个 Actor 插一句话，会被一句「这条插话是在「新工程」上抓的，而正在跑的
     * 这一轮盯着「旧工程」」整条拒掉 —— 用户插不进 agent 刚替他打开的那个工程。
     * 反向更糟：闪存照旧从旧工程抓，抓来的选区被拼进一轮正在写新工程的对话里。
     *
     * **只在新作用域真有工程时才换。** 插话那条路分两次 IPC 读它（先抓闪存、
     * 后核对），中间这一下要是把它换成一个没有工程的作用域（模型刚把归属改到
     * 一个没开着的工程），核对必然失败，而且连拒绝信息里都写不出工程名 ——
     * 用户只会看到一句自相矛盾的话。没工程可换时留着上一份，至少还说得出人话。
     */
    if (scope.connectedProject) onScope?.(scope)

    console.log(`[AgentV3] 会话 ${sessionId} 轮内引擎状态变了：${last}`)
    return {
      ueConnected: engineToolsAvailable(scope),
      project: connectedProjectSummary(scope),
      sessionProject: scope.sessionProject,
      outOfScopeProjects: scope.outOfScopeProjects
    }
  }
}

/**
 * 绑到执行流上的目标：连接 id **加上工程路径**。
 *
 * 路径不是可有可无的补充说明 —— 它是编辑器重启后认回新连接的唯一依据。
 * connectionId 只代表一次连接，编辑器崩一次回来就换一个，旧的那条在断开时
 * 已经被 `deleteProject()` 删了。只绑 id 的话，这一轮剩下的命令会一直发往
 * 那个死 id，而盒子界面上明明写着已连接（见 `core/projectTargetContext.ts`）。
 *
 * `sessionScoped` 是 `project_manage` 打开新工程后能不能把这一轮切过去的闸：
 * 用户给对话盖过工程戳时不许切（那是「项目对项目」要挡的越界），纯对话
 * 则跟着新打开的工程走 —— 否则工具刚把工程启动起来，这一轮剩下的命令还全
 * 发往旧工程，用户得自己去界面上切一次。
 */
/**
 * 冷启动续跑时，用执行记录给归属表播一颗种子。
 *
 * 三态照 `sessionProject` 的定义走：**缺省**（模型从没动过归属）才退回
 * `project` —— 那是上一轮实际打到的工程，续跑照它走比重新按「最近连上的」
 * 猜安全；**`null`** 是模型明确解除过，必须原样传下去，`?? project` 会把
 * 刚解除的归属复活。
 */
export function savedBindingSeed(
  saved: SessionExecutionOptions | undefined
): SessionProjectRef | null | undefined {
  return saved?.sessionProject !== undefined ? saved.sessionProject : saved?.project
}

export function targetRef(
  sessionId: string,
  scope: SessionProjectScope
): {
  connectionId?: string
  projectPath?: string
  sessionId?: string
} {
  return {
    ...(scope.targetConnectionId ? { connectionId: scope.targetConnectionId } : {}),
    ...(scope.connectedProject?.projectPath
      ? { projectPath: scope.connectedProject.projectPath }
      : {}),
    // 归属不往这儿抄第二份 —— 只带 sessionId，要用的时候去 `sessionBinding` 查
    sessionId
  }
}

/**
 * 闪存块 —— 拼在用户这句话前面的那段「你说话时编辑器长什么样」。
 *
 * **主进程从不自己抓快照。** 它只把渲染层在**提交那一刻**抓好的那份拼进去。
 * 抓取必须发生在用户按下发送的瞬间：排队的消息要等上一轮跑完（可能几分钟），
 * 普通消息前面还隔着一次知识库检索，到 `execute` 才抓就已经不是「那一刻」了。
 *
 * 这里只做一件额外的事：核对工程。核不上就不拼，宁可让模型少一份上下文，
 * 也不能让它拿着 A 工程的选区在 B 工程上动手。
 */
export function editorSnapshotBlock(
  snapshot: EditorSnapshot | null | undefined,
  scope: SessionProjectScope,
  sessionId: string
): string {
  if (!snapshot) return ''
  if (!snapshotMatchesScope(snapshot, scope)) {
    console.warn(
      `[AgentV3] 会话 ${sessionId} 的闪存快照来自 ${snapshot.project.projectName || '(未知工程)'}，` +
        `而这一轮的目标是 ${scope.connectedProject?.projectName || '(无)'} —— snapshot-scope-mismatch，不拼块`
    )
    return ''
  }

  const block = formatEditorSnapshotBlock(snapshot)
  /*
   * 成功也打一行 —— 这是**唯一**能从外面看出「闪存到底进没进去」的地方。
   *
   * 闪存本身在界面上完全不显示，模型又不会自报它看到了什么。没有这一行的话，
   * 验收和排查只能靠模型的回答反推「它大概是看见了吧」，那是猜。
   *
   * 只打摘要不打全文：块里带着用户的资产路径和节点名，几十行一条消息，
   * 刷屏之外还等于把工程内容抄进日志文件。要看全文去翻 transcript 的 JSONL。
   */
  const focus = snapshot.focus
  console.log(
    `[AgentV3] 会话 ${sessionId} 带上闪存：工程=${snapshot.project.projectName || '(未知)'} ` +
      `抓于=${snapshot.capturedAt} ` +
      `场景=${focus.editedScene?.name ?? '-'} ` +
      `节点=${focus.selectedNodeCount ?? 0} ` +
      `文件=${focus.fileSystem?.selectedFileCount ?? 0} 块长=${block.length}`
  )
  return block
}

/**
 * 工具实际会操作的那个工程的摘要，进系统提示词的 `<environment>` 块。
 *
 * 以前提示词只在**没连引擎**时说一句话，连上了反而什么都不告诉模型 ——
 * 它不知道现在开的是哪个工程、什么引擎版本，只能靠工具一轮轮去问。
 *
 * 只取 projectManager 内存里现成的三样。当前关卡、Nanite/Lumen 开关、
 * 插件列表这些要发 RPC，大部分对话用不上，让模型需要时自己调
 * `editor_get_project_info` 更划算。
 */
function connectedProjectSummary(
  scope: SessionProjectScope
): { name: string; engineVersion?: string; path?: string } | undefined {
  const project = scope.connectedProject
  if (!project) return undefined
  return {
    name: project.projectName,
    ...(project.engineVersion ? { engineVersion: project.engineVersion } : {}),
    ...(project.projectPath ? { path: project.projectPath } : {})
  }
}

/**
 * 展开进 SessionContext 字面量。没有工程时展开成空，不塞一个 undefined 进去。
 *
 * 两个字段分开给：`project` 是工具够得着的那个（连着的），`sessionProject` 是
 * 这条对话挂在哪个工程下的。两者可能不是同一个，见 `core/sessionScope.ts`。
 */
export function withProject(scope: SessionProjectScope): {
  project?: { name: string; engineVersion?: string; path?: string }
  sessionProject?: SessionProjectScope['sessionProject']
  outOfScopeProjects?: string[]
} {
  const project = connectedProjectSummary(scope)
  return {
    ...(project ? { project } : {}),
    ...(scope.sessionProject ? { sessionProject: scope.sessionProject } : {}),
    ...(scope.outOfScopeProjects?.length ? { outOfScopeProjects: scope.outOfScopeProjects } : {})
  }
}

/**
 * 这一轮到底给不给引擎工具。
 *
 * 两个条件都要：机器上真有连接（`isUeConnected`，看的是 WebSocket 连接数），
 * 且这条对话的工程就是连着的那个（`engineAvailable`）。后者是「项目对项目」的
 * 落点 —— 对话挂在 test222 下、开着的却是别的工程时，这里返回 false，
 * ue.* 工具整个不注册，模型想越界也没有手。
 */
export function engineToolsAvailable(scope: SessionProjectScope): boolean {
  return isUeConnected() && scope.engineAvailable
}

/**
 * 这一轮的运行时信封。
 *
 * 每条用户消息带一份，写进 transcript 之后就再也不动 —— 模型据此分辨
 * 「哪条状态是现在的」。修的是那条隔夜 `not_running` 被当成当前状态的 bug，
 * 完整来龙去脉见 `agent-v3/core/runtimeEnvelope.ts` 的文件头。
 *
 * `engineLink` 是**一个字段三个状态**，不是两个布尔。以前是
 * `connectedAtRunStart` + `engineToolsAvailable`，真正有意义的是它们的组合 ——
 * (false, true) 才表示「用户连着，只是没连这条对话的工程」。模型得先做一次合取
 * 推导，于是提示词里要写一句话教它怎么推。三个状态直接说出来就没有那句话了。
 */
export function buildRuntimeEnvelope(scope: SessionProjectScope, scopeId: string): RuntimeEnvelope {
  const target = connectedProjectSummary(scope)

  return {
    runtimeScopeId: scopeId,
    observedAt: formatLocalNow(),
    engineLink: engineToolsAvailable(scope)
      ? 'target'
      : // 连着、但不是这条对话的工程。和「一个都没连」分开说，否则模型会去劝
        // 一个明明连着引擎的人装插件
        isUeConnected()
        ? 'other_project'
        : 'none',
    // `path` → `path_on_record`：信封里那个键名自己带着「这是登记值，不是刚查过」
    ...(target
      ? {
          targetProject: {
            name: target.name,
            ...(target.engineVersion ? { engineVersion: target.engineVersion } : {}),
            ...(target.path ? { pathOnRecord: target.path } : {})
          }
        }
      : {}),
    ...(scope.sessionProject
      ? {
          sessionProject: {
            name: scope.sessionProject.name,
            ...(scope.sessionProject.engineVersion
              ? { engineVersion: scope.sessionProject.engineVersion }
              : {}),
            ...(scope.sessionProject.path ? { pathOnRecord: scope.sessionProject.path } : {})
          }
        }
      : {}),
    ...(scope.outOfScopeProjects?.length ? { outOfScopeProjects: scope.outOfScopeProjects } : {})
  }
}

/**
 * 这台机器上有没有「用户视角的」编辑器连接。
 *
 * 底数还是 WebSocket 连接数，而不是 projectManager 的工程数 —— 插件连上到
 * 发出 project.info 之间有几秒空窗，那几秒里连接是真的、工程信息还没到，
 * 按连接数算才不会把它误判成没连。
 *
 * 但要减掉**已经认出来**的无头连接：commandlet、`-unattended`、`-nullrhi`
 * 那些跑批进程也走同一个端口连进来（见 `services/project/types.ts` 的
 * `interactive`）。真机上就栽在这里：用户把编辑器关了，一个跑完没退的验证
 * 进程还占着连接，模型照着连接数对用户说「现在连着 MetaHumanDoubaoFullDuplex」，
 * 而那个工程用户十分钟前就关了。
 *
 * 没认出来的（还在空窗期的）仍然算连着，所以这个减法只会让判断更准，
 * 不会把真编辑器判掉。
 */
function isUeConnected(): boolean {
  try {
    const sockets = serviceManager.getWebSocketService().getConnectionCount()
    return sockets - projectManager.getNonInteractiveProjects().length > 0
  } catch {
    // 服务还没起来时按未连接处理，而不是让整个请求失败
    return false
  }
}
