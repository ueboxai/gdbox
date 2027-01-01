// @vitest-environment node
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runLore, runLoreChecked } from './loreCli'
import { withLoreTargets } from './shadowCopy'

describe('Lore 0.16 targets', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'lore 工程-'))
    await mkdir(join(dir, '.lore'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('resolves files from the working tree even with a list inside .lore', async () => {
    await withLoreTargets(
      dir,
      ['Content\\场景 A\\树.uasset', 'Content/场景 A/树.ubulk'],
      async (file) => {
        expect(dirname(file)).toBe(join(dir, '.lore'))
        expect((await readFile(file, 'utf8')).split('\n')).toEqual([
          join(dir, 'Content', '场景 A', '树.uasset'),
          join(dir, 'Content', '场景 A', '树.ubulk'),
          ''
        ])
        return { stdout: 'Staged repository state' }
      }
    )
    expect(await readdir(join(dir, '.lore'))).toEqual([])
  })

  it('cleans up on command failure and propagates the error', async () => {
    const failed = vi.fn().mockRejectedValue(new Error('stage failed'))
    await expect(withLoreTargets(dir, ['Content/test'], failed)).rejects.toThrow('stage failed')
    expect(await readdir(join(dir, '.lore'))).toEqual([])
  })

  it('rejects a partial stage even when Lore returns exit code zero', async () => {
    const run = async (): Promise<{ code: number; stdout: string }> => ({
      code: 0,
      stdout: 'Staging file system changes\nIgnoring invalid path: Content/B\nStaged 1 file'
    })
    await expect(withLoreTargets(dir, ['Content/A', 'Content/B'], run)).rejects.toThrow(
      'Ignoring invalid path: Content/B'
    )
  })

  it.each(['../out', 'C:\\out', 'a\nb', 'a\rb', '.', ''])(
    'rejects invalid entry %j',
    async (path) => {
      const run = vi.fn()
      await expect(withLoreTargets(dir, [path], run)).rejects.toThrow('Invalid repository path')
      expect(run).not.toHaveBeenCalled()
    }
  )
})

describe('Lore CLI identity', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('passes only the current identity through the child environment and redacts output', async () => {
    vi.stubEnv('LORE_ACCESS_TOKEN', 'another-account')
    vi.stubEnv('LORE_IDENTITY_TOKEN', 'other-identity')
    vi.stubEnv('LORE_AUTH_MODE', 'oidc')
    const script = `
      const { LORE_IDENTITY_TOKEN, LORE_ACCESS_TOKEN, LORE_AUTH_MODE } = process.env
      console.log(JSON.stringify([process.argv.slice(1), LORE_IDENTITY_TOKEN, LORE_ACCESS_TOKEN, LORE_AUTH_MODE]))
      console.error(LORE_IDENTITY_TOKEN)
    `
    const result = await runLoreChecked(process.execPath, ['-e', script, '--'], {
      cwd: process.cwd(),
      identityToken: 'current-identity'
    })
    expect(JSON.parse(result.stdout)).toEqual([
      ['--non-interactive', '--no-pager'],
      '<token>',
      null,
      null
    ])
    expect(result.stderr.trim()).toBe('<token>')
    expect(process.env.LORE_IDENTITY_TOKEN).toBe('other-identity')
    expect(process.env.LORE_ACCESS_TOKEN).toBe('another-account')
  })

  it('does not fall back to a machine login when the identity is blank', async () => {
    await expect(
      runLore(process.execPath, ['--version'], { cwd: process.cwd(), identityToken: ' ' })
    ).rejects.toThrow('Empty Lore identity token')
  })
})
