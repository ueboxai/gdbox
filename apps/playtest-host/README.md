# 试玩托管（playtest-host）

GDBox「发布试玩」的服务端：一个 Cloudflare Worker，D1 记元数据，R2 存文件。设计见
[云端工作台设计 第 12 节](../../docs/云端工作台设计-2026-12-08.md)。

- 身份和套餐以 Box Plan（token.uebox.ai，new-api 改版）为准。GDBox 带用户自己的 Box Plan Key 调接口，
  Worker 拿它问 Box Plan 的 `GET /v1/playtest/account`；定时任务用服务密钥问 `GET /v1/playtest/accounts/{id}`。
- 免费用户 1 个试玩、每个 100 MB；有套餐 10 个、每个 500 MB。每个试玩留最近 5 个版本。
- 套餐到期：最近一次发布的那个照常能玩；其余立刻停，7 天内续订全部恢复，过了 7 天删除。
- 文件按 SHA-256 去重存，同一份引擎文件所有人共用；所以每个文件都要校验哈希才登记。

## 接口

管理接口在 `API_HOST` 下，都要 `Authorization: Bearer <Box Plan Key>`。出错统一回
`{"error": {"code": "...", ...}}`。

| 方法与路径                                                                          | 做什么                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/playtests`                                                                 | `{tier, paid_until, limits: {games, bytes}, rules: {version, url, accepted}, games: [game]}`                                                                                                                      |
| `POST /v1/rules` `{version}`                                                        | 同意这一版《试玩发布规范》（`<PLAY_DOMAIN>/rules`）。没同意当前版本时，建试玩和发版本回 403 `rules_required {version, url}`                                                                                       |
| `POST /v1/playtests` `{project_key, title}`                                         | 建一个试玩；同一个 `project_key` 已有就返回那个。超过个数回 403 `games_limit {limit}`                                                                                                                             |
| `POST /v1/playtests/{id}/versions` `{files: [{name, size, sha256}], label?, note?}` | 登记一个草稿版本，回 `{version: {id, bytes}, missing: [sha256], part_bytes}`。超大小回 413 `too_large {limit, bytes}`；一小时内发布超过 `PUBLISHES_PER_HOUR`（默认 30）回 429 `rate_limited {limit, retry_after}` |
| `PUT /v1/blobs/{sha256}`                                                            | 上传 `missing` 里的一个文件（不超过 `part_bytes`），R2 按哈希校验                                                                                                                                                 |
| `POST /v1/blobs/{sha256}/uploads`                                                   | 大文件分片上传开始，回 `{upload_id, part_bytes}`，已存在回 `{exists: true}`                                                                                                                                       |
| `PUT /v1/blobs/{sha256}/uploads/{upload_id}/{n}`                                    | 第 n 片（从 1 开始），回 `{part_number, etag}`                                                                                                                                                                    |
| `POST /v1/blobs/{sha256}/uploads/{upload_id}/complete` `{parts}`                    | 拼好后读回来校验哈希                                                                                                                                                                                              |
| `POST /v1/playtests/{id}/versions/{vid}/publish`                                    | 设为当前版本，下架着的一并重新上架；缺文件回 409 `missing_files {names}`                                                                                                                                          |
| `POST /v1/playtests/{id}/rollback` `{version}`                                      | 回滚到保留的某个版本                                                                                                                                                                                              |
| `POST /v1/playtests/{id}/rotate`                                                    | 换链接，旧链接立刻失效                                                                                                                                                                                            |
| `POST /v1/playtests/{id}/pause`、`/resume`                                          | 下架 / 重新上架：链接打不开，版本留着，仍占名额                                                                                                                                                                   |
| `DELETE /v1/playtests/{id}`                                                         | 删除：删掉全部版本和打开次数，腾出名额                                                                                                                                                                            |
| `GET /v1/templates/{godot 版本}/web_nothreads_release.zip`                          | 单线程网页导出模板（不要鉴权），版本写 `godot --version` 的前两段，如 `4.6.1.stable`                                                                                                                              |

`game`：`{id, project_key, title, url, status, live_version, published_at, delete_after, takedown_reason, plays: {total, last_7_days}, versions: [{id, published_at, bytes, label, note, live}]}`，
`status` 是 `live` / `empty`（还没发布过）/ `paused`（作者下架）/ `suspended`（套餐到期被停）/ `taken_down`（被运营下架）。
`plays` 是游戏包 `index.pck` 被加载的次数，按 UTC 日期分天；只取网页的链接预览不算。

只收 Godot 网页导出的文件：名字以 `index.` 开头，后缀 html / js / wasm / pck / png / jpg，
`index.html`、`index.js`、`index.wasm`、`index.pck` 必须有。

试玩页面：`https://<26 位随机串>.<PLAY_DOMAIN>/`。每个试玩一个子域名，存档按来源隔开。
网页里加上分享卡片标签（`og:title`、有 `index.cover.jpg` 时加 `og:image`），QQ、Discord、Telegram 能显示成卡片；微信不读。

## 国内镜像

Cloudflare 到大陆很慢（2026-12-10 小米真机实测 9 MB 引擎 133 秒），大陆玩家改从国内对象存储下载 `index.wasm` 和 `index.pck`（`src/mirror.mjs`）：

1. GDBox 发布完把文件 gzip，调 `POST /v1/mirror/{sha256}` `{bytes: gzip 后的大小}`：已有回 `{exists: true}`，没配镜像回 `{enabled: false}`，否则回一次性的临时上传地址 `{upload_id, url}`。只给自己试玩里的这两种文件开；地址签了内容长度，只能传申报的大小（不能比原文件大多少）。
2. GDBox 把文件 gzip 后 PUT 到这个地址（作者在国内，直传快；Cloudflare 往国内上传 10 MB 要 80 秒）。
3. `POST /v1/mirror/{sha256}/{upload_id}/complete`：服务端从国内桶下载回来解压、核对 SHA-256，对上了才在桶内复制到正式位置 `b/<sha256>`（`Content-Encoding: gzip`，长缓存）。正式位置只有服务端写，所以按内容共用也不会被掉包。
4. 网页按 `request.cf.country === 'CN'` 多一段脚本，把这两个文件的下载换到镜像；8 秒没回应或出错就退回原地址。

大陆玩家的游戏包从镜像下载，不经过 Worker，网页里的脚本下载完后 `POST /__play` 记一次打开。

没人引用的镜像（一天后）、只被下架试玩引用的镜像（下一次定时任务）和一小时没核对完的临时上传由定时任务删掉。

## 部署

```bash
npx wrangler d1 create gdbox-playtest-host          # 把 id 填进 wrangler.toml
npx wrangler d1 execute gdbox-playtest-host --remote --file schema.sql
npx wrangler r2 bucket create gdbox-playtest-host
npx wrangler secret put PLAN_SERVICE_SECRET     # 和 new-api 的 BOX_PLAYTEST_SECRET 同一个值
npx wrangler deploy
```

- `PLAY_DOMAIN` 要先接进 Cloudflare，DNS 里加一条 `*`：AAAA 记录、内容 `100::`、开启代理。根域名由 `custom_domain` 自动建，别手动加。通配子域名证书用默认的 Universal SSL 就行。
- R2 桶加一条生命周期规则：未完成的分片上传 1 天后中止。
- 下架、恢复、看最近发布：`node apps/playtest-host/admin.mjs recent | takedown <链接> <原因> | restore <链接>`（读 `~/.gdbox-playtest/wrangler.toml`）。作者在 GDBox 里看到原因。
- 已部署的库升级：`migrations/` 下的文件按编号各跑一次（`npx wrangler d1 execute gdbox-playtest-host --remote --file migrations/<文件>`）。
- 线上日志：Cloudflare 后台 Workers → gdbox-playtest-host → Logs（`[observability]` 已开）。

## 测试

`pnpm exec vitest run apps/playtest-host`：D1 用 node:sqlite 跑同一份 `schema.sql`，R2 和 Box Plan 用内存假的。
