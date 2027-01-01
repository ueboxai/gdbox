/**
 * 远程控制读对话：直接读渲染层落的盘（`chat-history/`），不经过渲染层。
 *
 * 渲染层每 2 秒节流写一次盘，所以正在跑的那一轮在盘上会落后一点；实时进度走
 * `runObserver` 的信号，跑完再来这里读一次就齐了。
 *
 * 只给手机看得懂的东西：正文、用过的工具名、工具产出的图和音视频、模型。思考过程、元数据都不出这台机器；
 * 产出只给编号，手机按编号来要，这边再从对话记录里认回路径 —— 手机没法点名要任意文件。
 */

import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'

import { DELEGATED_ANSWER, type AgentQuestion } from '../../shared/agentQuestion'
import type { FileChange } from '../../shared/fileChange'
import { fileNameFor } from '../ipc/chatSessionFiles'
import { fileChangesOf, remoteChangesOf, type RemoteFileChange } from './remoteChanges'

export interface RemoteChatSummary {
  id: string
  title: string
  updatedAt: number
  preview?: string
  project?: string
  /** 内核 session id，和 runObserver 信号里的 sessionId 对得上 */
  agentSessionId?: string
  pinned?: boolean
}

export interface RemoteChatMedia {
  /** 工具产出的图是 `<消息序号>.<第几张>`，用户发的图是 `<消息序号>.u<第几张>`，按它来要图 */
  id: string
  kind: 'image'
}

/** 工具产出的音频、视频、模型。手机按编号分片下载 */
export interface RemoteChatOutput {
  /** `<消息序号>.o<第几个>` */
  id: string
  kind: 'audio' | 'video' | 'model'
  name: string
  size: number
}

/** 用户消息带的文件（气泡上那排附件） */
export interface RemoteChatFile {
  name: string
  kind: 'excel' | 'document' | 'video' | 'audio'
}

/** 一次提问里一问的结果。`text` 为空：这一问没选，或者交给 Agent 自己定了 */
export interface RemoteAnswer {
  header: string
  text: string
}

/** 回复的时间线：正文、工具、用户插进来的话、答过的提问，按发生的顺序 */
export type RemoteTimelineItem =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string; target?: string }
  | { kind: 'steer'; text: string }
  /** 一次提问的结果。`auto`：没人答，到点按推荐项选的 */
  | { kind: 'answer'; answers: RemoteAnswer[]; auto?: boolean }

/**
 * 一次提问答成了什么，给手机画进时间线。取消的（对话停了、卡片关了）不画，回 null；
 * 整张交给 Agent 定的，每一问的 `text` 都是空
 */
export function answerItem(
  questions: readonly AgentQuestion[] | undefined,
  outcome: { action?: unknown; answers?: unknown; auto?: unknown }
): Extract<RemoteTimelineItem, { kind: 'answer' }> | null {
  if (!Array.isArray(questions) || questions.length === 0) return null
  if (outcome.action !== 'accept' && outcome.action !== 'decline') return null
  const given = outcome.action === 'accept' && Array.isArray(outcome.answers) ? outcome.answers : []
  return {
    kind: 'answer',
    answers: questions.map((question, index) => {
      const answer = given[index]
      return {
        header: str(question?.header) || str(question?.question),
        text: typeof answer === 'string' && answer !== DELEGATED_ANSWER ? answer.trim() : ''
      }
    }),
    ...(outcome.auto === true ? { auto: true } : {})
  }
}

export interface RemoteChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  tools: string[]
  media?: RemoteChatMedia[]
  files?: RemoteChatFile[]
  outputs?: RemoteChatOutput[]
  /** 这条回复改了的文件 */
  changes?: RemoteFileChange[]
  /** 只在这条回复里有插话时给：插话要显示在它发生的位置，光有正文和工具名排不出来 */
  timeline?: RemoteTimelineItem[]
  status?: string
  outcome?: string
}

interface StoredSession {
  id?: unknown
  title?: unknown
  updatedAt?: unknown
  lastMessagePreview?: unknown
  project?: { projectName?: unknown } | null
  archived?: unknown
  agentSessionId?: unknown
  pinned?: unknown
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

async function readSessions(userData: string): Promise<StoredSession[]> {
  try {
    const raw = JSON.parse(
      await fs.readFile(join(userData, 'chat-history', 'chat-sessions.json'), 'utf8')
    ) as { sessions?: unknown }
    return Array.isArray(raw.sessions) ? (raw.sessions as StoredSession[]) : []
  } catch {
    return []
  }
}

export async function listRemoteChats(userData: string): Promise<RemoteChatSummary[]> {
  return (
    (await readSessions(userData))
      .filter((session) => str(session.id) && session.archived !== true)
      .map((session) => ({
        id: str(session.id),
        title: str(session.title) || str(session.id),
        updatedAt: Number(session.updatedAt) || 0,
        ...(str(session.lastMessagePreview) ? { preview: str(session.lastMessagePreview) } : {}),
        ...(str(session.project?.projectName)
          ? { project: str(session.project?.projectName) }
          : {}),
        ...(str(session.agentSessionId) ? { agentSessionId: str(session.agentSessionId) } : {}),
        ...(session.pinned === true ? { pinned: true } : {})
      }))
      // 置顶的在前，和桌面侧边栏一样
      .sort(
        (a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false) || b.updatedAt - a.updatedAt
      )
  )
}

/** 内核 session id → 对话 id。对不上回空串 */
export async function chatIdForAgentSession(
  userData: string,
  agentSessionId: string
): Promise<string> {
  const match = (await readSessions(userData)).find(
    (session) => str(session.agentSessionId) === agentSessionId
  )
  return match ? str(match.id) : ''
}

interface StoredMessage {
  id?: unknown
  role?: unknown
  content?: unknown
  agentProcess?: unknown
  status?: unknown
  outcome?: unknown
  excelFiles?: unknown
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((item) => (item?.type === 'text' ? str(item.text) : ''))
    .filter(Boolean)
    .join('\n')
}

/**
 * 回复的正文。存盘的 content 把调用工具前后说的话直接接在一起（「…保留已有文件。已取消」），
 * 手机上工具收在正文上面，不分段就连成了一句
 */
function replyTextOf(message: StoredMessage): string {
  const whole = textOf(message.content)
  if (!Array.isArray(message.agentProcess)) return whole
  const parts = ['']
  for (const item of message.agentProcess) {
    if (item?.type === 'text') parts[parts.length - 1] += str(item.data?.text)
    else if (item?.type === 'tool-call' && parts[parts.length - 1]) parts.push('')
  }
  // 过程里记的和正文对不上（没记全、正文后来改过）就以正文为准
  if (parts.join('') !== whole) return whole
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join('\n\n')
}

/** 工具调用的名字：老格式在 `name` / `toolName`，内核 V3 存的是 OpenAI 那种 `function.name` */
function toolNameOf(item: { data?: Record<string, unknown> } | null | undefined): string {
  const data = item?.data as
    | { name?: unknown; toolName?: unknown; function?: { name?: unknown } }
    | undefined
  return str(data?.name) || str(data?.toolName) || str(data?.function?.name)
}

function toolsOf(process: unknown): string[] {
  if (!Array.isArray(process)) return []
  return process
    .filter((item) => item?.type === 'tool-call')
    .map(toolNameOf)
    .filter(Boolean)
}

/** 用户消息里内联的图（data URL） */
function userImagesOf(content: unknown): string[] {
  if (!Array.isArray(content)) return []
  return content
    .map((item) => (item?.type === 'image_url' ? str(item.image_url?.url) : ''))
    .filter((url) => url.startsWith('data:image/'))
}

const FILE_KINDS = new Set(['excel', 'document', 'video', 'audio'])

function filesOf(value: unknown): { files?: RemoteChatFile[] } {
  if (!Array.isArray(value)) return {}
  const files = value
    .map((item) => ({
      name: str(item?.fileName),
      kind: (FILE_KINDS.has(str(item?.kind))
        ? str(item?.kind)
        : 'document') as RemoteChatFile['kind']
    }))
    .filter((file) => file.name)
  return files.length ? { files } : {}
}

const IMAGE_FILE = /\.(png|jpe?g|webp|gif|bmp)$/i
/**
 * 本机绝对路径。`//主机/共享`、`\\主机\共享` 不算：Windows 碰一下就会去连那台主机，
 * 还可能带上本机登录凭据。
 */
const ABSOLUTE = /^([A-Za-z]:[\\/]|\/(?![\\/]))/

function imagePath(value: unknown): string | null {
  return typeof value === 'string' && ABSOLUTE.test(value) && IMAGE_FILE.test(value) ? value : null
}

/**
 * 工具产出的图：生图的 `image_paths`、截图的 `screenshot_path`、老截图工具的 `path`。
 * 和桌面 `agentToolMedia.ts` 认同一批字段；`path` 太泛，必须是绝对路径且是图片扩展名。
 */
function mediaPathsOf(process: unknown): string[] {
  if (!Array.isArray(process)) return []
  const paths: string[] = []
  for (const item of process) {
    if (item?.type !== 'tool-result') continue
    let result: unknown = item.data?.result
    if (typeof result === 'string') {
      try {
        result = JSON.parse(result)
      } catch {
        continue
      }
    }
    if (!result || typeof result !== 'object') continue
    const record = result as Record<string, unknown>
    const list = Array.isArray(record.image_paths)
      ? record.image_paths.map(imagePath).filter((path): path is string => Boolean(path))
      : []
    if (list.length > 0) {
      paths.push(...list)
      continue
    }
    const single = imagePath(record.screenshot_path) ?? imagePath(record.path)
    if (single) paths.push(single)
  }
  return [...new Set(paths)]
}

/**
 * 回复正文里写到的本机图片：`![截图](C:\…\a.png)`、`` `D:/out/a.png` ``、裸写的路径。
 * 模型用命令行截图、存图时，路径只在正文里，不在工具结果的字段里；桌面正文会给它们出预览图，手机也要有。
 */
const IMAGE_IN_TEXT =
  /(?:file:\/{2,})?(?:[A-Za-z]:[\\/]|\/)[^\s"'`<>()（）【】「」，,。；;]*\.(?:png|jpe?g|webp|gif|bmp)(?![\w.])/gi
/** 路径前一个字符得是空白或标点，别把 `assets/a.png` 截成 `/a.png` */
const PATH_LEFT_BOUNDARY = /[\s("'`<（「【[:：=>,，]/

function textImagePathsOf(text: string): string[] {
  const paths: string[] = []
  for (const match of text.matchAll(IMAGE_IN_TEXT)) {
    const prev = match.index > 0 ? text[match.index - 1] : ''
    if (prev && !PATH_LEFT_BOUNDARY.test(prev)) continue
    let path = match[0]
    const fileUrl = /^file:\/{2,}(.*)$/i.exec(path)
    if (fileUrl) {
      try {
        path = decodeURIComponent(fileUrl[1])
      } catch {
        path = fileUrl[1]
      }
      // file:///C:/a.png → C:/a.png
      if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1)
    }
    if (imagePath(path)) paths.push(path)
  }
  return paths
}

/** 一条回复里的图：先工具产出的，再正文里写到的；同一个文件只算一次 */
function imagePathsOf(message: StoredMessage | undefined): string[] {
  const seen = new Set<string>()
  const paths: string[] = []
  for (const path of [
    ...mediaPathsOf(message?.agentProcess),
    ...textImagePathsOf(textOf(message?.content))
  ]) {
    const key = path.replace(/\\/g, '/').toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    paths.push(path)
  }
  return paths
}

async function readMessages(userData: string, chatId: string): Promise<unknown[] | null> {
  if (!(await readSessions(userData)).some((session) => str(session.id) === chatId)) return null
  try {
    const messages = (
      JSON.parse(
        await fs.readFile(join(userData, 'chat-history', 'sessions', fileNameFor(chatId)), 'utf8')
      ) as { messages?: unknown }
    ).messages
    return Array.isArray(messages) ? messages : []
  } catch {
    return []
  }
}

const AUDIO_FILE = /\.(mp3|wav|flac|ogg|m4a|aac|opus)$/i
const VIDEO_FILE = /\.(mp4|mov|webm|mkv|m4v)$/i
const MODEL_FILE = /\.(glb|gltf|fbx|obj|usdz|stl)$/i

function filePath(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && ABSOLUTE.test(value) && pattern.test(value) ? value : null
}

/**
 * 工具产出的音频、视频、模型：配乐的 `tracks[].path`（和第一首 `path`）、生视频的 `video_path`、
 * 3D 的 `model_path`。和桌面气泡认同一批字段，扩展名对不上的不要。
 */
function outputPathsOf(process: unknown): { path: string; kind: RemoteChatOutput['kind'] }[] {
  if (!Array.isArray(process)) return []
  const found: { path: string; kind: RemoteChatOutput['kind'] }[] = []
  const add = (path: string | null, kind: RemoteChatOutput['kind']): void => {
    if (path && !found.some((item) => item.path === path)) found.push({ path, kind })
  }
  for (const item of process) {
    if (item?.type !== 'tool-result') continue
    let result: unknown = item.data?.result
    if (typeof result === 'string') {
      try {
        result = JSON.parse(result)
      } catch {
        continue
      }
    }
    if (!result || typeof result !== 'object') continue
    const record = result as Record<string, unknown>
    if (Array.isArray(record.tracks)) {
      for (const track of record.tracks) add(filePath(track?.path, AUDIO_FILE), 'audio')
    }
    add(filePath(record.path, AUDIO_FILE), 'audio')
    add(filePath(record.audio_path, AUDIO_FILE), 'audio')
    add(filePath(record.video_path, VIDEO_FILE), 'video')
    add(filePath(record.model_path, MODEL_FILE), 'model')
  }
  return found
}

async function outputsOf(
  process: unknown,
  index: number
): Promise<{ outputs?: RemoteChatOutput[] }> {
  const paths = outputPathsOf(process)
  if (!paths.length) return {}
  const outputs = await Promise.all(
    paths.map(async ({ path, kind }, k) => {
      const size = await fs.stat(path).then(
        (stat) => stat.size,
        () => 0
      )
      return { id: `${index}.o${k}`, kind, name: basename(path), size }
    })
  )
  // 文件已经不在了（用户删了、挪了）就不给，免得手机上点了下不下来
  const present = outputs.filter((output) => output.size > 0)
  return present.length ? { outputs: present } : {}
}

/** 对话的内核 session id；对话不存在或还没跑过回 null */
export async function agentSessionIdOf(userData: string, chatId: string): Promise<string | null> {
  const session = (await readSessions(userData)).find((item) => str(item.id) === chatId)
  return session ? str(session.agentSessionId) || null : null
}

function changesOf(process: unknown, index: number): { changes?: RemoteFileChange[] } {
  const changes = remoteChangesOf(process, index)
  return changes.length ? { changes } : {}
}

/** 编号认回一处文件改动（改前改后的快照）。认不出回 null */
export async function findChatChange(
  userData: string,
  chatId: string,
  changeId: string
): Promise<FileChange | null> {
  const match = /^(\d+)\.c(\d+)$/.exec(changeId)
  if (!match) return null
  const messages = await readMessages(userData, chatId)
  const message = messages?.[Number(match[1])] as StoredMessage | undefined
  return fileChangesOf(message?.agentProcess)[Number(match[2])] ?? null
}

/** 编号认回工具产出的音频、视频、模型的本机路径。认不出回 null */
export async function findChatOutput(
  userData: string,
  chatId: string,
  outputId: string
): Promise<string | null> {
  const match = /^(\d+)\.o(\d+)$/.exec(outputId)
  if (!match) return null
  const messages = await readMessages(userData, chatId)
  const message = messages?.[Number(match[1])] as StoredMessage | undefined
  return outputPathsOf(message?.agentProcess)[Number(match[2])]?.path ?? null
}

/** 编号认回图：工具产出的回本机路径，用户发的回 data URL。认不出回 null */
export async function findChatMedia(
  userData: string,
  chatId: string,
  mediaId: string
): Promise<string | null> {
  const match = /^(\d+)\.(u?)(\d+)$/.exec(mediaId)
  if (!match) return null
  const messages = await readMessages(userData, chatId)
  const message = messages?.[Number(match[1])] as StoredMessage | undefined
  const list = match[2] ? userImagesOf(message?.content) : imagePathsOf(message)
  return list[Number(match[3])] ?? null
}

/** 一条对话的消息。对话不存在回 null */
export async function readRemoteChat(
  userData: string,
  chatId: string
): Promise<RemoteChatMessage[] | null> {
  const messages = (await readMessages(userData, chatId)) as StoredMessage[] | null
  if (!messages) return null
  return Promise.all(
    messages
      .map((message, index) => ({ message, index }))
      .filter(({ message }) => message?.role === 'user' || message?.role === 'assistant')
      .map(async ({ message, index }) => ({
        id: str(message.id) || String(index),
        role: message.role as RemoteChatMessage['role'],
        text: message.role === 'assistant' ? replyTextOf(message) : textOf(message.content),
        tools: toolsOf(message.agentProcess),
        ...(message.role === 'user'
          ? { ...userMediaOf(message.content, index), ...filesOf(message.excelFiles) }
          : {
              ...(await mediaOf(message, index)),
              ...(await outputsOf(message.agentProcess, index)),
              ...changesOf(message.agentProcess, index)
            }),
        ...timelineOf(message.agentProcess, textOf(message.content)),
        ...(str(message.status) ? { status: str(message.status) } : {}),
        ...(str(message.outcome) ? { outcome: str(message.outcome) } : {})
      }))
  )
}

function userMediaOf(content: unknown, index: number): { media?: RemoteChatMedia[] } {
  const images = userImagesOf(content)
  return images.length
    ? { media: images.map((_, k) => ({ id: `${index}.u${k}`, kind: 'image' as const })) }
    : {}
}

/** 编号按 `imagePathsOf` 的下标排，跳过的图不挪编号，按编号取图才对得上 */
async function mediaOf(
  message: StoredMessage | undefined,
  index: number
): Promise<{ media?: RemoteChatMedia[] }> {
  const paths = imagePathsOf(message)
  // 工具产出的图是真生成出来的；正文里的路径可能只是提一嘴（「可以存到 D:/a.png」），要看文件在不在
  const produced = mediaPathsOf(message?.agentProcess).length
  const exists = await Promise.all(
    paths.map((path, k) =>
      k < produced
        ? true
        : fs.stat(path).then(
            (stat) => stat.isFile(),
            () => false
          )
    )
  )
  const media = paths
    .map((_, k) => ({ id: `${index}.${k}`, kind: 'image' as const }))
    .filter((_, k) => exists[k])
  return media.length ? { media } : {}
}

/**
 * 有插话或答过的提问时把时间线排出来：相邻的正文并成一段。
 * 两样都没有就不给（省得正文传两遍）
 */
function timelineOf(process: unknown, text: string): { timeline?: RemoteTimelineItem[] } {
  if (
    !Array.isArray(process) ||
    !process.some(
      (item) =>
        item?.type === 'user-steer' ||
        (item?.type === 'question' && answerItem(item.data?.questions, item.data ?? {}))
    )
  ) {
    return {}
  }
  const timeline: RemoteTimelineItem[] = []
  for (const item of process) {
    if (item?.type === 'text') {
      const text = str(item.data?.text)
      if (!text) continue
      const last = timeline[timeline.length - 1]
      if (last?.kind === 'text') last.text += text
      else timeline.push({ kind: 'text', text })
    } else if (item?.type === 'tool-call') {
      const name = toolNameOf(item)
      if (name) timeline.push({ kind: 'tool', name })
    } else if (item?.type === 'user-steer' && item.data?.textSynthetic !== true) {
      const text = str(item.data?.text)
      if (text) timeline.push({ kind: 'steer', text })
    } else if (item?.type === 'question') {
      const answer = answerItem(item.data?.questions, item.data ?? {})
      if (answer) timeline.push(answer)
    }
  }
  // 过程里常常不记正文（只在消息的 content 里）。手机有时间线就只画时间线，不补的话整段回答就没了
  if (text && !timeline.some((item) => item.kind === 'text')) timeline.push({ kind: 'text', text })
  return { timeline }
}
