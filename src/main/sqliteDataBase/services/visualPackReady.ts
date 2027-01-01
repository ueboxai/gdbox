import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PACK_FILES, RUNTIME_ZIP, type PackFile } from './visualPackFiles'

// 版本在目录名中。只有该目录的模型实际返回过有效向量才能用于查询和索引。
export const VERIFIED = 'verified'

/** 空标记（含旧安装包）表示只有安装状态，没有待启用的库。 */
export function activateVisualForVault(root: string, vaultId: string, enable: () => void): boolean {
  const file = join(root, VERIFIED)
  if (!vaultId || !existsSync(file) || readFileSync(file, 'utf8') !== vaultId) return false
  enable()
  // 索引事务成功才消费。手动关闭后再打开这个库，不能又自动打开。
  writeFileSync(file, '')
  return true
}

export function visualPackReady(root: string, files: readonly PackFile[] = PACK_FILES): boolean {
  return (
    existsSync(join(root, VERIFIED)) &&
    existsSync(join(root, 'runtime/python.exe')) &&
    files.every(
      (file) =>
        file.path === RUNTIME_ZIP ||
        statSync(join(root, file.path), { throwIfNoEntry: false })?.size === file.size
    )
  )
}
