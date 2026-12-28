-- エージェントが /mcp で使うトークン。1 回の書き込みを 1 行に抑えるために、索引を付けない。
-- 期限が切れて 30 日を過ぎた行は、ログインのときに少しずつ消す
CREATE TABLE tokens (
  -- トークンの SHA-256
  token_hash TEXT NOT NULL PRIMARY KEY,
  -- 画面に見せて、止めるときに使う ID
  id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'write')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER
) STRICT, WITHOUT ROWID;
