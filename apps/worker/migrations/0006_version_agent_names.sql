-- 版を書いたエージェントの、トークンの名前。トークンの行は消えるので、版に写しておく。
-- 列は大きい編み図より前に置きたいので、表を作り直す。中身は変えない
DROP TRIGGER works_removed_with_patterns;
DROP TRIGGER pattern_versions_added;
DROP TRIGGER pattern_versions_confirmed;
DROP TRIGGER pattern_versions_kept;
ALTER TABLE pattern_versions RENAME TO pattern_versions_before;

CREATE TABLE pattern_versions (
  work_id TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number >= 1),
  -- 変更理由
  reason TEXT NOT NULL,
  author_id TEXT NOT NULL REFERENCES users (id),
  -- エージェントが書いたときの、トークンの ID と名前。人が書いたら NULL
  token_id TEXT,
  token_name TEXT,
  created_at INTEGER NOT NULL,
  -- 確定した時刻。新しい版ができても残る
  confirmed_at INTEGER,
  -- 理由と名前と編み図の UTF-8 のバイト数を、4 KB の倍数に切り上げたもの
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  -- 大きいので最後に置く。一覧では、ここまで読まない
  pattern TEXT NOT NULL CHECK (json_valid(pattern)),
  PRIMARY KEY (work_id, number)
) STRICT, WITHOUT ROWID;

INSERT INTO pattern_versions
  (work_id, number, reason, author_id, token_id, token_name, created_at, confirmed_at, bytes, pattern)
SELECT work_id, number, reason, author_id, token_id,
  (SELECT name FROM tokens WHERE id = token_id), created_at, confirmed_at, bytes, pattern
FROM pattern_versions_before;
DROP TABLE pattern_versions_before;

-- 0005 と同じトリガー。書き換えを断る列に、名前を足した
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
BEFORE UPDATE OF
  work_id, number, reason, author_id, token_id, token_name, created_at, bytes, pattern
ON pattern_versions
BEGIN
  SELECT RAISE(ABORT, 'pattern_versions is append only');
END;

CREATE TRIGGER works_removed_with_patterns AFTER DELETE ON works
WHEN EXISTS (SELECT 1 FROM pattern_versions WHERE work_id = OLD.id)
BEGIN
  UPDATE pattern_storage
  SET bytes = bytes - (SELECT sum(bytes) FROM pattern_versions WHERE work_id = OLD.id)
  WHERE id = 1;
  DELETE FROM pattern_versions WHERE work_id = OLD.id;
END;
