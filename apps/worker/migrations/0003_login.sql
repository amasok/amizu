-- どの表も、1 回の書き込みを 1 行に抑えるために、索引を付けない (docs/design.md の「料金の守り」)。
-- expires_at を過ぎた行は、ログインのときに少しずつ消す

-- メールで送った番号。1 つのアドレスに 1 つだけ。許可していないアドレスの行は作らない
CREATE TABLE email_codes (
  email TEXT NOT NULL PRIMARY KEY,
  -- 秘密の鍵と宛先を混ぜた HMAC
  code_hmac TEXT NOT NULL,
  failures INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE sessions (
  -- Cookie に入れた乱数の SHA-256
  token_hash TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  started_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE passkeys (
  -- 認証器が決めた ID (base64url)
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  public_key TEXT NOT NULL,
  sign_count INTEGER NOT NULL,
  device TEXT NOT NULL CHECK (device IN ('phone', 'tablet', 'computer', 'key')),
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
) STRICT, WITHOUT ROWID;

-- 確かめが通った challenge。もう一度は使えないようにする
CREATE TABLE used_challenges (
  value TEXT NOT NULL PRIMARY KEY,
  expires_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

-- ログインのために書いた行と、送ったメールの数。期間 (UTC の時・日・月) ごとに数える
CREATE TABLE login_counts (
  name TEXT NOT NULL,
  period TEXT NOT NULL,
  amount INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (name, period)
) STRICT, WITHOUT ROWID;
