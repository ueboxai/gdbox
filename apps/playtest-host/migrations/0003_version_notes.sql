-- 2026-12-10：版本号和更新说明。已部署的库跑一次：
-- npx wrangler d1 execute gdbox-playtest-host --remote --file migrations/0003_version_notes.sql
ALTER TABLE versions ADD COLUMN label TEXT;
ALTER TABLE versions ADD COLUMN note TEXT;
