/* eslint-disable @typescript-eslint/explicit-function-return-type -- Plain JavaScript executed directly by Workers. */
// 身份和套餐都以 Box Plan（token.uebox.ai）为准，这里只缓存。
//
// - 用户请求带的是自己的 Box Plan Key：拿它问 /v1/playtest/account，得到 user_id 和套餐到期时间。
// - 定时任务手上没有用户的 Key：用服务密钥问 /v1/playtest/accounts/{id}。

import { ApiError, GRACE_SECONDS, limitsFor, nowSec, sha256Hex } from './common.mjs'

const KEY_TTL = 600

const planFetch = (env, path, headers) =>
  (env.fetch ?? fetch)(String(env.PLAN_ORIGIN).replace(/\/+$/, '') + path, { headers })

async function readAccount(response) {
  if (response.status === 401 || response.status === 404) return null
  if (!response.ok) throw new ApiError(502, 'plan_unavailable')
  const body = await response.json().catch(() => null)
  const userId = Number(body?.user_id)
  if (!Number.isInteger(userId) || userId <= 0) throw new ApiError(502, 'plan_unavailable')
  return { userId, paidUntil: Math.max(0, Math.floor(Number(body.paid_until) || 0)) }
}

async function saveAccount(env, account, keyHash) {
  const now = nowSec(env)
  const statements = [
    env.DB.prepare(
      'INSERT INTO accounts (user_id, paid_until, checked_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT (user_id) DO UPDATE SET paid_until = excluded.paid_until, checked_at = excluded.checked_at'
    ).bind(account.userId, account.paidUntil, now)
  ]
  if (keyHash) {
    statements.push(
      env.DB.prepare(
        'INSERT INTO api_keys (key_hash, user_id, checked_at) VALUES (?, ?, ?) ' +
          'ON CONFLICT (key_hash) DO UPDATE SET user_id = excluded.user_id, checked_at = excluded.checked_at'
      ).bind(keyHash, account.userId, now)
    )
  }
  await env.DB.batch(statements)
  await applyPlan(env, account)
}

/** 请求里的 Box Plan Key → { userId, paidUntil } */
export async function authenticate(request, env) {
  const header = request.headers.get('Authorization') || ''
  const key = header.replace(/^Bearer\s+/i, '').trim()
  if (!key) throw new ApiError(401, 'unauthorized')
  const keyHash = await sha256Hex(key)
  const cached = await env.DB.prepare(
    'SELECT k.user_id AS user_id, a.paid_until AS paid_until FROM api_keys k ' +
      'JOIN accounts a ON a.user_id = k.user_id WHERE k.key_hash = ? AND k.checked_at > ?'
  )
    .bind(keyHash, nowSec(env) - KEY_TTL)
    .first()
  if (cached) return { userId: cached.user_id, paidUntil: cached.paid_until }
  const account = await readAccount(
    await planFetch(env, '/v1/playtest/account', { Authorization: 'Bearer ' + key })
  )
  if (!account) throw new ApiError(401, 'unauthorized')
  await saveAccount(env, account, keyHash)
  return account
}

/** 定时任务用：按 user_id 重新问一次套餐。Box Plan 上没这个人了按没套餐算 */
export async function refreshAccount(env, userId) {
  const response = await planFetch(env, '/v1/playtest/accounts/' + userId, {
    Authorization: 'Bearer ' + env.PLAN_SERVICE_SECRET
  })
  const account = (await readAccount(response)) ?? { userId, paidUntil: 0 }
  await saveAccount(env, account, null)
  return account
}

export const isPaid = (env, account) => account.paidUntil > nowSec(env)

/**
 * 按刚确认的套餐状态调整这个人的试玩：
 * - 有套餐：7 天内被停的全部恢复，链接不变；
 * - 没套餐且没停的试玩超过免费额度：只留最近一次发布的，其余立刻停、7 天后删。
 */
export async function applyPlan(env, account) {
  const now = nowSec(env)
  if (isPaid(env, account)) {
    await env.DB.prepare(
      'UPDATE games SET suspended_at = NULL, delete_after = NULL ' +
        'WHERE user_id = ? AND suspended_at IS NOT NULL AND delete_after > ?'
    )
      .bind(account.userId, now)
      .run()
    return
  }
  const keep = limitsFor(env, false).games
  const { results } = await env.DB.prepare(
    // 留最近发布的那个；作者自己下架了的排在后面，免得留下一个打不开的、把能玩的停掉
    'SELECT id FROM games WHERE user_id = ? AND suspended_at IS NULL ' +
      'ORDER BY (paused_at IS NOT NULL), published_at DESC, created_at DESC'
  )
    .bind(account.userId)
    .all()
  const extra = results.slice(keep)
  if (!extra.length) return
  await env.DB.batch(
    extra.map((row) =>
      env.DB.prepare('UPDATE games SET suspended_at = ?, delete_after = ? WHERE id = ?').bind(
        now,
        now + GRACE_SECONDS,
        row.id
      )
    )
  )
}
