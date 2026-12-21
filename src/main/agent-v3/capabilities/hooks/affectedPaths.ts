/**
 * `affected_paths`：这次工具调用会动到哪些磁盘文件。盒子自己加的字段（Claude Code 没有）。
 *
 * 版本库签出这类 hook 要的是文件路径。脚本能从参数里自己读的，盒子也照样给一份
 * 解析成绝对路径的，省得每个脚本各写一遍。
 *
 * 只认得出来的才给：认不出的工具不给这个字段，脚本按「没有」处理，不能给一份猜的。
 * 只在有 `PreToolUse` hook 匹配时才算（见 engine 的 `runMatching`）。
 */

import { homedir } from 'os'
import { resolve } from 'path'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * 这个工具认得出要动哪些文件就回一个算法，认不出回 undefined。
 *
 * @param base 相对路径的基准。本地文件工具按用户目录解析相对路径（见 `localFiles.ts`
 *   的 `getEnv`），这里必须一致，否则 hook 拿到的是另一个文件
 */
export function affectedPathsFor(
  toolName: string,
  args: unknown,
  base: string = homedir()
): (() => Promise<string[] | undefined>) | undefined {
  const input = isRecord(args) ? args : {}

  if (toolName === 'write_local_file' || toolName === 'edit_local_file') {
    const path = input.path
    return typeof path === 'string' && path ? async () => [resolve(base, path)] : undefined
  }

  return undefined
}
