// @vitest-environment node
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.unmock('better-sqlite3')
const visual = vi.hoisted(() => ({ installed: true, removed: false, encode: vi.fn() }))
vi.mock('./visualEncoder', () => ({
  visualRevision: 'rev',
  visualInstalled: () => visual.installed,
  visualRemoved: () => visual.removed,
  encodeVisual: visual.encode
}))
vi.mock('../workers/assetMeasureWorker?nodeWorker', () => ({
  default: () => {
    const worker = Object.assign(new EventEmitter(), {
      terminate: vi.fn(),
      postMessage: ({ rows, visual: images }: { rows: { assetKey: string }[]; visual: boolean }) =>
        setImmediate(() =>
          worker.emit(
            'message',
            rows.map((row) => ({
              facts: { zCm: 300 },
              ...(images ? { image: Buffer.from(row.assetKey), hash: 'h-' + row.assetKey } : {})
            }))
          )
        )
    })
    return worker
  }
}))

import Database from 'better-sqlite3'
import { applyVaultSchema } from '../vaultSchema'
import { indexConfig } from '../models/assetDiscoveryIndex'
import { discoveryStatus, warmDiscovery } from './assetDiscoveryJobs'

let db: Database.Database
const add = (key: string): void => {
  db.prepare("INSERT INTO assetData(assetKey,assetName,folderKey) VALUES(?,?,'root')").run(key, key)
}
const pictures = (): number =>
  (db.prepare('SELECT count(*) n FROM assetPictures').get() as { n: number }).n

beforeEach(() => {
  visual.installed = true
  visual.removed = false
  visual.encode
    .mockReset()
    .mockImplementation(async ({ images }: { images: string[] }) =>
      images.map(() => Buffer.alloc(4096))
    )
  db = new Database(':memory:')
  applyVaultSchema(db)
  db.exec("INSERT INTO assetFolder(folderKey,folderName,type) VALUES('root','Test','folder')")
  add('a')
  discoveryStatus(db, 'enable')
})
afterEach(() => db.close())

describe('图像索引', () => {
  it('在别的库里卸载过，打开这个库时停用并清掉向量，不报缺模型，暂停状态不变', async () => {
    await warmDiscovery(db)
    expect(pictures()).toBe(1)
    discoveryStatus(db, 'pause')
    visual.installed = false
    expect(discoveryStatus(db)).toMatchObject({ visual: true, error: 'modelMissing' })
    visual.removed = true
    expect(discoveryStatus(db)).toMatchObject({ visual: false, paused: true, error: undefined })
    expect(pictures()).toBe(0)
  })

  it('模型缺失期间导入的资产，装回模型后补算，已有的向量不重算', async () => {
    expect(await warmDiscovery(db)).toMatchObject({ pending: 0, images: 1 })
    visual.installed = false
    add('b')
    expect(await warmDiscovery(db)).toMatchObject({
      pending: 0,
      measured: 2,
      images: 1,
      error: 'modelMissing'
    })
    expect(pictures()).toBe(1)

    visual.installed = true
    visual.encode.mockClear()
    expect(await warmDiscovery(db)).toMatchObject({ pending: 0, images: 2, error: undefined })
    expect(visual.encode).toHaveBeenCalledOnce()
    expect(visual.encode.mock.calls[0][0].images).toHaveLength(1)
    expect(indexConfig(db).revision).toBe('rev')
  })

  it('编码器出错一次：尺寸照样入库，图文搜索不关，重新索引后补齐', async () => {
    visual.encode.mockRejectedValueOnce(new Error('modelTimeout'))
    expect(await warmDiscovery(db)).toMatchObject({ visual: true, error: 'modelFailed' })
    await vi.waitFor(() =>
      expect(discoveryStatus(db)).toMatchObject({ pending: 0, measured: 1, images: 0 })
    )
    expect(discoveryStatus(db)).toMatchObject({ visual: true, error: 'modelFailed' })

    discoveryStatus(db, 'rebuild')
    await warmDiscovery(db)
    await vi.waitFor(() =>
      expect(discoveryStatus(db)).toMatchObject({ pending: 0, images: 1, error: undefined })
    )
  })

  it('补算不会替用户取消暂停', () => {
    discoveryStatus(db, 'pause')
    db.prepare("UPDATE assetDiscoveryConfig SET revision='rev:incomplete'").run()
    expect(discoveryStatus(db)).toMatchObject({ paused: true, running: false })
  })
})
