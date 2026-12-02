#!/usr/bin/env node
/**
 * 把固定版本的官方 cua-driver.exe 放进 resources/cua-driver/<平台>/，供「操作电脑」使用
 * （src/main/agent-v3/capabilities/computerUse；设计：docs/操作电脑设计-2026-12-02.md §7.2）。
 *
 * 和 Lore CLI 同一个做法：二进制 34 MB 不进 git，仓库里只提交清单
 * resources/cua-driver/cua-driver.json（版本、来源、整包和 exe 的 SHA-256）。脚本按清单取官方 zip，
 * 整包哈希、exe 哈希都对上才放；对不上就拒绝 —— 这个 exe 会拿着键鼠权限操作用户的电脑。
 * 许可证和第三方声明（MIT 要求随附）一并从同一个包里取出。
 *
 * 用法：
 *   node scripts/fetch-cua-driver.mjs --download          从 GitHub Releases 下载官方 zip
 *   node scripts/fetch-cua-driver.mjs --from <官方 zip>    从本机文件放入（离线、内网）
 *   node scripts/fetch-cua-driver.mjs --check             只检查：没有或哈希不对就非零退出
 *
 * 出 Windows 安装包（build:win）前跑 --check：没有驱动的安装包「操作电脑」整组工具不注册，
 * 这种包不该静默发出去。
 */
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifestPath = join(root, 'resources', 'cua-driver', 'cua-driver.json')
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
const platform = `${process.platform}-${process.arch}`
const pin = manifest.platforms[platform]
const args = process.argv.slice(2)
const option = (name) => {
  const index = args.indexOf(name)
  return index === -1 ? null : (args[index + 1] ?? null)
}

/** 随 exe 一起放的文本：MIT 要求随附许可证 */
const NOTICES = ['LICENSE', 'THIRD_PARTY_NOTICES.md']

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

if (!pin) {
  console.log(`[cua-driver] 清单里没有 ${platform} 的驱动，跳过（这个平台上没有「操作电脑」）。`)
  process.exit(0)
}

const targetDir = join(root, 'resources', 'cua-driver', platform)
const target = join(targetDir, pin.file)

function verifyInstalled() {
  if (!existsSync(target)) return `没有 ${target}`
  const actual = sha256(target)
  if (actual !== pin.sha256) return `${target} 的 SHA-256 是 ${actual}，清单要求 ${pin.sha256}`
  const missing = NOTICES.filter((name) => !existsSync(join(targetDir, name)))
  return missing.length ? `${targetDir} 缺少 ${missing.join('、')}` : null
}

function findFile(dir, name) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...findFile(path, name))
    else if (entry.name === name) out.push(path)
  }
  return out
}

/** 官方 zip：先核对整包哈希，再解出 exe 并核对它的哈希（Windows 10+ 自带 bsdtar 能解 zip） */
function installFromArchive(archive) {
  const actual = sha256(archive)
  if (actual !== pin.archiveSha256) {
    console.error(
      `[cua-driver] 拒绝：${archive} 的 SHA-256 是 ${actual}，清单要求 ${pin.archiveSha256}。`
    )
    process.exit(1)
  }
  const work = mkdtempSync(join(tmpdir(), 'cua-driver-'))
  try {
    // Windows 上点名系统自带的 bsdtar：从 Git Bash 跑时 PATH 里先找到的是 GNU tar，
    // 它把 `H:\...` 里的盘符当成远程主机名
    const tar =
      process.platform === 'win32'
        ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
        : 'tar'
    const result = spawnSync(tar, ['-xf', archive, '-C', work], {
      stdio: 'inherit',
      windowsHide: true
    })
    if (result.status !== 0) {
      console.error('[cua-driver] 解压失败（需要系统自带的 tar）。')
      process.exit(1)
    }
    const [exe] = findFile(work, pin.file)
    if (!exe) {
      console.error(`[cua-driver] 压缩包里没有 ${pin.file}。`)
      process.exit(1)
    }
    const exeHash = sha256(exe)
    if (exeHash !== pin.sha256) {
      console.error(
        `[cua-driver] 拒绝：包里 ${pin.file} 的 SHA-256 是 ${exeHash}，清单要求 ${pin.sha256}。`
      )
      process.exit(1)
    }
    mkdirSync(targetDir, { recursive: true })
    copyFileSync(exe, target)
    for (const name of NOTICES) {
      const [file] = findFile(work, name)
      if (!file) {
        console.error(`[cua-driver] 压缩包里没有 ${name}。`)
        process.exit(1)
      }
      copyFileSync(file, join(targetDir, name))
    }
    console.log(`[cua-driver] 已放入 ${target}（${manifest.version}，SHA-256 已核对）。`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (args.includes('--check')) {
  const problem = verifyInstalled()
  if (problem) {
    console.error(`[cua-driver] ${problem}。运行 node scripts/fetch-cua-driver.mjs --download。`)
    process.exit(1)
  }
  console.log(`[cua-driver] ${target} 就绪（${manifest.version}）。`)
  process.exit(0)
}

const from = option('--from')
if (from) {
  const file = resolve(from)
  if (!existsSync(file)) {
    console.error(`[cua-driver] 找不到 ${file}`)
    process.exit(1)
  }
  installFromArchive(file)
  process.exit(0)
}

if (args.includes('--download')) {
  if (!verifyInstalled()) {
    console.log(`[cua-driver] ${target} 已是固定版本，不用下载。`)
    process.exit(0)
  }
  console.log(`[cua-driver] 下载 ${pin.url}`)
  const response = await fetch(pin.url, { redirect: 'follow' })
  if (!response.ok) {
    console.error(`[cua-driver] 下载失败：HTTP ${response.status}`)
    process.exit(1)
  }
  const work = mkdtempSync(join(tmpdir(), 'cua-driver-zip-'))
  const archive = join(work, pin.archive)
  writeFileSync(archive, Buffer.from(await response.arrayBuffer()))
  try {
    installFromArchive(archive)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  process.exit(0)
}

console.log('用法：node scripts/fetch-cua-driver.mjs --download | --from <官方 zip> | --check')
process.exit(2)
