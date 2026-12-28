-- 一覧の見本 (作品ごとに、初めに足した写真) を、1 行だけ読んで決める。
-- R2 に書き終えた写真だけが入る。方向とメモを直しても書き直さない
CREATE INDEX photos_in_order ON photos (work_id, created_at, id) WHERE discard_after IS NULL;
