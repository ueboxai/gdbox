#!/usr/bin/env node
/**
 * 启动中转。环境变量：
 *
 * - `PORT`（默认 8790）、`HOST`（默认 127.0.0.1，放在反向代理后面）
 * - 校验主机二选一：
 *   - `RELAY_AUTH_URL`：拿主机带来的 key 当 Bearer 去 GET 这个地址，200 就放行。
 *     官方部署填 Box Plan 的清单地址（`<中转站>/v1/plan`），开了任一档的 Key 都能过
 *   - `RELAY_SHARED_SECRET`：自建时用，key 必须等于它
 * - `RELAY_MAX_HOSTS`（每个账号的主机数，默认 3）、`RELAY_MAX_CLIENTS`（每台主机的手机数，默认 10）
 */

import { createHash, timingSafeEqual } from 'node:crypto'

import { createRelayServer } from './relay.js'

const AUTH_CACHE_MS = 5 * 60_000

function authorizer(): (key: string) => Promise<string | null> {
  const url = process.env.RELAY_AUTH_URL?.trim()
  const secret = process.env.RELAY_SHARED_SECRET ?? ''
  const account = (key: string): string => createHash('sha256').update(key).digest('hex')

  if (url) {
    const cache = new Map<string, number>()
    return async (key) => {
      const id = account(key)
      if ((cache.get(id) ?? 0) > Date.now()) return id
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(10_000)
      })
      await res.body?.cancel()
      if (!res.ok) return null
      cache.set(id, Date.now() + AUTH_CACHE_MS)
      return id
    }
  }
  if (secret) {
    const expected = Buffer.from(secret)
    return async (key) => {
      const given = Buffer.from(key)
      return given.length === expected.length && timingSafeEqual(given, expected) ? 'shared' : null
    }
  }
  throw new Error('需要 RELAY_AUTH_URL 或 RELAY_SHARED_SECRET 其中一个')
}

const port = Number(process.env.PORT) || 8790
const host = process.env.HOST || '127.0.0.1'
const server = createRelayServer({
  authorize: authorizer(),
  maxHostsPerAccount: Number(process.env.RELAY_MAX_HOSTS) || 3,
  maxClientsPerHost: Number(process.env.RELAY_MAX_CLIENTS) || 10,
  log: (message) => console.log(`[relay] ${message}`)
})
server.listen(port, host, () => console.log(`[relay] listening on ${host}:${port}`))
