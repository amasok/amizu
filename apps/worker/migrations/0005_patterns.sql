-- 編み図の版。足すだけで、書き換えない。番号は作品ごとに 1 から続く。
-- 主キーを作品の ID から始めて、索引を増やさずに作品ごとに読む
CREATE TABLE pattern_versions (
  work_id TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number >= 1),
  -- 変更理由
  reason TEXT NOT NULL,
  author_id TEXT NOT NULL REFERENCES users (id),
  -- エージェントが書いたときの、トークンの ID。人が書いたら NULL
  token_id TEXT,
  created_at INTEGER NOT NULL,
  -- 確定した時刻。新しい版ができても残る
  confirmed_at INTEGER,
  -- 理由と編み図の UTF-8 のバイト数
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  -- 大きいので最後に置く。一覧では、ここまで読まない
  pattern TEXT NOT NULL CHECK (json_valid(pattern)),
  PRIMARY KEY (work_id, number)
) STRICT, WITHOUT ROWID;

-- 編み図の合計。行は 1 つだけ
CREATE TABLE pattern_storage (
  id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  bytes INTEGER NOT NULL CHECK (bytes >= 0)
) STRICT;
INSERT INTO pattern_storage (id, bytes) VALUES (1, 0);

-- 版と作品の状態が食い違わないように、状態は同じ文の中で変える
CREATE TRIGGER pattern_versions_added AFTER INSERT ON pattern_versions
BEGIN
  UPDATE pattern_storage SET bytes = bytes + NEW.bytes WHERE id = 1;
  UPDATE works SET status = 'reviewing', updated_at = NEW.created_at WHERE id = NEW.work_id;
END;

CREATE TRIGGER pattern_versions_confirmed AFTER UPDATE OF confirmed_at ON pattern_versions
BEGIN
  UPDATE works SET status = 'confirmed', updated_at = NEW.confirmed_at WHERE id = NEW.work_id;
END;

CREATE TRIGGER pattern_versions_kept
BEFORE UPDATE OF work_id, number, reason, author_id, token_id, created_at, bytes, pattern
ON pattern_versions
BEGIN
  SELECT RAISE(ABORT, 'pattern_versions is append only');
END;

-- 版が消えるのは、作品を消したときだけ。合計は、版の数によらず 1 行で直す
CREATE TRIGGER works_removed_with_patterns AFTER DELETE ON works
WHEN EXISTS (SELECT 1 FROM pattern_versions WHERE work_id = OLD.id)
BEGIN
  UPDATE pattern_storage
  SET bytes = bytes - (SELECT sum(bytes) FROM pattern_versions WHERE work_id = OLD.id)
  WHERE id = 1;
  DELETE FROM pattern_versions WHERE work_id = OLD.id;
END;
