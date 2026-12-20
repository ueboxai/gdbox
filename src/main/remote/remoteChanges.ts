/**
 * 一条回复改了哪些文件、改了什么，给手机看（#15）。
 *
 * 和桌面气泡同一个来源：工具结果里的 `fileChange`（改前改后的快照），同一个文件连着改的并成一段。
 * 列表只给路径和增删行数；点开某个文件时再按编号要差异 —— 只给改动的行和前后几行，
 * 中间没动的折成一个空档，经中转一帧也放得下。
 */

import {
  fileDiff,
  mergeFileChanges,
  fileChangesInResult,
  type FileChange
} from '../../shared/fileChange'

export interface RemoteFileChange {
  /** `<消息序号>.c<第几个>` */
  id: string
  path: string
  created: boolean
  added: number
  removed: number
}

export type RemoteDiffLine =
  | { kind: 'same' | 'add' | 'remove'; text: string; oldLine?: number; newLine?: number }
  | { kind: 'gap'; count: number }

export interface RemoteFileDiff {
  path: string
  created: boolean
  lines: RemoteDiffLine[]
  /** 太长截掉了 */
  truncated?: boolean
}

/** 改动前后各留几行没动的 */
const CONTEXT = 3
/** 差异最多给多少行 */
const MAX_LINES = 2500
/** 一行最多给多少字 */
const MAX_LINE_LENGTH = 400
/** 改前改后加起来太大就不算增删行数（列表里不显示数字） */
const MAX_COUNT_BYTES = 400_000

/** 一条回复里的文件改动，同一个文件连着改的并成一段 */
export function fileChangesOf(process: unknown): FileChange[] {
  if (!Array.isArray(process)) return []
  const changes: FileChange[] = []
  for (const item of process) {
    if (item?.type !== 'tool-result') continue
    // 失败的 task：result 是错误文本，子任务写下的清单在 changes 上
    let result: unknown = item.data?.changes ? { changes: item.data.changes } : item.data?.result
    if (typeof result === 'string') {
      try {
        result = JSON.parse(result)
      } catch {
        continue
      }
    }
    changes.push(...fileChangesInResult(result, item.data?.toolName, item.data?.isError === true))
  }
  return mergeFileChanges(changes)
}

function counts(change: FileChange): { added: number; removed: number } {
  if (change.before.length + change.after.length > MAX_COUNT_BYTES)
    return { added: -1, removed: -1 }
  let added = 0
  let removed = 0
  for (const line of fileDiff(change.before, change.after)) {
    if (line.kind === 'add') added++
    else if (line.kind === 'remove') removed++
  }
  return { added, removed }
}

/** 列表：路径、是不是新建、增删行数（算不了给 -1） */
export function remoteChangesOf(process: unknown, index: number): RemoteFileChange[] {
  return fileChangesOf(process).map((change, k) => ({
    id: `${index}.c${k}`,
    path: change.path,
    created: change.created,
    ...counts(change)
  }))
}

/** 差异：改动的行和前后 [CONTEXT] 行，中间折成空档 */
export function remoteDiffOf(change: FileChange): RemoteFileDiff {
  const all = fileDiff(change.before, change.after)
  const keep = new Array<boolean>(all.length).fill(false)
  all.forEach((line, i) => {
    if (line.kind === 'same') return
    for (let j = Math.max(0, i - CONTEXT); j <= Math.min(all.length - 1, i + CONTEXT); j++)
      keep[j] = true
  })
  const lines: RemoteDiffLine[] = []
  let gap = 0
  let truncated = false
  for (let i = 0; i < all.length; i++) {
    if (!keep[i]) {
      gap++
      continue
    }
    if (gap) {
      lines.push({ kind: 'gap', count: gap })
      gap = 0
    }
    if (lines.length >= MAX_LINES) {
      truncated = true
      break
    }
    const line = all[i]
    const text = line.text.replace(/\r?\n$/, '')
    lines.push({
      kind: line.kind,
      text: text.length > MAX_LINE_LENGTH ? text.slice(0, MAX_LINE_LENGTH) + '…' : text,
      ...(line.oldLine !== undefined ? { oldLine: line.oldLine } : {}),
      ...(line.newLine !== undefined ? { newLine: line.newLine } : {})
    })
  }
  if (gap && !truncated) lines.push({ kind: 'gap', count: gap })
  return { path: change.path, created: change.created, lines, ...(truncated ? { truncated } : {}) }
}
