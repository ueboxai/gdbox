// 把固定版本的 Sculta 放进 resources/sculta/<平台>/，按 manifest.json 核对归档和程序的 SHA-256。
// 只在构建时用：已就绪就什么都不做；--check 只检查不下载；离线构建机用 --from <官方压缩包>。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../resources/sculta')
const { version, platforms } = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
const os = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform]
const target = `${os}-${process.arch}`
const pin = platforms[target]
if (!pin) throw new Error(`No Sculta release for ${target}`)
const name = process.platform === 'win32' ? 'sculta-mcp.exe' : 'sculta-mcp'
const dest = join(root, target, name)
const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
if (!existsSync(dest) || hash(dest) !== pin.sha256) {
  if (process.argv.includes('--check')) throw new Error(`Missing or stale Sculta: ${dest}`)
  const scratch = mkdtempSync(join(tmpdir(), 'gdbox-sculta-'))
  try {
    const archive =
      process.argv[2] === '--from' ? resolve(process.argv[3]) : join(scratch, pin.archive)
    if (process.argv[2] !== '--from') {
      const res = await fetch(
        `https://github.com/wrong-nebula/sculta/releases/download/v${version}/sculta-${pin.archive}`,
        { signal: AbortSignal.timeout(90000) }
      )
      if (!res.ok) throw new Error(`Sculta download failed: HTTP ${res.status}`)
      writeFileSync(archive, new Uint8Array(await res.arrayBuffer()))
    }
    if (hash(archive) !== pin.archiveSha256) throw new Error('Sculta archive SHA-256 mismatch')
    // Git Bash 的 GNU tar 解不了 zip，Windows 上固定用系统自带的
    const tar =
      process.platform === 'win32'
        ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
        : 'tar'
    execFileSync(tar, ['-xf', archive, '-C', scratch, name], { windowsHide: true })
    const binary = join(scratch, name)
    if (hash(binary) !== pin.sha256) throw new Error('Sculta executable SHA-256 mismatch')
    mkdirSync(join(root, target), { recursive: true })
    copyFileSync(binary, dest)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
if (process.platform !== 'win32') chmodSync(dest, 0o755)
console.log(`Sculta ${version} ${target} verified`)
