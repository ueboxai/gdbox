/**
 * @vitest-environment node
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { MAX_UPLOAD_BYTES, RemoteUploads } from './remoteUploads'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'remote-uploads-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const b64 = (text: string): string => Buffer.from(text).toString('base64')

describe('RemoteUploads', () => {
  it('分片按顺序拼起来，大小对得上才算传完，之后按编号认回路径', async () => {
    const uploads = new RemoteUploads(dir)
    const begun = (await uploads.begin('../../evil/草图.png', 6, 'image/png')) as { id: string }
    expect(await uploads.chunk(begun.id, 0, b64('abc'))).toBeNull()
    expect(uploads.resolve(begun.id)).toBeNull()
    expect(await uploads.finish(begun.id)).toEqual({ error: 'incomplete' })
    expect(await uploads.chunk(begun.id, 2, b64('def'))).toBe('badRequest')
    expect(await uploads.chunk(begun.id, 1, b64('def'))).toBeNull()

    const done = await uploads.finish(begun.id)
    expect(done).toMatchObject({ name: '草图.png', mime: 'image/png', size: 6 })
    const path = (done as { path: string }).path
    expect(path.startsWith(dir)).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe('abcdef')
    expect(uploads.resolve(begun.id)?.path).toBe(path)
  })

  it('超过 50MB 不收；传的比报的多也不收', async () => {
    const uploads = new RemoteUploads(dir)
    expect(await uploads.begin('big.zip', MAX_UPLOAD_BYTES + 1, '')).toEqual({ error: 'tooLarge' })
    const begun = (await uploads.begin('a.txt', 2, 'text/plain')) as { id: string }
    expect(await uploads.chunk(begun.id, 0, b64('abc'))).toBe('tooLarge')
  })

  it('一天前的上传被清掉', async () => {
    let now = 0
    const uploads = new RemoteUploads(dir, () => now)
    const begun = (await uploads.begin('a.txt', 1, '')) as { id: string }
    await uploads.chunk(begun.id, 0, b64('x'))
    await uploads.finish(begun.id)
    now = 25 * 60 * 60_000
    await uploads.sweep()
    expect(uploads.resolve(begun.id)).toBeNull()
    expect(existsSync(join(dir, begun.id))).toBe(false)
  })
})
