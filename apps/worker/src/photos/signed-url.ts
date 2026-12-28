/** 署名付き URL が使える時間 (ミリ秒) */
const LIFETIME = 15 * 60 * 1000;
/** これより短い鍵は、設定の間違いとみなす */
const MIN_KEY_LENGTH = 32;

const importKey = (key: string | undefined) =>
  key !== undefined && key.length >= MIN_KEY_LENGTH
    ? crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(key),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign', 'verify'],
      )
    : null;

/** 署名する文。区切りの改行は、URL から読む値のどれにも入らない形だけを受け付ける */
const message = (workId: string, photoId: string, expires: string) =>
  new TextEncoder().encode(['amizu-photo', workId, photoId, expires].join('\n'));

/**
 * ログインなしで、写真 1 枚を短い間だけ読める URL。鍵がなければ null。
 * 渡す相手がその作品を見られるかは、呼ぶ側が確かめる
 */
export async function signPhotoUrl(
  settings: { key: string | undefined; origin: string },
  workId: string,
  photoId: string,
  now: number,
): Promise<string | null> {
  const key = await importKey(settings.key);
  if (!key) return null;
  const expires = String(now + LIFETIME);
  const signature = await crypto.subtle.sign('HMAC', key, message(workId, photoId, expires));
  const url = new URL(`/photos/${workId}/${photoId}`, settings.origin);
  url.searchParams.set('expires', expires);
  url.searchParams.set('signature', new Uint8Array(signature).toHex());
  return url.href;
}

/** 署名が正しく、期限の中か。比べる時間から署名を推し量れないように、crypto.subtle.verify で比べる */
export async function isSigned(
  key: string | undefined,
  { workId, photoId, expires, signature }: Record<string, string | undefined>,
  now: number,
): Promise<boolean> {
  const imported = await importKey(key);
  if (!imported) return false;
  if (!/^[0-9a-f-]+$/.test(workId ?? '') || !/^[0-9a-f-]+$/.test(photoId ?? '')) return false;
  if (!/^[0-9]{1,15}$/.test(expires ?? '') || !/^[0-9a-f]{64}$/.test(signature ?? '')) return false;
  const left = Number(expires) - now;
  if (left <= 0 || left > LIFETIME) return false;
  return crypto.subtle.verify(
    'HMAC',
    imported,
    Uint8Array.fromHex(signature ?? ''),
    message(workId ?? '', photoId ?? '', expires ?? ''),
  );
}
