import { lstat, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'

/** 文件的真实位置。映射的网络盘会被解析成 \\服务器\共享，这时仍用用户给的盘符写法 */
export async function realMediaPath(path: string): Promise<string> {
  const real = await realpath(path)
  return /^[\\/]{2}/.test(real) ? resolve(path) : real
}
/** 是文件，而且本身不是链接。上级目录可以是：有人把数据目录联接到了别的盘 */
export async function isPlainFile(path: string): Promise<boolean> {
  return !!(await lstat(path).catch(() => undefined))?.isFile()
}
