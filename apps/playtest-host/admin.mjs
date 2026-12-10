#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type -- Plain JavaScript CLI run directly by Node. */
/**
 * 运营用的命令：看最近发布了什么、按链接下架或恢复。直接改线上 D1，经 wrangler 执行。
 *
 *   node apps/playtest-host/admin.mjs recent [条数]
 *   node apps/playtest-host/admin.mjs takedown <试玩链接> <原因>
 *   node apps/playtest-host/admin.mjs restore <试玩链接>
 *
 * 下架后链接打不开，作者在 GDBox 的发布弹窗和助手那里看到原因；恢复把原因清掉。
 * 部署用的 wrangler.toml 默认读 ~/.gdbox-playtest/wrangler.toml，可用 --config 指定。
 * wrangler 在这个仓库里跑会撞上依赖覆盖（EOVERRIDE），所以在配置文件所在目录里跑。
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const WRANGLER = 'wrangler@4.171.0'
const DATABASE = 'gdbox-playtest-host'

const args = process.argv.slice(2)
const configAt = args.indexOf('--config')
const config = resolve(
  configAt >= 0 ? args.splice(configAt, 2)[1] : join(homedir(), '.gdbox-playtest', 'wrangler.toml')
)
const [command, ...rest] = args

function fail(message) {
  console.error(message)
  process.exit(1)
}

/** 链接或子域名 → 26 位随机串；对不上格式就不往 SQL 里拼 */
function hostOf(link) {
  const label = String(link ?? '')
    .replace(/^https?:\/\//, '')
    .split(/[./]/)[0]
  if (!/^[a-z2-7]{26}$/.test(label)) fail(`看不出是哪个试玩：${link}`)
  return label
}

const quote = (text) => `'${String(text).replace(/'/g, "''")}'`

function sql(statement) {
  if (!existsSync(config)) fail(`找不到部署配置 ${config}，用 --config 指定`)
  // Windows 上 npx 是 .cmd，要经 shell 跑，而 shell 会把 SQL 按空格拆开；直接用 node 跑 npm 自带的 npx-cli.js
  const npxCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js')
  const [program, prefix] = existsSync(npxCli) ? [process.execPath, [npxCli]] : ['npx', []]
  const run = spawnSync(
    program,
    [
      ...prefix,
      '--yes',
      WRANGLER,
      'd1',
      'execute',
      DATABASE,
      '--remote',
      '--json',
      '--config',
      config,
      '--command',
      statement
    ],
    { cwd: dirname(config), encoding: 'utf8' }
  )
  if (run.status !== 0) fail(run.stderr || run.stdout)
  const start = run.stdout.indexOf('[')
  return JSON.parse(run.stdout.slice(start))[0]?.results ?? []
}

const when = (seconds) => (seconds ? new Date(seconds * 1000).toISOString().slice(0, 16) : '-')

function recent(limit) {
  const n = Math.min(Math.max(Number(limit) || 30, 1), 500)
  const rows = sql(
    'SELECT g.host, g.title, g.user_id, g.published_at, g.paused_at, g.suspended_at, g.takedown_reason, ' +
      '(SELECT COALESCE(SUM(n), 0) FROM plays p WHERE p.game_id = g.id) AS plays ' +
      `FROM games g ORDER BY g.published_at DESC LIMIT ${n}`
  )
  for (const row of rows) {
    const state = row.takedown_reason
      ? `已下架：${row.takedown_reason}`
      : row.suspended_at
        ? '套餐到期已停'
        : row.paused_at
          ? '作者已下架'
          : '在线'
    console.log(
      `${when(row.published_at)}  ${row.host}  用户 ${row.user_id}  打开 ${row.plays}  ${state}  ${row.title}`
    )
  }
  if (!rows.length) console.log('还没有试玩')
}

function setTakedown(link, reason) {
  const host = hostOf(link)
  const value = reason === null ? 'NULL' : quote(reason)
  sql(`UPDATE games SET takedown_reason = ${value} WHERE host = ${quote(host)}`)
  const [row] = sql(`SELECT title, takedown_reason FROM games WHERE host = ${quote(host)}`)
  if (!row) fail(`没有这个试玩：${host}`)
  console.log(
    row.takedown_reason
      ? `已下架「${row.title}」：${row.takedown_reason}。国内镜像里它独占的文件在下一次定时任务（一小时内）删掉`
      : `已恢复「${row.title}」`
  )
}

switch (command) {
  case 'recent':
    recent(rest[0])
    break
  case 'takedown':
    if (!rest[1]) fail('用法：admin.mjs takedown <试玩链接> <原因>')
    setTakedown(rest[0], rest.slice(1).join(' '))
    break
  case 'restore':
    setTakedown(rest[0], null)
    break
  default:
    fail(
      '用法：\n  admin.mjs recent [条数]\n  admin.mjs takedown <试玩链接> <原因>\n  admin.mjs restore <试玩链接>'
    )
}
