-- 试玩托管的 D1 表。用户在 Box Plan（token.uebox.ai）上的 user_id 是唯一身份。
-- 部署：wrangler d1 execute gdbox-playtests --remote --file schema.sql（全是 IF NOT EXISTS，可重复跑）

-- 套餐到期时间，来自 Box Plan。paid_until > 现在 = 有套餐
CREATE TABLE IF NOT EXISTS accounts (
  user_id INTEGER PRIMARY KEY,
  paid_until INTEGER NOT NULL DEFAULT 0,
  checked_at INTEGER NOT NULL DEFAULT 0
);

-- Box Plan Key 的哈希 → 用户，十分钟内不再问 Box Plan
CREATE TABLE IF NOT EXISTS api_keys (
  key_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  checked_at INTEGER NOT NULL
);

-- 一个试玩 = 一个项目。host 是链接里的随机子域名，换链接就换它
CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  project_key TEXT NOT NULL,
  title TEXT NOT NULL,
  host TEXT NOT NULL UNIQUE,
  live_version TEXT,
  created_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL DEFAULT 0,
  suspended_at INTEGER,
  delete_after INTEGER,
  takedown_reason TEXT,
  UNIQUE (user_id, project_key)
);
CREATE INDEX IF NOT EXISTS games_user ON games (user_id);
CREATE INDEX IF NOT EXISTS games_delete_after ON games (delete_after);

-- published_at 为空的是还没传完的草稿
CREATE TABLE IF NOT EXISTS versions (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  published_at INTEGER,
  bytes INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS versions_game ON versions (game_id);

CREATE TABLE IF NOT EXISTS version_files (
  version_id TEXT NOT NULL,
  name TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (version_id, name)
);
CREATE INDEX IF NOT EXISTS version_files_sha ON version_files (sha256);

-- 按内容去重的文件。只有校验过哈希的才进这张表；没有版本引用的由定时任务删掉
CREATE TABLE IF NOT EXISTS blobs (
  sha256 TEXT PRIMARY KEY,
  r2_key TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- 分片上传进行中的记录。传完校验后删掉；一天还没传完的由定时任务清理
CREATE TABLE IF NOT EXISTS pending_uploads (
  upload_id TEXT PRIMARY KEY,
  r2_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
