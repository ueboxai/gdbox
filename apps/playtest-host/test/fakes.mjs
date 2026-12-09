/* eslint-disable @typescript-eslint/explicit-function-return-type -- Test fakes for the Worker. */
// 测试用的 D1（node:sqlite 内存库，跑真的 schema.sql）和 R2（内存）。只实现 Worker 用到的那几个方法。

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const SCHEMA = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8')

class Statement {
  constructor(db, sql, params = []) {
    this.db = db
    this.sql = sql
    this.params = params
  }
  bind(...params) {
    return new Statement(this.db, this.sql, params)
  }
  async first() {
    return this.db.prepare(this.sql).get(...this.params) ?? null
  }
  async all() {
    return { results: this.db.prepare(this.sql).all(...this.params) }
  }
  async run() {
    const info = this.db.prepare(this.sql).run(...this.params)
    return { meta: { changes: Number(info.changes) } }
  }
  runSync() {
    return this.db.prepare(this.sql).run(...this.params)
  }
}

export function fakeD1() {
  const db = new DatabaseSync(':memory:')
  db.exec(SCHEMA)
  return {
    raw: db,
    prepare: (sql) => new Statement(db, sql),
    async batch(statements) {
      db.exec('BEGIN')
      try {
        const out = statements.map((s) => ({ meta: { changes: Number(s.runSync().changes) } }))
        db.exec('COMMIT')
        return out
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
  }
}

const toBytes = async (body) => {
  if (body == null) return new Uint8Array()
  if (typeof body === 'string') return new TextEncoder().encode(body)
  if (body instanceof Uint8Array) return body
  return new Uint8Array(await new Response(body).arrayBuffer())
}

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')

const objectOf = (bytes) => ({
  size: bytes.length,
  get body() {
    return new Blob([bytes]).stream()
  },
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)
})

export function fakeR2() {
  const objects = new Map()
  const uploads = new Map()
  let nextUpload = 1
  return {
    objects,
    async put(key, body, options = {}) {
      const bytes = await toBytes(body)
      if (options.sha256 && sha(bytes) !== options.sha256) throw new Error('checksum mismatch')
      objects.set(key, bytes)
      return objectOf(bytes)
    },
    async get(key) {
      const bytes = objects.get(key)
      return bytes ? objectOf(bytes) : null
    },
    async delete(keys) {
      for (const key of [keys].flat()) objects.delete(key)
    },
    async createMultipartUpload(key) {
      const uploadId = 'u' + nextUpload++
      uploads.set(uploadId, { key, parts: new Map() })
      return { key, uploadId }
    },
    resumeMultipartUpload(key, uploadId) {
      return {
        async uploadPart(partNumber, body) {
          const upload = uploads.get(uploadId)
          const bytes = await toBytes(body)
          const etag = sha(bytes).slice(0, 16)
          upload.parts.set(partNumber, { bytes, etag })
          return { partNumber, etag }
        },
        async complete(parts) {
          const upload = uploads.get(uploadId)
          const chunks = parts.map((p) => {
            const part = upload.parts.get(p.partNumber)
            if (!part || part.etag !== p.etag) throw new Error('bad part')
            return part.bytes
          })
          const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
          let offset = 0
          for (const chunk of chunks) {
            bytes.set(chunk, offset)
            offset += chunk.length
          }
          objects.set(key, bytes)
          uploads.delete(uploadId)
          return objectOf(bytes)
        },
        async abort() {
          uploads.delete(uploadId)
        }
      }
    }
  }
}

/** 假的 Box Plan：key → { userId, paidUntil } */
export function fakePlan(accounts, secret = 'service-secret') {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push(url)
    const auth = init?.headers?.Authorization?.replace('Bearer ', '')
    const path = new URL(url).pathname
    let account = null
    if (path === '/v1/playtest/account') account = accounts.get(auth)
    const byId = /^\/v1\/playtest\/accounts\/(\d+)$/.exec(path)
    if (byId) {
      if (auth !== secret) return new Response(null, { status: 401 })
      account = [...accounts.values()].find((a) => a.userId === Number(byId[1]))
    }
    if (!account) return new Response(null, { status: 401 })
    return Response.json({ user_id: account.userId, paid_until: account.paidUntil })
  }
  return { fetch: fetchImpl, calls }
}

export const sha256 = sha
