-- 2026-12-10：国内镜像（src/mirror.mjs）。已部署的库跑一次：
-- npx wrangler d1 execute gdbox-playtest-host --remote --file migrations/0005_mirror.sql
CREATE TABLE IF NOT EXISTS mirrors (
  sha256 TEXT PRIMARY KEY,
  object_key TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mirror_uploads (
  id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  staging_key TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
