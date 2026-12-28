-- 写真の行。中身は R2 の <work_id>/<id>/<created_at> にある。
-- 主キーを作品の ID から始めて、索引を増やさずに作品ごとに読む
CREATE TABLE photos (
  work_id TEXT NOT NULL,
  id TEXT NOT NULL,
  view TEXT NOT NULL CHECK (view IN ('front', 'side', 'back', 'top', 'bottom', 'other')),
  note TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  created_at INTEGER NOT NULL,
  -- NULL なら、R2 に中身がある写真。
  -- 時刻が入っていれば、送っている途中か、外した写真。だれにも見せず、その時刻を過ぎたら R2 と一緒に消す
  discard_after INTEGER,
  PRIMARY KEY (work_id, id)
) STRICT, WITHOUT ROWID;

CREATE INDEX photos_to_discard ON photos (discard_after) WHERE discard_after IS NOT NULL;

-- 写真の合計。行は 1 つだけ。
-- 写真の行を R2 に書く前に作り、R2 から消した後に消すので、実際に使っている量より少なくならない
CREATE TABLE photo_storage (
  id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  bytes INTEGER NOT NULL CHECK (bytes >= 0)
) STRICT;
INSERT INTO photo_storage (id, bytes) VALUES (1, 0);

CREATE TRIGGER photos_added AFTER INSERT ON photos
BEGIN
  UPDATE photo_storage SET bytes = bytes + NEW.bytes WHERE id = 1;
END;

CREATE TRIGGER photos_removed AFTER DELETE ON photos
BEGIN
  UPDATE photo_storage SET bytes = bytes - OLD.bytes WHERE id = 1;
END;

-- 送っている途中の写真は、送っている側が片付ける
CREATE TRIGGER works_removed AFTER DELETE ON works
BEGIN
  UPDATE photos SET discard_after = 0 WHERE work_id = OLD.id AND discard_after IS NULL;
END;

-- 回数ではなく、書いた行を数える
ALTER TABLE daily_usage RENAME COLUMN writes TO rows_written;
