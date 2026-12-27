-- XBOX実績チェック ゲーム毎コメント (Cloudflare D1)
-- 適用: wrangler d1 execute xbox-ach-comments --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pid TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  pass_salt TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  reports INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_comments_pid ON comments(pid, deleted_at, id DESC);
CREATE INDEX IF NOT EXISTS idx_comments_recent ON comments(deleted_at, id DESC);
CREATE INDEX IF NOT EXISTS idx_comments_ip ON comments(ip_hash, created_at);

CREATE TABLE IF NOT EXISTS reports (
  comment_id INTEGER NOT NULL,
  ip_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (comment_id, ip_hash)
);

CREATE TABLE IF NOT EXISTS rate_events (
  ip_hash TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_ip ON rate_events(ip_hash, kind, created_at);
