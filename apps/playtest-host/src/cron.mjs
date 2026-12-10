/* eslint-disable @typescript-eslint/explicit-function-return-type -- Plain JavaScript executed directly by Workers. */
// 每小时跑一次：套餐到期的降级与续订后的恢复、到期删除、清理草稿和没人引用的文件。

// refreshAccount 存下最新套餐状态后会按它降级或恢复（account.mjs 的 applyPlan）
import { refreshAccount } from './account.mjs'
import { deleteGameRows } from './api.mjs'
import { limitsFor, nowSec } from './common.mjs'
import { collectMirrors } from './mirror.mjs'

const DAY = 24 * 60 * 60
const BATCH = 100

/** 套餐过期、没停的试玩还超过免费额度的人：先问一次 Box Plan（可能已经续订），再调整 */
async function downgradeExpired(env, now) {
  const { results } = await env.DB.prepare(
    'SELECT a.user_id AS user_id FROM accounts a WHERE a.paid_until <= ? AND ' +
      '(SELECT COUNT(*) FROM games g WHERE g.user_id = a.user_id AND g.suspended_at IS NULL) > ? LIMIT ?'
  )
    .bind(now, limitsFor(env, false).games, BATCH)
    .all()
  for (const row of results) await refreshAccount(env, row.user_id)
}

/** 有被停试玩的人：续订了就恢复。用户续订后不一定会打开 GDBox，所以这里主动问 */
async function restoreRenewed(env, now) {
  const { results } = await env.DB.prepare(
    'SELECT DISTINCT user_id FROM games WHERE suspended_at IS NOT NULL AND delete_after > ? LIMIT ?'
  )
    .bind(now, BATCH)
    .all()
  for (const row of results) await refreshAccount(env, row.user_id)
}

async function deleteExpired(env, now) {
  const { results } = await env.DB.prepare(
    'SELECT id FROM games WHERE delete_after IS NOT NULL AND delete_after <= ? LIMIT ?'
  )
    .bind(now, BATCH)
    .all()
  for (const row of results) await deleteGameRows(env, row.id)
}

/** 一天还没发布的草稿：多半是上传中途关了 GDBox */
async function deleteStaleDrafts(env, now) {
  const { results } = await env.DB.prepare(
    'SELECT id FROM versions WHERE published_at IS NULL AND created_at < ? LIMIT ?'
  )
    .bind(now - DAY, BATCH)
    .all()
  if (!results.length) return
  await env.DB.batch(
    results.flatMap((row) => [
      env.DB.prepare('DELETE FROM version_files WHERE version_id = ?').bind(row.id),
      env.DB.prepare('DELETE FROM versions WHERE id = ?').bind(row.id)
    ])
  )
}

async function abortStaleUploads(env, now) {
  const { results } = await env.DB.prepare(
    'SELECT upload_id, r2_key FROM pending_uploads WHERE created_at < ? LIMIT ?'
  )
    .bind(now - DAY, BATCH)
    .all()
  for (const row of results) {
    await env.FILES.resumeMultipartUpload(row.r2_key, row.upload_id)
      .abort()
      .catch(() => {})
    await env.FILES.delete(row.r2_key)
    await env.DB.prepare('DELETE FROM pending_uploads WHERE upload_id = ?')
      .bind(row.upload_id)
      .run()
  }
}

/** 没有任何版本引用的文件。留一天：刚传完、还没发布的也在这一类里 */
async function collectBlobs(env, now) {
  const { results } = await env.DB.prepare(
    'SELECT sha256, r2_key FROM blobs WHERE created_at < ? AND NOT EXISTS ' +
      '(SELECT 1 FROM version_files f WHERE f.sha256 = blobs.sha256) LIMIT ?'
  )
    .bind(now - DAY, BATCH * 5)
    .all()
  for (const row of results) {
    await env.FILES.delete(row.r2_key)
    await env.DB.prepare('DELETE FROM blobs WHERE sha256 = ?').bind(row.sha256).run()
  }
}

export async function runScheduled(env) {
  const now = nowSec(env)
  await downgradeExpired(env, now)
  await restoreRenewed(env, now)
  await deleteExpired(env, now)
  await deleteStaleDrafts(env, now)
  await abortStaleUploads(env, now)
  await collectBlobs(env, now)
  await collectMirrors(env, now)
}
