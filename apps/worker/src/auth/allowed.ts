/**
 * 許可したメールアドレスか。一覧は、空白かコンマで区切った秘密の値 `ALLOWED_EMAILS`。
 * 空ならだれも通さない。
 * @param email 小文字にそろえたもの
 */
export const isAllowed = (list: string | undefined, email: string): boolean =>
  (list ?? '')
    .toLowerCase()
    .split(/[\s,]+/)
    .includes(email) && email !== '';
