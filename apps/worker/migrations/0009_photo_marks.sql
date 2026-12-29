-- 人が写真に付けた印。種類ごとの位置 (絵の幅と高さを 1 とする) と、絵の画素数の JSON。
-- 今までの写真は、印なしになる
ALTER TABLE photos ADD COLUMN marks TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(marks));
