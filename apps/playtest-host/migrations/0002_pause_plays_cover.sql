-- 2026-12-10：下架（保留版本、可以重新上架）和打开次数。已部署的库跑一次：
-- npx wrangler d1 execute gdbox-playtest-host --remote --file migrations/0002_pause_plays_cover.sql
ALTER TABLE games ADD COLUMN paused_at INTEGER;

CREATE TABLE IF NOT EXISTS plays (
  game_id TEXT NOT NULL,
  day TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (game_id, day)
);

CREATE INDEX IF NOT EXISTS versions_created ON versions (created_at);
