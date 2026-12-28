-- 番号を、申し込んだブラウザごとに分ける。残っている番号は 10 分で切れるものなので、移さずに作り直す
DROP TABLE email_codes;
CREATE TABLE email_codes (
  -- 申し込んだブラウザの Cookie の乱数と宛先から作る HMAC
  id TEXT NOT NULL PRIMARY KEY,
  email TEXT NOT NULL,
  -- 秘密の鍵で、宛先と Cookie の乱数と番号を混ぜた HMAC
  code_hmac TEXT NOT NULL,
  failures INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
