CREATE TABLE users (
  id TEXT NOT NULL PRIMARY KEY,
  -- Access が確かめたメールアドレス。小文字にそろえる
  email TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

-- 索引を付けない。1 回の書き込みを 1 行に抑えるため (docs/design.md の「料金の守り」)
CREATE TABLE works (
  id TEXT NOT NULL PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users (id),
  visibility TEXT NOT NULL CHECK (visibility IN ('private', 'shared')),
  status TEXT NOT NULL CHECK (status IN ('waiting', 'reviewing', 'confirmed')),
  -- 直すたびに 1 増える。先に直した人の分を、知らずに上書きしないため
  version INTEGER NOT NULL CHECK (version >= 1),
  name TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('crochet', 'mascot', 'other')),
  height_mm REAL,
  width_mm REAL,
  depth_mm REAL,
  -- [{ name, color, weight }]
  yarns TEXT NOT NULL CHECK (json_valid(yarns)),
  hook_size TEXT NOT NULL,
  gauge_stitch_mm REAL,
  gauge_round_mm REAL,
  -- { size, yarns }。mascot だけが持てる
  target TEXT CHECK (target IS NULL OR (json_valid(target) AND source_kind = 'mascot')),
  memo TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

-- 書いた回数。アプリ全体で 1 日 (UTC) ごとに数える
CREATE TABLE daily_usage (
  day TEXT NOT NULL PRIMARY KEY,
  writes INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
