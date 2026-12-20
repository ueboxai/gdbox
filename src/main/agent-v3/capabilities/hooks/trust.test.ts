/** @vitest-environment node */
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { listHookTrust, readHookTrust, resolveHookTrust, writeHookTrust } from './trust'

let dir: string
let file: string
const project = join('D:', 'Game')

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hook-trust-'))
  file = join(dir, 'hook-trust.json')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('resolveHookTrust', () => {
  it('没表过态就问一次并记下来，之后不再问', async () => {
    const confirm = vi.fn(async () => true)
    expect(await resolveHookTrust(file, project, ['python a.py'], confirm)).toBe('trusted')
    expect(await resolveHookTrust(file, project, ['python a.py'], confirm)).toBe('trusted')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledWith(project, ['python a.py'])
  })

  it('一批并行调用同时来，只弹一次', async () => {
    let answer: (value: boolean) => void = () => undefined
    const confirm = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)))
    const all = Promise.all([1, 2, 3].map(() => resolveHookTrust(file, project, [], confirm)))
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    answer(false)
    expect(await all).toEqual(['denied', 'denied', 'denied'])
  })

  it('没能问到（窗口关了）不记，下次再问；不给 confirm 就不问', async () => {
    expect(await resolveHookTrust(file, project, [], async () => undefined)).toBeUndefined()
    expect(await readHookTrust(file, project)).toBeUndefined()
    expect(await resolveHookTrust(file, project, [])).toBeUndefined()
  })
})

describe('listHookTrust / writeHookTrust', () => {
  it('列出表过态的工程；撤销后不再列出', async () => {
    await writeHookTrust(file, project, 'trusted')
    await writeHookTrust(file, join('E:', 'Other'), 'denied')
    expect((await listHookTrust(file)).map((item) => item.trust).sort()).toEqual([
      'denied',
      'trusted'
    ])

    const [first] = await listHookTrust(file)
    await writeHookTrust(file, first.projectRoot, undefined)
    expect(await listHookTrust(file)).toHaveLength(1)
  })
})
