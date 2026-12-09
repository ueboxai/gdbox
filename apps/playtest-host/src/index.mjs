/* eslint-disable @typescript-eslint/explicit-function-return-type -- Plain JavaScript executed directly by Workers. */
// GDBox 试玩托管。一个 Worker 两个入口：
// - API_HOST（如 playtest.uebox.ai）：GDBox 调的管理接口，和导出模板镜像；
// - PLAY_DOMAIN 及其子域名：试玩页面。独立注册的域名，不放在 uebox.ai 下。

import { handleApi } from './api.mjs'
import { ApiError, errorResponse, hashStream, json } from './common.mjs'
import { runScheduled } from './cron.mjs'
import { handlePlay } from './play.mjs'

export async function handle(request, env, ctx, hash = hashStream) {
  const url = new URL(request.url)
  const host = url.hostname
  try {
    if (host === env.PLAY_DOMAIN || host.endsWith('.' + env.PLAY_DOMAIN)) {
      return await handlePlay(request, env, ctx, host)
    }
    if (host === env.API_HOST) {
      return (
        (await handleApi(request, env, url.pathname, hash)) ??
        json({ error: { code: 'not_found' } }, 404)
      )
    }
    return new Response(null, { status: 404 })
  } catch (error) {
    if (error instanceof ApiError) return errorResponse(error)
    console.error(error)
    return json({ error: { code: 'internal_error' } }, 500)
  }
}

export default {
  fetch: (request, env, ctx) => handle(request, env, ctx),
  scheduled: (_event, env, ctx) => ctx.waitUntil(runScheduled(env))
}
