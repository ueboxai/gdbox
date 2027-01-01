import type Database from 'better-sqlite3'
import type { Worker } from 'node:worker_threads'
import { dirname } from 'node:path'
import type { DiscoveryStatus, IndexAction } from '../../../shared/assetDiscovery'
import type { IndexFile, FileEvidence } from './assetMeasurements'
import {
  columns,
  indexConfig,
  initDiscoveryIndex,
  nextFiles,
  storeEvidence
} from '../models/assetDiscoveryIndex'
import {
  encodeVisual,
  visualInstalled,
  visualPackRoot,
  visualRemoved,
  visualRevision
} from './visualEncoder'
import { activateVisualForVault } from './visualPackReady'
import createWorker from '../workers/assetMeasureWorker?nodeWorker'

interface Job {
  pending?: Promise<void>
  worker?: Worker
  timer?: NodeJS.Timeout
  error?: string
  generation: number
}
/** 有资产没算图像向量就过了（模型缺失或出错）。模型能用时据此补算，已有的向量保留 */
const incompleteRevision = visualRevision + ':incomplete'
const jobs = new WeakMap<Database.Database, Job>()
const getJob = (db: Database.Database): Job => {
  let job = jobs.get(db)
  if (!job) {
    job = { generation: 0 }
    jobs.set(db, job)
  }
  return job
}

function measure(
  job: Job,
  root: string,
  rows: IndexFile[],
  visual: boolean
): Promise<FileEvidence[]> {
  const worker = (job.worker ??= createWorker({}))
  return new Promise((resolve, reject) => {
    function finish(batch?: FileEvidence[]): void {
      worker.off('message', onData)
      worker.off('error', onError)
      worker.off('exit', onError)
      if (batch?.length === rows.length) resolve(batch)
      else reject(new Error('readFailed'))
    }
    const onError = (): void => finish()
    const onData = (batch: FileEvidence[]): void => finish(batch)
    worker.once('message', onData)
    worker.once('error', onError)
    worker.once('exit', onError)
    worker.postMessage({ root, rows, visual })
  })
}

async function processBatch(db: Database.Database, job: Job): Promise<boolean> {
  const epoch = job.generation
  const cfg = indexConfig(db)
  if (cfg.paused || job.error === 'readFailed') return false
  // 模型出错后本次运行只量尺寸，用户重新索引或下次打开库再试
  const visual = Boolean(cfg.visual) && job.error !== 'modelFailed' && visualInstalled()
  const skipImages = (): void => {
    db.prepare('UPDATE assetDiscoveryConfig SET revision=? WHERE visual=1 AND revision=?').run(
      incompleteRevision,
      visualRevision
    )
  }
  const rows = nextFiles(db, visual ? 8 : 24)
  if (!rows.length) {
    if (job.worker)
      db.exec(
        'DELETE FROM assetPictures WHERE NOT EXISTS (SELECT 1 FROM assetFacts f WHERE f.hash=assetPictures.hash)'
      )
    return false
  }
  const items = await measure(job, dirname(db.name), rows, visual)
  if (!db.open || epoch !== job.generation) return false
  const vectors = new Map<string, Buffer>()
  if (visual) {
    const seen = db.prepare('SELECT 1 FROM assetPictures WHERE hash=?')
    const missing = new Map<string, string>()
    for (const item of items) {
      if (item.hash && item.image && !seen.get(item.hash))
        missing.set(item.hash, Buffer.from(item.image).toString('base64'))
    }
    if (missing.size) {
      // Publish dimensions before the cold encoder starts. Keep these rows queued until
      // the image transaction commits, so a pause or exit cannot lose unfinished work.
      const save = db.prepare(
        `UPDATE assetFacts SET ${columns.map((name) => name + '=?').join(',')}
         WHERE assetId=? AND assetKey=? AND version=? AND priority>0`
      )
      db.transaction(() => {
        rows.forEach((row, i) => {
          save.run(
            ...columns.map((name) => items[i].facts[name] ?? null),
            row.id,
            row.assetKey,
            row.version
          )
        })
      })()
      try {
        const batch = await encodeVisual({ images: [...missing.values()] })
        let i = 0
        for (const key of missing.keys()) {
          const bytes = batch[i++]
          if (bytes) vectors.set(key, bytes)
          else for (const item of items) if (item.hash === key) item.hash = undefined
        }
      } catch {
        if (db.open && epoch === job.generation) {
          // Save the technical readings even when the optional encoder failed.
          for (const item of items) if (item.hash && missing.has(item.hash)) item.hash = undefined
          storeEvidence(db, rows, items, vectors, true)
          skipImages()
          job.error = 'modelFailed'
          return true
        }
        return false
      }
    }
  }
  if (!db.open || epoch !== job.generation) return false
  storeEvidence(db, rows, items, vectors, visual)
  if (!visual) skipImages()
  return true
}

/** A single writer per live vault. Worker holds no vault connection. */
function pump(db: Database.Database, job: Job): void {
  clearTimeout(job.timer)
  job.timer = undefined
  if (job.pending || !db.open || job.error === 'readFailed') return
  let more = false
  job.pending = processBatch(db, job)
    .then((result) => {
      more = result
    })
    .catch((error) => {
      if (db.open) {
        job.error = 'readFailed'
        console.warn('[asset discovery]', error)
      }
    })
    .finally(() => {
      job.pending = undefined
      if (!more || !db.open) {
        void job.worker?.terminate()
        job.worker = undefined
      }
      if (db.open && job.error !== 'readFailed' && !indexConfig(db).paused) {
        job.timer = setTimeout(() => pump(db, job), more ? 30 : 5000)
        job.timer.unref()
      }
    })
}

/** 打开本地库或安装完成时，优先处理该库主动发起的安装。其他库只恢复已有索引。 */
export function resumeDiscovery(db: Database.Database, vaultId: string): void {
  const activated = activateVisualForVault(visualPackRoot, vaultId, () =>
    discoveryStatus(db, 'enable')
  )
  if (
    !activated &&
    db.prepare("SELECT 1 FROM sqlite_master WHERE name='assetDiscoveryConfig'").get()
  )
    discoveryStatus(db)
}

export function discoveryStatus(
  db: Database.Database,
  action: IndexAction = 'status'
): DiscoveryStatus {
  initDiscoveryIndex(db)
  const job = getJob(db)
  const cfg = indexConfig(db)
  const installed = visualInstalled()
  const stale =
    Boolean(cfg.visual) &&
    installed &&
    cfg.revision !== visualRevision &&
    (action !== 'status' || job.error !== 'modelFailed')
  const removed = Boolean(cfg.visual) && !installed && visualRemoved()
  if (action !== 'status' || stale || removed) {
    if (action === 'enable' && !installed) throw new Error('modelMissing')
    job.generation++
    job.error = undefined
    db.transaction(() => {
      if (action === 'enable' || stale) {
        db.prepare('UPDATE assetDiscoveryConfig SET visual=1,revision=?').run(visualRevision)
        if (!cfg.revision?.startsWith(visualRevision)) db.exec('DELETE FROM assetPictures')
        db.exec(
          'UPDATE assetFacts SET priority=max(1,priority),version=version+1 WHERE hash IS NULL OR NOT EXISTS (SELECT 1 FROM assetPictures p WHERE p.hash=assetFacts.hash)'
        )
      }
      if (action === 'disable' || removed) {
        db.exec(
          'UPDATE assetDiscoveryConfig SET visual=0; DELETE FROM assetPictures; UPDATE assetFacts SET hash=NULL WHERE hash IS NOT NULL'
        )
      }
      if (action === 'rebuild') {
        db.exec('UPDATE assetFacts SET priority=max(1,priority),version=version+1')
      }
      if (action !== 'status')
        db.prepare('UPDATE assetDiscoveryConfig SET paused=?').run(Number(action === 'pause'))
    })()
  }
  const current = indexConfig(db)
  if ((!current.paused && !job.timer && !job.pending) || action !== 'status') pump(db, job)
  const counts = db
    .prepare(
      `SELECT count(*) FILTER(WHERE priority>0) pending,
    count(*) FILTER(WHERE priority=0 AND (zCm IS NOT NULL OR pixels IS NOT NULL)) measured,
    count(*) FILTER(WHERE priority=0 AND zCm IS NULL AND pixels IS NULL) missing,
    count(*) FILTER(WHERE priority=0 AND hash IS NOT NULL) images FROM assetFacts`
    )
    .get() as Pick<DiscoveryStatus, 'measured' | 'images' | 'pending' | 'missing'>
  return {
    ...counts,
    installed,
    paused: Boolean(current.paused),
    visual: Boolean(current.visual),
    running: !current.paused && job.error !== 'readFailed' && Boolean(counts.pending),
    error: job.error ?? (current.visual && !installed ? 'modelMissing' : undefined)
  }
}

export async function warmDiscovery(db: Database.Database): Promise<DiscoveryStatus> {
  const start = discoveryStatus(db)
  if (!start.running) return start
  const job = getJob(db)
  // Cover small imports on the first search. Large libraries remain searchable while warming.
  const until = Date.now() + 2500
  do {
    pump(db, job)
    if (!job.pending) break
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        job.pending,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.max(1, until - Date.now()))
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  } while (
    db.open &&
    !job.error &&
    Date.now() < until &&
    !indexConfig(db).paused &&
    nextFiles(db, 1).length
  )
  if (!db.open) throw new Error('vaultClosed')
  return discoveryStatus(db)
}
