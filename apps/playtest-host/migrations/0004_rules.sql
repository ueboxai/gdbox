-- 2026-12-10：谁同意了哪一版《试玩发布规范》。已部署的库跑一次：
-- npx wrangler d1 execute gdbox-playtest-host --remote --file migrations/0004_rules.sql
CREATE TABLE IF NOT EXISTS rules_accepted (
  user_id INTEGER PRIMARY KEY,
  version TEXT NOT NULL,
  accepted_at INTEGER NOT NULL
);
