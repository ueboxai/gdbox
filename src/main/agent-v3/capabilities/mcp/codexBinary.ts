/** Where a Codex executable can live on this machine. */
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)

/** Existing executables, in lookup order. Several can coexist with different versions. */
export async function codexCandidates(): Promise<string[]> {
  const windows = process.platform === 'win32'
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
  const candidates = dirs.map((dir) => join(dir, windows ? 'codex.exe' : 'codex'))
  if (windows) {
    // The Windows desktop app and the npm distribution can coexist, with different versions.
    if (process.env.LOCALAPPDATA)
      candidates.push(join(process.env.LOCALAPPDATA, 'OpenAI/Codex/bin/codex.exe'))
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
    const vendor = (arch === 'arm64' ? 'aarch64' : 'x86_64') + '-pc-windows-msvc'
    for (const dir of dirs) {
      candidates.push(
        join(
          dir,
          'node_modules/@openai/codex/node_modules/@openai',
          'codex-win32-' + arch,
          'vendor',
          vendor,
          'bin/codex.exe'
        )
      )
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Codex.app/Contents/Resources/codex',
      '/opt/homebrew/bin/codex',
      '/usr/local/bin/codex'
    )
  }

  // The desktop Store installation may bundle a newer CLI than the launcher in LocalAppData.
  if (windows && process.env.SystemRoot) {
    try {
      const { stdout } = await execute(
        join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-AppxPackage -Name OpenAI.Codex).InstallLocation'
        ],
        { cwd: homedir(), windowsHide: true, timeout: 8000 }
      )
      if (isAbsolute(stdout.trim())) candidates.push(join(stdout.trim(), 'app/resources/codex.exe'))
    } catch {
      // The Store is optional.
    }
  }

  const found: string[] = []
  for (const file of new Set(candidates)) {
    if (
      await fs.access(file).then(
        () => true,
        () => false
      )
    )
      found.push(file)
  }
  return found
}

function versionParts(output: string): number[] {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(output)
  return match ? match.slice(1).map(Number) : []
}

function isNewer(a: number[], b: number[]): boolean {
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index] > b[index]
  }
  return false
}

/**
 * The newest Codex that actually starts. An older one may be unable to read chats
 * the newer one has written, so lookup order is not a good enough tiebreaker.
 */
export async function newestCodex(
  candidates: () => Promise<string[]> = codexCandidates,
  version: (file: string) => Promise<string> = async (file) =>
    (await execute(file, ['--version'], { windowsHide: true, timeout: 10_000 })).stdout
): Promise<string | null> {
  const probed = await Promise.all(
    (await candidates()).map(async (file) => ({
      file,
      parts: versionParts(await version(file).catch(() => ''))
    }))
  )
  let best: (typeof probed)[number] | null = null
  for (const item of probed) {
    if (item.parts.length === 3 && (!best || isNewer(item.parts, best.parts))) best = item
  }
  return best?.file ?? null
}
