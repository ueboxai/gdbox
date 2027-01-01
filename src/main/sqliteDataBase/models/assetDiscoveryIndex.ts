import type Database from 'better-sqlite3'
import type { AssetFacts } from '../../../shared/assetDiscovery'
import type { IndexFile, FileEvidence } from '../services/assetMeasurements'

/** Same ranker on the worker and in memory. Never use a client-supplied SQL identifier. */
export const columns = [
  'xCm',
  'yCm',
  'zCm',
  'triangles',
  'materials',
  'lods',
  'vertices',
  'collisions',
  'nanite',
  'pixels'
] as const
export const factsSql = columns.map((name) => 'f.' + name).join(',')
export function factsOf(row: Record<string, unknown>): AssetFacts {
  const facts: AssetFacts = {}
  for (const field of columns) if (typeof row[field] === 'number') facts[field] = row[field]
  return facts
}

// One row per asset. A new generation invalidates in-flight reads, even for INSERT OR REPLACE.
export function initDiscoveryIndex(db: Database.Database): void {
  const active = db.prepare("SELECT 1 FROM sqlite_master WHERE name='assetFacts'").get()
  if (active) return
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS assetFacts(
        assetKey TEXT PRIMARY KEY, assetId INTEGER UNIQUE, version INTEGER NOT NULL DEFAULT (random() % 4503599627370496),
        priority INTEGER NOT NULL, ${columns.map((k) => k + ' INTEGER').join(',')}, hash TEXT
      );
      CREATE INDEX IF NOT EXISTS assetFacts_pending ON assetFacts(priority,assetId) WHERE priority>0;
      CREATE INDEX IF NOT EXISTS assetFacts_height ON assetFacts(zCm) WHERE zCm IS NOT NULL;
      CREATE INDEX IF NOT EXISTS assetFacts_hash ON assetFacts(hash) WHERE hash IS NOT NULL;
      CREATE TABLE IF NOT EXISTS assetPictures(hash TEXT PRIMARY KEY, vector BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS assetDiscoveryConfig(
        id INTEGER PRIMARY KEY CHECK(id=1),visual INTEGER DEFAULT 0, paused INTEGER DEFAULT 0,revision TEXT
      );
      INSERT OR IGNORE INTO assetDiscoveryConfig(id) VALUES(1);
      CREATE TRIGGER IF NOT EXISTS discovery_insert AFTER INSERT ON assetData BEGIN
        DELETE FROM assetFacts WHERE assetKey=new.assetKey OR assetId=new.id;
        INSERT INTO assetFacts(assetKey,assetId,priority)
        SELECT new.assetKey,new.id,3 WHERE new.isDelete=0;
      END;
      CREATE TRIGGER IF NOT EXISTS discovery_update AFTER UPDATE OF filePath,originPath,fileMd5,
        imgLocalPath,customPoster,modifiedTime,fileSize,isDelete,assetKey ON assetData
      WHEN old.filePath IS NOT new.filePath OR old.originPath IS NOT new.originPath OR
        old.fileMd5 IS NOT new.fileMd5 OR old.imgLocalPath IS NOT new.imgLocalPath OR
        old.customPoster IS NOT new.customPoster OR old.modifiedTime IS NOT new.modifiedTime OR
        old.fileSize IS NOT new.fileSize OR old.isDelete IS NOT new.isDelete OR old.assetKey IS NOT new.assetKey
      BEGIN
        UPDATE assetFacts SET assetKey=new.assetKey,priority=3,version=version+1,hash=NULL,
          ${columns.map((k) => k + '=NULL').join(',')} WHERE assetId=old.id;
        DELETE FROM assetFacts WHERE assetId=old.id AND new.isDelete=1;
        INSERT OR IGNORE INTO assetFacts(assetKey,assetId,priority)
          SELECT new.assetKey,new.id,3 WHERE new.isDelete=0;
      END;
      CREATE TRIGGER IF NOT EXISTS discovery_delete AFTER DELETE ON assetData BEGIN
        DELETE FROM assetFacts WHERE assetId=old.id;
      END;
      CREATE TRIGGER IF NOT EXISTS discovery_picture_delete AFTER DELETE ON assetFacts
      WHEN old.hash IS NOT NULL BEGIN
        DELETE FROM assetPictures WHERE hash=old.hash AND NOT EXISTS (SELECT 1 FROM assetFacts WHERE hash=old.hash);
      END;
      INSERT OR IGNORE INTO assetFacts(assetKey,assetId,priority)
        SELECT assetKey,id,CASE WHEN filePath LIKE '%.glb' OR filePath LIKE '%.gltf' THEN 2 ELSE 1 END
        FROM assetData WHERE isDelete=0;
    `)
  })()
}
export function indexConfig(db: Database.Database): {
  visual: number
  paused: number
  revision: string | null
} {
  return db.prepare('SELECT * FROM assetDiscoveryConfig WHERE id=1').get() as {
    visual: number
    paused: number
    revision: string | null
  }
}
export function nextFiles(db: Database.Database, limit: number): IndexFile[] {
  return db
    .prepare(
      `SELECT ad.id,ad.assetKey,ad.assetName,ad.filePath,ad.originPath,ad.imgLocalPath,ad.customPoster,f.version,f.priority
    FROM assetFacts f JOIN assetData ad ON ad.id=f.assetId WHERE f.priority>0 AND ad.isDelete=0
    ORDER BY f.priority DESC,f.assetId DESC LIMIT ?`
    )
    .all(limit) as IndexFile[]
}
export function storeEvidence(
  db: Database.Database,
  rows: IndexFile[],
  items: FileEvidence[],
  vectors: Map<string, Buffer>,
  visual: boolean
): void {
  const write =
    db.prepare(`UPDATE assetFacts SET ${columns.map((k) => k + '=?').join(',')},hash=?,priority=0
      WHERE assetId=? AND assetKey=? AND version=? AND priority>0`)
  const insert = db.prepare('INSERT OR IGNORE INTO assetPictures(hash,vector) VALUES(?,?)')
  db.transaction(() => {
    for (const [i, row] of rows.entries()) {
      const { facts, hash } = items[i]
      const bytes = hash && vectors.get(hash)
      const changed = write.run(
        ...columns.map((k) => facts[k] ?? null),
        visual ? (hash ?? null) : null,
        row.id,
        row.assetKey,
        row.version
      )
      if (changed.changes && bytes) insert.run(hash, bytes)
    }
  })()
}
export function cachedPicture(db: Database.Database, key: string): Buffer | undefined {
  const row = db
    .prepare(
      `SELECT p.vector FROM assetFacts f JOIN assetPictures p ON f.hash=p.hash WHERE f.assetKey=? AND f.priority=0`
    )
    .get(key) as { vector: Buffer } | undefined
  return row?.vector
}
