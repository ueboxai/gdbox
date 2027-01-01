import { parentPort } from 'node:worker_threads'
import { measureFile, type IndexFile, type FileEvidence } from '../services/assetMeasurements'

// No database or Electron imports here. A corrupt package must not block other assets.
parentPort?.on(
  'message',
  async ({ root, rows, visual }: { root: string; rows: IndexFile[]; visual: boolean }) => {
    const batch: FileEvidence[] = []
    for (const row of rows) {
      try {
        batch.push(await measureFile(root, row, visual))
      } catch {
        batch.push({ facts: {} })
      }
    }
    parentPort?.postMessage(batch)
  }
)
