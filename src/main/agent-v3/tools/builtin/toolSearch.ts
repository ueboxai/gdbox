/**
 * Beta 工具搜索：技能带组为主，搜索兜底。已加载定义按顺序保留，不做容量淘汰。
 * 不修改任何原始说明/schema/execute，不代理执行；审批和并发仍由原工具负责。
 * 预算按 UTF-8 字节约束，避免中文统一除以字符比例导致的系统性低估。
 */
import { z } from 'zod'
import type {
  AfterToolCallContext,
  AgentEvent,
  AgentMessage,
  AgentToolResult,
  BeforeToolCallContext
} from '@earendil-works/pi-agent-core'
import { validateToolArguments } from '@earendil-works/pi-ai'
import {
  defineTool,
  effectiveRisk,
  toToolSchema,
  type ToolOutcome,
  type UnrealAgentTool
} from '../defineTool'
import { BROWSER_TOOL_NAMES } from '../toolNames'

export const TOOL_SEARCH_NAME = 'search_tools'
/** 固定清单模式下转调其余工具的入口。见 `createToolSearch` 的 `fixed` */
export const CALL_TOOL_NAME = 'call_tool'
/*
 * 加载区不设容量上限：已加载 + 常驻永远是全库的子集，最坏情况恰好等于全量注入
 * （也就是关掉 Beta 的现状），一道会让任务失败的闸防不住任何事。
 */

/**
 * 单个常驻的工具。仅在原权限过滤后仍可用时常驻。
 *
 * 读写文件、搜索、验证这几类每一轮都可能用到；折进搜索的话，模型每次都要先
 * 多走一轮才能干最基本的活。
 */
export const RESIDENT_TOOL_NAMES = [
  'load_skill',
  'read_skill_resource',
  'project_list',
  'read_local_file',
  'list_local_dir',
  'grep_local_files',
  'find_local_files',
  'write_local_file',
  'edit_local_file',
  'web_search',
  'web_read',
  'run_shell_command',
  'search_assets',
  'library_overview',
  'task',
  'godot_check',
  'godot_run',
  'godot_screenshot',
  'editor_scene_tree'
] as const

const CORE_NAMES = new Set<string>([
  ...RESIDENT_TOOL_NAMES,
  // 宿主交互能力按文档 §5.6 常驻；对话归属沿用首版 Beta 的常驻行为。
  'ask_user',
  'voice_report',
  'set_session_project',
  'update_plan',
  'wrap_up',
  ...BROWSER_TOOL_NAMES
])

/**
 * 整组常驻的工具组。
 *
 * `godot`（检查、试玩、截图）几乎每一轮改动都要用来验证，`godot.editor` 是
 * 「用户正开着什么」的入口；两组都小。生成资源（`godot.asset`）说明长、
 * 只在要素材时用，留在折叠区由技能或 `search_tools` 加载。
 */
export const RESIDENT_TOOL_GROUPS = new Set<string>(['local', 'godot', 'godot.editor'])

/**
 * 用户在设置页里**改不动**的那几个。
 *
 * 它们是这套机制本身的一部分：`load_skill` / `read_skill_resource` / `search_tools`
 * 是唯一的加载入口，把它们挪出常驻区就没人能再加载任何工具；`ask_user` 是模型
 * 卡住时唯一能问人的通道；`task` 是派生子任务的入口。这几个被关掉的失败方式是
 * 「助手整个不动了，而设置页上看不出为什么」—— 不给这个开关。
 * 外加 `BASIC_TOOL_NAMES` 那七个基本功工具。
 */
/**
 * 基本功工具：读写本机文件、查找、跑命令。两种模式下都在清单里，设置页列出来但锁在打开位置。
 *
 * 2026-12-02 加。用户反馈：工具搜索模式下把 `run_shell_command` 关成按需加载之后，
 * 助手说找不到这个工具。这几个是做任何事都要用的底座，模型默认它们在手边，
 * 不会为了「跑条命令」先去搜一次；Claude Code 的延迟工具也是这样分的
 * （Bash / Read / Edit / Grep 常驻，其余按需）。七个定义的体积由
 * `toolSearchCatalog.test.ts` 的常驻字节门禁盯着。
 *
 * 只读 / Ask 对话里写文件和命令行照样不给：`applyFinalToolPolicy` 先按风险滤过，
 * 常驻只在滤剩下的池子里生效。
 */
export const BASIC_TOOL_NAMES = new Set<string>([
  'read_local_file',
  'list_local_dir',
  'find_local_files',
  'grep_local_files',
  'write_local_file',
  'edit_local_file',
  'run_shell_command'
])

export const ALWAYS_RESIDENT_TOOL_NAMES = new Set<string>([
  ...BASIC_TOOL_NAMES,
  'load_skill',
  'read_skill_resource',
  'search_tools',
  'ask_user',
  'task',
  // 工作室模式（`/team`）的四个。只有那种会话里才有它们，有就必须看得见 ——
  // 折进搜索的话，制作人得先搜到「招人」才能开始组队
  'team_hire',
  'team_dismiss',
  'team_send',
  'team_board',
  'team_deliver',
  'team_message',
  'team_snapshot',
  'team_status',
  // 项目经理模式（`/pm`）的三个，同上：只有那种会话里才有
  'pm_brief',
  'pm_report',
  'pm_ask'
])

/** 没人动过设置时，这个工具是不是常驻。设置页拿它当每一条的默认值 */
export function isDefaultResidentTool(tool: GroupedTool): boolean {
  return (
    CORE_NAMES.has(tool.name) ||
    BASIC_TOOL_NAMES.has(tool.name) ||
    RESIDENT_TOOL_GROUPS.has(toolSearchGroup(tool))
  )
}

/**
 * 只用于检索，不替代工具原文。键是**工具组**（`toolSearchGroup`）。
 * 查不到会按 `a.b.c → a.b → a` 逐段回退，所以子组不写也能继承父段。
 *
 * 表里缺一行的后果是无声的：那一组的中文查询只能指望描述里刚好有字面词。
 * `toolSearchCatalog.test.ts` 有一条门禁钉住「每个在用的组都回退得到一行」。
 */
const DOMAIN_TERMS: Record<string, string> = {
  godot:
    '检查 报错 运行 试玩 截图 场景 脚本 验证 check error run play test screenshot scene script verify',
  'godot.editor':
    '编辑器 选中 场景树 节点 打开场景 运行游戏 停止 保存 editor selection scene tree node open play stop save',
  'godot.asset':
    '生成 精灵 帧动画 序列帧 绿幕 抠图 特效 瓦片 地图块 音效 音乐 循环 配音 语音 音色 角色声音 听 声音 参数化 建模 模型 零件 道具 门 格栅 倒角 开孔 sprite animation spritesheet green screen vfx tileset tile sfx sound music loop voice audio parametric 3d model mesh hard surface',
  'godot.publish':
    '发布 试玩 公开 链接 分享 网页版 发给朋友 上线 publish share link web build playtest online',
  'godot.style': '美术风格 画风 调色板 像素 风格 art style palette pixel',
  'core.result':
    '存档 大结果 目录 编号 查行 筛选 翻页 完整的行 archived ref result query rows filter page',
  box: '盒子 对话记录 会话 状态 导入 卡住 续传 技能 开关 备份 套餐 订阅 Box Plan box session status import skill backup plan subscription',
  asset: '盒子素材库 保管库 标签 文件夹 asset library vault tag folder',
  project: '工程 项目 分组 置顶 整理 project organize group pin',
  aigc: '生成 图片 视频 三维 音效 声音 generate image video 3d sound effect sfx',
  'video.production':
    '剪辑 成片 字幕 配音 台词 对白 语音合成 配乐 时间线 video edit subtitle voiceover tts speech render',
  note: '笔记 记事 待办 摘录 note todo memo',
  notebook: '知识库 笔记本 wiki 文档库 notebook knowledge wiki',
  browser: '浏览器 网页 点击 输入 browser webpage click',
  computer:
    '操作电脑 桌面程序 其他软件 导出版 打包版 试玩 启动器 安装器 窗口 computer desktop app launcher installer',
  'computer.input': '双击 右键 按键 快捷键 拖拽 单步 hotkey drag',
  local: '本机 文件 目录 搜索 读写 local file directory search read write',
  'local.shell': '命令行 终端 脚本 执行 shell terminal command run',
  mcp: 'mcp 接入 连接 服务 第三方 集成 插件 server connect integration',
  host: '宿主 提问 播报 会话 host ask report session',
  core: '技能 加载 搜索 子任务 skill load search task',
  web: '联网 搜索 网页 文档 web search read documentation'
}

/**
 * 这个组的领域词。查不到就按 `.` 逐段往上回退，都没有返回空串。
 *
 * 回退而不是「每个子组抄一遍父段」：子组是为了**加载粒度**切的，它们在语义上
 * 仍然属于同一摊，抄一遍只会多三份要同步的文本。
 */
export function groupDomainTerms(group: string): string {
  /*
   * 第三方 MCP 的组（`mcp.<server>`）不往上找：`mcp` 那条说的是「接 MCP 这件事」
   * （接入、连接、插件、server…），摊给每个第三方组的话，搜「启用插件」会把它们全捞上来，
   * 目录里它们的名字也被这串通用词顶掉、看不出是哪台 server
   */
  if (group.startsWith('mcp.')) return ''
  let key = group
  for (;;) {
    // `Object.hasOwn` 的理由同 `toolSearchGroup`：命名空间叫 `constructor`
    // 的话，直接下标会返回原型链上的函数而不是这张表里的字符串
    if (Object.hasOwn(DOMAIN_TERMS, key)) return DOMAIN_TERMS[key]
    const cut = key.lastIndexOf('.')
    if (cut < 0) return ''
    key = key.slice(0, cut)
  }
}

export function toolDefinitionBytes(tool: UnrealAgentTool<never>): number {
  return Buffer.byteLength(
    JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }),
    'utf8'
  )
}

function terms(text: string): string[] {
  const result: string[] = []
  for (const match of text.toLowerCase().matchAll(/[a-z0-9]+|[\u3400-\u9fff]+/g)) {
    const word = match[0]
    if (/^[a-z0-9]/.test(word)) result.push(word)
    else {
      for (let i = 0; i < word.length; i++) {
        result.push(word[i])
        if (i + 1 < word.length) result.push(word.slice(i, i + 2))
      }
    }
  }
  return result
}

interface Entry {
  tool: UnrealAgentTool<never>
  /** 加载粒度。算一次存下来 —— 打分、去重、分页每一步都要用 */
  group: string
  bytes: number
  /** 正文字段：说明全文 + 参数表 */
  frequencies: Map<string, number>
  length: number
  /** 标题字段：工具名 + 组 + 领域词 + 说明的第一句。见 `rank` */
  head: Map<string, number>
  headLength: number
}

function termCounts(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1)
  return counts
}

function indexTool(tool: UnrealAgentTool<never>): Entry {
  const group = toolSearchGroup(tool)
  const head = terms(
    [tool.name, group, groupDomainTerms(group), tool.description.split(/\n|。/)[0]].join(' ')
  )
  const own = tool.unrealBox?.searchText
  const body = terms(own ?? [tool.description, JSON.stringify(tool.parameters)].join(' '))
  return {
    tool,
    group,
    bytes: toolDefinitionBytes(tool),
    frequencies: termCounts(body),
    length: body.length,
    head: termCounts(head),
    headLength: head.length
  }
}

/** 分组只看名字和命名空间，不必造一个完整工具 */
export interface GroupedTool {
  name: string
  unrealBox: { namespace: string }
}

/**
 * 按**组**翻页：`ranked` 是排好序的工具，取第 `offset` 个组开始的 `limit` 个组，
 * 每组回最多 `PREVIEW_PER_GROUP` 个成员当预览。
 *
 * 组的先后按它第一次出现的名次 —— `ranked` 已经排好，所以这就是组内最高分的名次。
 * 一并返回组总数：调用方要拿它算 `nextOffset`，而这里已经分好组了，
 * 让外面再 `new Set(...)` 数一遍是白跑一趟。
 */
function pickGroups(
  ranked: Entry[],
  offset: number,
  limit: number
): { selected: Entry[]; groupCount: number } {
  const order: string[] = []
  const members = new Map<string, Entry[]>()
  for (const entry of ranked) {
    const bucket = members.get(entry.group)
    if (bucket) bucket.push(entry)
    else {
      members.set(entry.group, [entry])
      order.push(entry.group)
    }
  }
  return {
    selected: order
      .slice(offset, offset + limit)
      .flatMap((group) => members.get(group)!.slice(0, PREVIEW_PER_GROUP)),
    groupCount: order.length
  }
}

interface Hit {
  entry: Entry
  score: number
}

/**
 * 排序，只留得分大于 0 的。IDF 在传进来的 `pool` 里算。
 *
 * 两个字段各算一份 BM25 再相加：标题（工具名、组、领域词、说明第一句）和正文
 * （说明全文、参数表）。2026-12-02 之前是把所有文字倒进一个袋子里，工具名重复四遍充当
 * 加权。那样长说明里顺带提到的字和工具名里的字是同一个分量：「查看当前关卡名」
 * 213 个工具都有分，`ue_get_current_level` 排第 10；「重启编辑器」`ue_restart_editor`
 * 排第 7。标题字段短，命中它说明这个工具就是干这个的。
 *
 * 用真实会话里的 54 条查询回放（`toolSearchRealQueries.test.ts`）：要的工具定义直接
 * 给到的比例 72.8% → 80.3%。两个字段权重相同，没有调过 —— 样本只有几十条，调出来的
 * 小数是噪声。
 *
 * 整句恰好是一个工具名时给它一个压倒性的分：那是点名，不是检索。
 */
function rank(pool: Entry[], query: string): Hit[] {
  const queryTerms = [...new Set(terms(query))]
  if (!queryTerms.length) return []
  const size = pool.length || 1
  const field = (
    counts: (entry: Entry) => Map<string, number>,
    length: (entry: Entry) => number
  ): ((entry: Entry) => number) => {
    const average = pool.reduce((sum, entry) => sum + length(entry), 0) / size || 1
    const documents = new Map(
      queryTerms.map((term) => [term, pool.filter((entry) => counts(entry).has(term)).length])
    )
    return (entry) => {
      let score = 0
      for (const term of queryTerms) {
        const tf = counts(entry).get(term) ?? 0
        if (!tf) continue
        const df = documents.get(term) ?? 0
        const idf = Math.log(1 + (pool.length - df + 0.5) / (df + 0.5))
        const weight = /^[\u3400-\u9fff]$/.test(term) ? 0.25 : 1
        score +=
          (weight * idf * (tf * 2.2)) / (tf + 1.2 * (0.25 + (0.75 * length(entry)) / average))
      }
      return score
    }
  }
  const head = field(
    (entry) => entry.head,
    (entry) => entry.headLength
  )
  const body = field(
    (entry) => entry.frequencies,
    (entry) => entry.length
  )
  const exact = query.trim().toLowerCase()
  return pool
    .map((entry) => ({
      entry,
      score: (entry.tool.name.toLowerCase() === exact ? 10000 : 0) + head(entry) + body(entry)
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.entry.tool.name.localeCompare(b.entry.tool.name))
}

/** 一个猜错的工具名回几个相近的真名 */
const SUGGESTIONS_PER_NAME = 3

/**
 * 能力目录：每个工具组有哪些工具。不加载任何东西。
 *
 * 默认一次给全，带工具名。原先一页 5 条、只有组名和个数：真实会话里模型空参数连翻
 * 5 页（2026-09-16、11-07 各一次），翻完还是不知道组里有什么，只能再猜名字。
 * 全量约两百个名字，比一次检索回的定义小得多。
 *
 * `under` 只列这个前缀下面的组，给 `namespace: 'ue'` 这种父目录用。
 */
function directoryListing(
  allowed: Entry[],
  offset: number,
  limit: number | undefined,
  under?: string
): {
  directories: { namespace: string; capabilities: string; tools: string[] }[]
  nextOffset: number | null
  hint: string
} {
  const groups = new Map<string, string[]>()
  for (const entry of allowed) {
    if (under && !entry.group.startsWith(`${under}.`)) continue
    const bucket = groups.get(entry.group)
    if (bucket) bucket.push(entry.tool.name)
    else groups.set(entry.group, [entry.tool.name])
  }
  const directories = [...groups].sort(([a], [b]) => a.localeCompare(b))
  const page = limit ?? directories.length
  return {
    directories: directories.slice(offset, offset + page).map(([id, tools]) => ({
      namespace: id,
      capabilities: groupDomainTerms(id) || id,
      tools: tools.sort()
    })),
    nextOffset: offset + page < directories.length ? offset + page : null,
    hint: '用 names 点名其中的工具，或用 query 搜索。'
  }
}

/**
 * 截图和聚焦跟随场景操作，不单独制造一次发现往返。其余按领域/服务器聚合。
 *
 * `Object.hasOwn` 不是洁癖：工具名只受 `registry.ts` 的 `VALID_TOOL_NAME`
 * （`^[a-zA-Z0-9_-]{1,64}$`）约束，`toString` / `constructor` / `valueOf` 全是合法名字。
 * 直接下标会拿到 `Object.prototype` 上的**函数**，而它不是 nullish，`??` 兜不住 ——
 * 那个函数会一路流进 `entry.group`、Map 的键、`loadedGroups` 的 JSON，
 * 以及落盘的 `details.toolSearch` 恢复路径。
 */
export function toolSearchGroup(tool: GroupedTool): string {
  // 查存档的大结果。命名空间留在 core（设置页分类不变），但不能跟着 core 组一起加载：
  // 它由第一次存档自动带上（见 `core/resultArchive.ts`），不是搜出来的
  if (tool.name === 'result_query') return 'core.result'
  return tool.unrealBox.namespace
}

interface LoadDetails {
  /** 实际加载顺序的快照；用来跨用户轮次/重启恢复，仍须重新过权限和预算。 */
  loadedToolNames: string[]
  loadedGroups: string[]
}

interface LoadResult {
  addedToolNames: string[]
  details: LoadDetails
  loaded: Entry[]
  hint: string
}

/**
 * 一组在结果里预览几个成员。
 *
 * 整组都加载了，但把二十条说明原样倒回去是白烧上下文；而只回一条又看不出
 * 这组到底拿到了什么。回分数最高的几条 + `addedToolNames` 的完整名单。
 */
const PREVIEW_PER_GROUP = 5

/**
 * 组分数低于头名这个比例就不带上。
 *
 * 为什么要有这道线：`limit` 是上限不是配额，没有它就**每次都凑满**，
 * 而每多加载一组就多作废一次 prompt cache（约 1.25×P₀，见 `RESIDENT_TOOL_GROUPS`
 * 的算式）。凑一个不相关的组进来，代价比少搜一次大得多。
 *
 * 0.35 是拍的，还没有用评测集校准过 —— 现在也没有评测集可用。等那 223 条
 * (query, 组集合) 的标注落地之后，这个数应该按组级 recall 调，别凭手感改。
 */
const GROUP_SCORE_FLOOR = 0.35

/** `query` 一页最多加载几个**工具组**。每多一组就多作废一次 prompt cache，所以小 */
const GROUP_PAGE = 3

/**
 * 固定清单模式下，`query` 一页贴几份完整定义、后面再跟几个只有名字和一句话的候选。
 *
 * 2026-12-02 之前按组回：头三个组、每组五份定义。真实会话的 54 条查询回放下来，
 * 一次返回平均 32 KB，要的工具却常排在组内第六名之后，定义直接给到的只有 72.8%。
 * 固定清单本来就不加载组，按组挑没有意义。改成按工具排名：前 5 个给定义，接着 20 个
 * 给名字 —— 定义直接给到 80.3%，连候选算上 93.7%，一次返回 19 KB。
 * 定义份数试过 8（83%，25 KB）：多 3 个点换 6 KB，不值；模型要更多可以传 `limit`。
 */
const FIXED_DEFINITIONS = 5
const FIXED_RELATED = 20

const searchInput = z.object({
  query: z.string().trim().max(500).optional().describe('任务或能力，用中英文均可；精确工具名也可'),
  names: z
    .array(z.string().trim().min(1))
    .max(16)
    .optional()
    .describe('按已知工具名精确定位。全部命中并加载所属工具组，不受 limit 限制'),
  namespace: z
    .string()
    .trim()
    .optional()
    .describe('限定目录，也接受父目录名。空参数查询列出全部目录；目录下按工具分页'),
  offset: z.number().int().min(0).max(100000).default(0).describe('下一页从返回的 nextOffset 继续'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(8)
    .optional()
    .describe('query 一页的上限：加载模式是工具组数（默认 3），固定清单是定义份数（默认 5）')
})

export const TOOL_SEARCH_RULES = `
<tool_search_beta>
Common tools and host interaction tools are already loaded. For a task matching a skill, call load_skill first: it loads both the instructions and the authorized tool groups referenced there. read_skill_resource also loads groups referenced in that resource. Use those tools directly on the next response; no separate search is needed for successfully loaded groups.
search_tools is the fallback when no skill matches or a needed group is still absent. Use an already loaded tool directly when it fits; search before deciding a capability is unavailable or writing a shell/Python workaround.
Search with a short task description; use names for exact tool names from skills/history. An empty call lists every capability directory with its tool names; namespace browses one directory without relying on ranking. Try another query or browse a directory if the first search misses.
Tool names appearing in system instructions, skills or earlier messages describe workflows, not initial availability: your current list is the only authority on what you can call right now. Tools inside groups are absent until loaded. Load the matching skill or search by name. Never call a tool absent from the current list, including in the same batch as its loader.
Loading adds original complete tool groups for the NEXT response. Definitions remain loaded across this conversation, restored from its surviving history, subject to current permissions and engine connectivity.
Loaded groups are never evicted, and there is no cap on how many you may load: a cross-domain task should simply load every group it needs. All normal permissions, validation and execution rules still apply.
</tool_search_beta>`

/**
 * 固定清单模式的规则。和上面那份的区别只有一件事：工具不「加载」进清单，
 * 定义随结果回来，经 `call_tool` 调用。
 */
export const TOOL_SEARCH_FIXED_RULES = `
<tool_search_beta>
Your tool list stays the same for the whole conversation. Every capability not in it (web, browser and every engine tool) is reached through call_tool.
For a task matching a skill, call load_skill first: its result ends with the full definitions (name, description, JSON schema of the arguments) of the tools the skill uses. read_skill_resource does the same for tools named in that resource. search_tools is the fallback: it returns full definitions of the best matching tools plus a related list naming further candidates, and names returns exact definitions for tool names seen in related, skills or earlier messages. Search before deciding a capability is unavailable or writing a shell/Python workaround.
To use one of those tools, call call_tool with {"name": "<tool name>", "arguments": {...}} following its schema. A definition that appeared earlier in this conversation stays valid; you do not need to fetch it again. Tool names appearing in system instructions, skills or earlier messages are called the same way.
Permissions, approval, validation and execution are exactly the same as calling the tool directly. When the arguments do not match, the error returns the tool's schema so you can fix them.
</tool_search_beta>`

export function toolSearchRules(fixed: boolean): string {
  return fixed ? TOOL_SEARCH_FIXED_RULES : TOOL_SEARCH_RULES
}

/** 发给模型的一条完整工具定义，和放在请求顶层 tools 里的那份内容相同 */
interface ToolDefinition {
  name: string
  description: string
  parameters: unknown
}

function definitionOf(tool: UnrealAgentTool<never>): ToolDefinition {
  return { name: tool.name, description: tool.description, parameters: tool.parameters }
}

const callToolInput = z.object({
  name: z.string().trim().min(1).describe('要调用的工具名，取自技能、search_tools 或之前的消息'),
  arguments: z
    .record(z.string(), z.unknown())
    .default({})
    .describe('按该工具定义里的参数 schema 填写')
})

type CallResolution =
  | { ok: true; tool: UnrealAgentTool<never>; args: unknown; rawArguments: unknown }
  | { ok: false; error: string }

export function createToolSearch(
  catalog: UnrealAgentTool<never>[],
  available: () => UnrealAgentTool<never>[],
  /**
   * 用户在设置页里把哪些工具改成了常驻 / 搜索加载。只存差量，见
   * `appSettingsManager` 的 `agentResidentTools`：没写的按内置清单走，
   * 所以以后调整内置常驻清单，没点过开关的用户会自动跟上。
   */
  residentOverrides: Record<string, boolean> = {},
  options: {
    /**
     * 固定清单：请求顶层的工具清单整场对话不变，搜到 / 技能点名的工具只回定义，
     * 经 `call_tool` 转调。
     *
     * 为的是 prompt cache。加载模式每加载一组就换掉请求开头的 tools，前缀整段重写
     * （约 1.25×P₀）；上下文到了几十万 token 时，一次加载的钱够常驻全部工具跑几百个请求。
     * 固定清单下新定义落在对话末尾（工具结果里），前缀永远不动。
     */
    fixed?: boolean
  } = {}
): {
  tool: UnrealAgentTool<never>
  /** 固定清单模式才有 */
  callTool?: UnrealAgentTool<never>
  getTools: () => UnrealAgentTool<never>[]
  loadFromSkill: (content: string) => ToolOutcome<LoadDetails>
  restore: (messages: AgentMessage[]) => void
  /**
   * 把一次 `call_tool` 还原成对真实工具的调用，给 before / after 钩子用：审批、熔断、
   * 存档、经验都按真实工具名和参数走。不是 `call_tool` 原样返回；参数不对返回错误。
   */
  unwrap: <T extends BeforeToolCallContext | AfterToolCallContext>(
    hookCtx: T
  ) => { ok: true; ctx: T } | { ok: false; error: string }
  /**
   * 把 `call_tool` 的工具执行事件换成真实工具名和参数，别的事件原样返回。
   * 界面卡片、目标模式、子任务写操作台账都按事件里的工具名认活，看到 `call_tool` 就认不出来
   */
  unwrapEvent: (event: AgentEvent) => AgentEvent
} {
  const fixed = options.fixed === true
  const entries = catalog.map(indexTool)
  const byName = new Map(entries.map((entry) => [entry.tool.name, entry]))
  const active = new Map<string, Entry>()

  /**
   * 这个工具此刻在不在常驻区。常驻的不进搜索加载区，也不占检索名额。
   *
   * 用 `entry.group` 而不是转手 `isDefaultResidentTool(entry.tool)` —— 后者会再算一遍
   * `toolSearchGroup`，而 `Entry.group` 正是为了「算一次存下来」才存的。`getTools()`
   * 每轮对每个工具调一次这里，`load()` 每组调两遍，白算之外还让同一个事实有了两条
   * 来路。`isDefaultResidentTool` 留给设置页 —— 那条路径手上只有工具，没有 Entry。
   */
  const isResident = (entry: Entry): boolean =>
    ALWAYS_RESIDENT_TOOL_NAMES.has(entry.tool.name) ||
    // 固定清单下大结果存档时没法再「顺手加载」`result_query`，它从一开始就在
    (fixed && entry.tool.name === 'result_query')
      ? true
      : (residentOverrides[entry.tool.name] ??
        (CORE_NAMES.has(entry.tool.name) || RESIDENT_TOOL_GROUPS.has(entry.group)))

  /**
   * 固定清单模式下，这一轮已经把定义发过一次的工具。再命中只回名字，不重复贴定义。
   * agent 每条用户消息重建一次，所以跨轮会再发一遍 —— 上一轮的定义可能已被压进摘要。
   */
  const described = new Set<string>()
  const describe = (selected: Entry[]): { definitions: ToolDefinition[]; seen: string[] } => {
    const definitions: ToolDefinition[] = []
    const seen: string[] = []
    for (const entry of new Set(selected)) {
      if (isResident(entry)) continue
      if (described.has(entry.tool.name)) seen.push(entry.tool.name)
      else {
        described.add(entry.tool.name)
        definitions.push(definitionOf(entry.tool))
      }
    }
    return { definitions, seen }
  }

  const allowedEntries = (): Entry[] =>
    available().flatMap((tool) => {
      const entry = byName.get(tool.name)
      return entry ? [entry] : []
    })

  const load = (selected: Entry[], allowed: Entry[]): LoadResult => {
    if (fixed) {
      // 不进 `active`：清单不变。`loaded` 仍按「这些你现在用得上」回给模型
      return {
        addedToolNames: [],
        details: { loadedToolNames: [], loadedGroups: [] },
        loaded: selected,
        hint: '定义见 definitions，用 call_tool 调用；seen 里的定义在本轮前文已给过。'
      }
    }
    const groups = [...new Set(selected.filter((entry) => !isResident(entry)).map((e) => e.group))]
    const added: Entry[] = []
    for (const group of groups) {
      const additions = allowed
        .filter(
          (entry) => !isResident(entry) && !active.has(entry.tool.name) && entry.group === group
        )
        .sort((a, b) => a.tool.name.localeCompare(b.tool.name))
      for (const entry of additions) active.set(entry.tool.name, entry)
      added.push(...additions)
    }
    const details: LoadDetails = {
      loadedToolNames: [...active.keys()],
      loadedGroups: [...new Set([...active.values()].map((entry) => entry.group))]
    }
    const loaded = selected.filter((entry) => isResident(entry) || active.has(entry.tool.name))
    return {
      addedToolNames: added.map((entry) => entry.tool.name),
      details,
      loaded,
      hint: '完整工具组已就绪，下一次模型响应直接调用，无需再次搜索。'
    }
  }

  const tool = defineTool({
    name: TOOL_SEARCH_NAME,
    namespace: 'core',
    risk: 'safe',
    concurrency: 'sequential',
    description: fixed
      ? '技能未覆盖时查找工具，返回完整定义，用 call_tool 调用。优先 load_skill，它会同时给出正文用到的工具定义。Godot、盒子素材库、生成工具和第三方 MCP 都可检索。' +
        'query 返回最相关的几个工具的完整定义，related 是排在后面的候选名字，要用时用 names 取定义；' +
        'query 里可以直接写工具名，中文任务带上英文关键词更准。' +
        'names 按工具名取定义，列几个给几个，名字不对会回最接近的真名；空参数列出全部目录和工具名。' +
        '首次没找到不等于没有能力，可改词、浏览目录再找。执行权限不变。'
      : '技能未覆盖时发现并加载工具组。优先 load_skill，它会同时加载正文涉及的领域工具组。Godot、盒子素材库、生成工具和第三方 MCP 都可检索。' +
        'query 一次可加载多个相关工具组的完整定义（默认最多 3 组），跨领域任务写一句完整的任务描述即可，不必一组搜一次；' +
        'query 里可以直接写工具名，中文任务带上英文关键词更准。' +
        'names 精确定位，列几个就全加载，名字不对会回最接近的真名；空参数列出全部目录和工具名。' +
        '首次没找到不等于没有能力，可改词、浏览目录再找。返回后下一轮才能调用新工具，执行权限不变。',
    input: searchInput,
    execute: async ({ query, names, namespace, offset, limit }) => {
      const allowed = allowedEntries()
      if (!query && !names?.length && !namespace) {
        return { text: JSON.stringify(directoryListing(allowed, offset, limit)) }
      }

      /*
       * 目录名就是组名，父目录（`godot`）也认 —— 模型可能只想说「Godot 那一摊」。
       *
       * 认的是**真实存在的命名空间**，不是任意字符串前缀。`startsWith` 会让
       * `namespace: 'go'` 一口咬住全部 Godot 工具：那条路径没有打分，按名字排完
       * `slice(0, limit)` 取到的是字母序最靠前的几个，于是**整组整组地**加载
       * 模型压根没要的东西 —— 一次三份前缀重写，正是这套改动要省的那笔钱。
       * `'go'` 精确匹配不到任何命名空间，返回的是一句无害的未命中。
       */
      let candidates = allowed.filter(
        (entry) =>
          !namespace || entry.group === namespace || entry.tool.unrealBox.namespace === namespace
      )
      // 父目录本身不是组（`ue`）：列出它下面有哪些组，不加载。原先回一句「未命中」，
      // 模型以为 UE 那一摊整个不存在（2026-10-10 的会话）
      if (
        namespace &&
        !candidates.length &&
        allowed.some((entry) => entry.group.startsWith(`${namespace}.`))
      )
        return { text: JSON.stringify(directoryListing(allowed, offset, limit, namespace)) }
      const missing: string[] = []
      /** 命中但已经常驻的工具。只用来回话，不占名额 —— 见下面那段 */
      const residentHits: { entry: Entry; score: number }[] = []
      /** query 路径按**组**分页；names 和浏览目录按工具，理由见 `selected` 那段 */
      let groupPaged = false
      /** 查询里点了名的工具，见 query 分支 */
      const pinned: Entry[] = []
      /** 固定清单模式下 query 按工具排名取的这一页，和排在它后面的候选 */
      let toolPaged: { selected: Entry[]; groupCount: number } | undefined
      let related: Entry[] = []
      /** 猜错的工具名各自最像的几个真名 */
      let suggestions: { wanted: string; similar: { name: string; description: string }[] }[] = []
      if (names?.length) {
        const selected = new Map(candidates.map((entry) => [entry.tool.name, entry]))
        candidates = [...new Set(names)].flatMap((name) => {
          const entry = selected.get(name)
          if (!entry) missing.push(name)
          return entry ? [entry] : []
        })
        /*
         * 猜错名字不能只回一句 missing。真实会话里模型报过 `list_projects`、
         * `ue_create_level`、`widget_describe`：真名是 `project_list`、`ue_new_level`、
         * `widget_get_hierarchy`，它拿到空结果后要么再猜一个，要么改写 Python。
         * 把名字拆成词（连同它顺带写的 query）去排一次，回最像的几个真名。
         */
        const taken = new Set(candidates)
        suggestions = missing.map((name) => ({
          wanted: name,
          similar: rank(
            [...selected.values()].filter((entry) => !taken.has(entry)),
            `${name.replace(/[_-]+/g, ' ')} ${query ?? ''}`
          )
            .slice(0, SUGGESTIONS_PER_NAME)
            .map(({ entry }) => ({
              name: entry.tool.name,
              description: entry.tool.description.slice(0, 120)
            }))
        }))
      } else if (query) {
        /*
         * 查询里写了真实工具名（带下划线的整词）就按点名处理：一定给，不参与排序。
         * 真实会话里「ue_get_levels ue_screenshot 引擎场景」回的是 Blender 的截图工具 ——
         * 名字被拆成 ue / get / levels 三个到处都有的词，和别的词一起稀释掉了。
         */
        const byCandidateName = new Map(candidates.map((entry) => [entry.tool.name, entry]))
        const identifier = /[A-Za-z][A-Za-z0-9_-]*/g
        for (const word of query.match(identifier) ?? []) {
          const entry = word.includes('_') ? byCandidateName.get(word) : undefined
          if (entry && !pinned.includes(entry)) pinned.push(entry)
        }
        const pinnedNames = new Set(pinned.map((entry) => entry.tool.name))
        const rest = pinned.length
          ? query.replace(identifier, (word) => (pinnedNames.has(word) ? ' ' : word))
          : query
        const scored = rank(candidates, rest)
        /*
         * **\u5e38\u9a7b\u5de5\u5177\u4e0d\u5360\u540d\u989d\uff0c\u4e5f\u4e0d\u5f53\u5206\u6bcd\u3002**
         *
         * \u5b83\u4eec\u672c\u6765\u5c31\u5728\u6e05\u5355\u91cc\uff0c\u641c\u51fa\u6765\u4e00\u4e2a\u65b0\u5de5\u5177\u90fd\u5e26\u4e0d\u6765\u3002\u6df7\u5728\u4e00\u8d77\u6392\u7684\u8bdd\u6709\u4e24\u79cd\u8f93
         * \u6cd5\uff0c\u800c\u4e14\u8fd9\u5957\u6539\u52a8\u628a\u4e24\u79cd\u90fd\u653e\u5927\u4e86\uff088 \u4e2a\u7ec4\u6539\u6210\u6574\u7ec4\u5e38\u9a7b\uff0c\u540d\u989d\u4ece 5 \u4e2a\u5de5\u5177\u6536
         * \u5230 3 \u4e2a\u7ec4\uff09\uff1a\u4e00\u662f\u5e38\u9a7b\u7ec4\u5403\u6389\u4e00\u4e2a\u540d\u989d\uff0c\u4e8c\u662f\u5e38\u9a7b\u7ec4\u5f53\u4e86\u5934\u540d\uff0c\u628a\u771f\u6b63\u8981\u7684\u90a3
         * \u4e2a\u6298\u53e0\u7ec4\u538b\u5230 `GROUP_SCORE_FLOOR` \u4e4b\u4e0b\u76f4\u63a5\u7b5b\u6ca1\u3002\u6a21\u578b\u6536\u5230\u7684\u662f\u4e00\u4efd
         * `addedToolNames` \u4e3a\u7a7a\u7684\u7ed3\u679c \u2014\u2014 \u90a3\u770b\u8d77\u6765\u50cf\u300c\u6ca1\u641c\u7740\u300d\uff0c\u4e8e\u662f\u5b83\u518d\u641c\u4e00\u6b21\uff0c
         * \u6b63\u597d\u662f\u8fd9\u5957\u6539\u52a8\u8981\u6d88\u706d\u7684\u8fde\u53d1\u3002
         *
         * \u547d\u4e2d\u7684\u5e38\u9a7b\u5de5\u5177\u4ecd\u7136\u56de\u5728 `loaded` \u91cc\uff08\u9644\u5728\u6298\u53e0\u7ec4\u540e\u9762\uff09\uff0c\u56e0\u4e3a\u300c\u4f60\u5df2\u7ecf\u6709
         * \u8fd9\u4e2a\u4e86\u300d\u662f\u6a21\u578b\u9700\u8981\u77e5\u9053\u7684\u4e8b\uff1b\u53ea\u662f\u5b83\u4e0d\u53c2\u4e0e\u5206\u7ec4\u3001\u4e0d\u5360\u540d\u989d\u3001\u4e0d\u8bbe\u5730\u677f\u3002
         */
        const foldable: Hit[] = []
        for (const hit of scored) (isResident(hit.entry) ? residentHits : foldable).push(hit)
        if (fixed) {
          // 按工具排名分页，理由见 `FIXED_DEFINITIONS`
          const ordered = foldable.filter((hit) => !pinned.includes(hit.entry))
          const size = limit ?? FIXED_DEFINITIONS
          const pageHits = ordered.slice(offset, offset + size)
          toolPaged = {
            selected: pageHits.map((hit) => hit.entry),
            groupCount: ordered.length
          }
          related = ordered
            .slice(offset + size, offset + size + FIXED_RELATED)
            .map((hit) => hit.entry)
          // 常驻工具只报排得进这一页的。单字也算命中，不设这道线的话几乎每个常驻工具
          // 都会出现在 alreadyInList 里
          const floor = pageHits.length ? pageHits[pageHits.length - 1].score : 0
          const kept = residentHits.filter((hit) => hit.score >= floor)
          residentHits.splice(0, residentHits.length, ...kept)
        } else {
          const best = new Map<string, number>()
          for (const { entry, score } of foldable)
            if (!best.has(entry.group)) best.set(entry.group, score)
          const top = Math.max(0, ...best.values())
          candidates = foldable
            .filter(({ entry }) => (best.get(entry.group) ?? 0) >= top * GROUP_SCORE_FLOOR)
            .map(({ entry }) => entry)
          // 常驻工具过同一道线，理由同上面固定清单那段
          const kept = residentHits.filter((hit) => hit.score >= top * GROUP_SCORE_FLOOR)
          residentHits.splice(0, residentHits.length, ...kept)
        }
        groupPaged = true
      } else candidates.sort((a, b) => a.tool.name.localeCompare(b.tool.name))

      /*
       * \u5206\u9875\u7684\u5355\u4f4d\u5206\u4e09\u79cd\uff0c\u56e0\u4e3a\u8fd9\u4e09\u4ef6\u4e8b\u95ee\u7684\u4e0d\u662f\u540c\u4e00\u4e2a\u95ee\u9898\u3002
       *
       * **query \u6309\u7ec4**\uff1a\u52a0\u8f7d\u672c\u6765\u5c31\u662f\u6574\u7ec4\u7684\uff0c\u540c\u7ec4\u7684\u7b2c\u4e8c\u4e2a\u5019\u9009\u4e00\u4e2a\u65b0\u5de5\u5177\u90fd\u5e26\u4e0d\u6765\u3002
       * \u6309\u5de5\u5177\u5207\u7684\u65f6\u5019 `limit` \u7684\u771f\u5b9e\u542b\u4e49\u662f\u300c\u6211\u613f\u610f\u6d6a\u8d39\u51e0\u4e2a\u540d\u989d\u300d\u2014\u2014 \u4e00\u4e2a\u4e2d\u6587\u67e5\u8be2
       * \u649e\u4e0a\u9886\u57df\u8bcd\u8868\uff0c\u6574\u7ec4\u540c\u5206\u5e76\u5217\uff0c5 \u4e2a\u540d\u989d\u88ab\u4e00\u4e2a\u7ec4\u5403\u5149\uff0c\u7b2c\u4e8c\u4e2a\u7ec4\u8fd8\u8981\u518d\u641c\u4e00\u6b21\u3002
       * \u800c\u771f\u5b9e\u8f6e\u6b21\u91cc **44% \u9700\u8981 \u22652 \u4e2a\u7ec4\u300113% \u9700\u8981 \u22654 \u4e2a**\uff0ctrace \u91cc\u5df2\u7ecf\u80fd\u770b\u5230
       * \u4e00\u6b21\u4efb\u52a1\u8fde\u53d1 5~9 \u6b21\u641c\u7d22\u3001\u4e00\u6b21\u6361\u4e00\u4e2a\u7ec4\u3002\u5176\u4f59\u4e24\u79cd\u89c1\u4e0b\u9762\u5404\u81ea\u90a3\u884c\u3002
       */
      const page = limit ?? (toolPaged ? FIXED_DEFINITIONS : GROUP_PAGE)
      const ranked = toolPaged ?? (groupPaged ? pickGroups(candidates, offset, page) : undefined)
      for (const entry of pinned)
        if (isResident(entry) && !residentHits.some((hit) => hit.entry === entry))
          residentHits.push({ entry, score: 0 })
      const paged = ranked
        ? {
            selected: [
              ...new Set([...pinned.filter((entry) => !isResident(entry)), ...ranked.selected])
            ],
            groupCount: ranked.groupCount
          }
        : // names 全要，不分页：精确点名不是检索结果，截断只会无声丢掉后面几个
          // （旧默认 `limit` 是 5，报 8 个名字就哑掉 3 个，返回里还什么都不说）
          names?.length
          ? { selected: candidates, groupCount: 0 }
          : // 浏览目录按工具：一个目录本来就是一个组，按组分页等于永远只有一页
            { selected: candidates.slice(offset, offset + page), groupCount: candidates.length }
      // 命中的常驻工具垫在后面：告诉模型「这些你已经有了」，但它们不进 `load`
      // 的分组（`load` 自己会把常驻的滤掉），所以既不占名额也不作废缓存
      const selected = [...paged.selected, ...residentHits.map(({ entry }) => entry)]
      const outcome = load(selected, allowed)
      const missHint = suggestions.some((item) => item.similar.length)
        ? 'missing 里的名字不存在，suggestions 是最接近的真实工具，用 names 取。'
        : ''
      const withSuggestions = suggestions.length ? { suggestions } : {}
      const nextOffset = offset + page < paged.groupCount ? offset + page : null
      if (fixed) {
        const { definitions, seen } = describe(paged.selected)
        return {
          details: { toolSearch: outcome.details },
          text: JSON.stringify({
            definitions,
            seen,
            ...(related.length
              ? {
                  related: related.map((entry) => ({
                    name: entry.tool.name,
                    description: entry.tool.description.split(/\n|。/)[0].slice(0, 100)
                  }))
                }
              : {}),
            alreadyInList: residentHits.map(({ entry }) => entry.tool.name),
            missing,
            ...withSuggestions,
            nextOffset,
            hint: paged.selected.length
              ? outcome.hint +
                (related.length ? 'related 是排在后面的候选，要用时用 names 取定义。' : '') +
                missHint
              : residentHits.length
                ? '命中的工具已经在你的清单里，直接调用即可。要别的能力就换关键词或浏览目录。'
                : missHint ||
                  '未命中。换关键词、用精确 names，或空参数浏览目录后按 namespace 查找。'
          })
        }
      }
      return {
        details: { toolSearch: outcome.details },
        text: JSON.stringify({
          loaded: outcome.loaded.map((entry) => ({
            name: entry.tool.name,
            description: entry.tool.description.slice(0, 180)
          })),
          missing,
          ...withSuggestions,
          addedToolNames: outcome.addedToolNames,
          loadedGroups: outcome.details.loadedGroups,
          nextOffset,
          hint: paged.selected.length
            ? outcome.hint + missHint
            : residentHits.length
              ? // 这句不能说成「未命中」：命中的工具此刻就在清单里，再搜一次
                // 还是这个结果。09-11 那轮的连发搜索就是这么来的
                '命中的工具已经在你的清单里，直接调用即可。要别的能力就换关键词或浏览目录。'
              : missHint || '未命中。换关键词、用精确 names，或空参数浏览目录后按 namespace 查找。'
        })
      }
    }
  }) as unknown as UnrealAgentTool<never>

  /**
   * `call_tool` 的参数 → 真实工具和校验过的参数。
   *
   * 只认 `available()` 里的工具：权限过滤和引擎连没连跟直接调用一致，不能凭名字
   * 取回被禁的工具。校验走 pi 自己那一套（`prepareArguments` + `validateToolArguments`），
   * 和直接调用时模型拿到的报错一样；报错后面附上 schema，模型一次就能改对。
   */
  const resolveCall = (params: unknown): CallResolution => {
    const parsed = callToolInput.safeParse(params)
    if (!parsed.success) return { ok: false, error: `call_tool 参数不对：${parsed.error.message}` }
    const { name, arguments: rawArguments } = parsed.data
    if (name === CALL_TOOL_NAME) return { ok: false, error: 'call_tool 不能调用它自己。' }
    const target = allowedEntries().find((entry) => entry.tool.name === name)?.tool
    if (!target) {
      return {
        ok: false,
        error: `没有可用的工具 ${name}（不存在、被禁用，或要连上引擎才能用）。用 search_tools 查找。`
      }
    }
    try {
      const prepared = target.prepareArguments
        ? target.prepareArguments(rawArguments)
        : rawArguments
      const args = validateToolArguments(target, {
        type: 'toolCall',
        id: 'call_tool',
        name,
        arguments: prepared as never
      })
      return { ok: true, tool: target, args, rawArguments }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        error: `${name} 的参数不对：${message}\n参数 schema：${JSON.stringify(target.parameters)}`
      }
    }
  }

  /** `call_tool` 这次调用转给了哪个工具。开始事件记下，结束事件删掉（见 `unwrapEvent`） */
  const unwrappedNames = new Map<string, string>()
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null

  const callTool = fixed
    ? ({
        name: CALL_TOOL_NAME,
        label: CALL_TOOL_NAME,
        description:
          '调用不在清单里的工具。name 是工具名，arguments 按该工具定义里的 schema 填。' +
          '定义从 load_skill、read_skill_resource 或 search_tools 的结果里拿；权限和审批与直接调用相同。',
        parameters: toToolSchema(callToolInput),
        /*
         * 顺序执行。pi 按工具名判断一批调用能不能并发，它看到的只有 `call_tool`，
         * 分不出里面是只读查询还是改同一份资产的写操作 —— 只能按最保守的来。
         */
        executionMode: 'sequential',
        execute: async (
          toolCallId: string,
          params: unknown,
          signal?: AbortSignal,
          onUpdate?: (partial: AgentToolResult<unknown>) => void
        ) => {
          const resolved = resolveCall(params)
          // pi 以抛异常判定失败，见 defineTool 的 ToolFailure
          if (!resolved.ok) throw new Error(resolved.error)
          return resolved.tool.execute(toolCallId, resolved.args as never, signal, onUpdate)
        },
        unrealBox: {
          namespace: 'core',
          // 声明成最坏情况，按这次转调的目标降下来。没走 `unwrap` 的地方（子任务写操作
          // 台账、目标复核读原样事件）用 `effectiveRisk` 也能算出真实风险
          risk: 'destructive',
          riskFor: (params: unknown) => {
            const resolved = resolveCall(params)
            return resolved.ok
              ? effectiveRisk(resolved.tool.unrealBox, resolved.args)
              : 'destructive'
          }
        }
      } as unknown as UnrealAgentTool<never>)
    : undefined

  return {
    tool,
    ...(callTool ? { callTool } : {}),
    getTools: () => {
      const allowed = allowedEntries()
      const names = new Set(allowed.map((entry) => entry.tool.name))
      return [
        tool,
        ...(callTool ? [callTool] : []),
        ...allowed.filter((entry) => isResident(entry)).map((entry) => entry.tool),
        ...[...active.values()]
          .filter((entry) => names.has(entry.tool.name))
          .map((entry) => entry.tool)
      ]
    },
    unwrapEvent: (event) => {
      if (!callTool) return event
      if (event.type === 'tool_execution_start') {
        if (event.toolName !== CALL_TOOL_NAME) return event
        const parsed = callToolInput.safeParse(event.args)
        if (!parsed.success) return event
        unwrappedNames.set(event.toolCallId, parsed.data.name)
        return { ...event, toolName: parsed.data.name, args: parsed.data.arguments }
      }
      if (event.type === 'tool_execution_update' || event.type === 'tool_execution_end') {
        const name = unwrappedNames.get(event.toolCallId)
        if (!name || event.toolName !== CALL_TOOL_NAME) return event
        if (event.type === 'tool_execution_end') unwrappedNames.delete(event.toolCallId)
        return event.type === 'tool_execution_update' && isRecord(event.args)
          ? { ...event, toolName: name, args: event.args.arguments }
          : { ...event, toolName: name }
      }
      return event
    },
    unwrap: (hookCtx) => {
      if (!callTool || hookCtx.toolCall.name !== CALL_TOOL_NAME) return { ok: true, ctx: hookCtx }
      const resolved = resolveCall(hookCtx.toolCall.arguments)
      if (!resolved.ok) return resolved
      return {
        ok: true,
        ctx: {
          ...hookCtx,
          // id 不变：审批弹窗、界面卡片、工具结果都按 id 对上这一次调用
          toolCall: {
            ...hookCtx.toolCall,
            name: resolved.tool.name,
            arguments: resolved.rawArguments as typeof hookCtx.toolCall.arguments
          },
          args: resolved.args
        }
      }
    },
    loadFromSkill: (content) => {
      const mentioned = new Set(content.match(/[a-zA-Z][a-zA-Z0-9_-]*/g) ?? [])
      const allowed = allowedEntries()
      // 精确匹配正文中的已授权工具名；用户/插件技能同样适用，未知名字不触发猜测。
      const selected = [...mentioned].flatMap((name) =>
        allowed.filter((entry) => entry.tool.name === name)
      )
      const outcome = load(selected, allowed)
      if (fixed) {
        const { definitions, seen } = describe(selected)
        return {
          details: outcome.details,
          text: JSON.stringify({
            definitions,
            seen,
            hint: selected.length
              ? '技能用到的工具定义见 definitions，用 call_tool 调用；seen 里的定义在本轮前文已给过。'
              : '正文未引用当前可用的工具名；若任务仍需要其他能力，可用 search_tools 查找。'
          })
        }
      }
      return {
        details: outcome.details,
        text: JSON.stringify({
          toolGroups: outcome.details.loadedGroups,
          addedToolNames: outcome.addedToolNames,
          hint: selected.length
            ? outcome.hint
            : '正文未引用当前可加载的工具名；若任务仍需要其他能力，可用 search_tools 查找。'
        })
      }
    },
    restore: (messages) => {
      // 固定清单下没有「已加载」这回事：历史里的加载记录（包括切换模式之前的老会话）
      // 恢复了就会把清单撑大，那正是这个模式要避免的。那些工具照样能经 call_tool 调
      if (fixed) return
      // 只回放真实工具结果；删消息/分支自然只恢复保留下来的加载点，不另存可漂移的全局状态。
      const attempted = new Set<string>()
      for (const message of messages) {
        if (message.role !== 'toolResult' || message.isError) continue
        const state = message.details as { toolSearch?: Partial<LoadDetails> } | undefined
        // 0.84 时代的会话把名单记在消息自己的 `addedToolNames` 上（pi 1.0 删了这个字段），
        // 盘上的老会话还是那样，照读
        const legacy = (message as { addedToolNames?: unknown }).addedToolNames
        const names = state?.toolSearch?.loadedToolNames ?? legacy ?? []
        if (!Array.isArray(names)) continue
        for (const name of names) {
          const entry = byName.get(name)
          if (!entry || isResident(entry) || active.has(name)) continue
          if (attempted.has(entry.group)) continue
          attempted.add(entry.group)
          // 注册表升级/权限变化后重新计算整组预算，不能恢复半组。
          load([entry], entries)
        }
      }
    }
  }
}
