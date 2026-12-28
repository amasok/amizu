/** これより短い鍵は、設定の間違いとみなす */
const MIN_KEY_LENGTH = 32;
const utf8 = (text: string) => new TextEncoder().encode(text);

export const toBase64Url = (bytes: Uint8Array) =>
  bytes.toBase64({ alphabet: 'base64url', omitPadding: true });
export const fromBase64Url = (text: string) =>
  Uint8Array.fromBase64(text, { alphabet: 'base64url' });

/** 256 ビットの乱数 */
export const randomToken = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)));

/** Cookie の乱数は、ハッシュだけを置く。もとが乱数なので、遅いハッシュは要らない */
export async function hashToken(token: string): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(token))));
}

const importKey = (key: string | undefined) => {
  if (key === undefined || key.length < MIN_KEY_LENGTH) throw new Error('login_not_configured');
  const algorithm = { name: 'HMAC', hash: 'SHA-256' };
  return crypto.subtle.importKey('raw', utf8(key), algorithm, false, ['sign', 'verify']);
};

/**
 * 用途と値を改行でつないだ文。1 つの鍵を使い分けるために、用途を必ず先頭に置く。
 * 値には、改行が入らないと確かめたものだけを渡す
 */
const message = (use: 'code' | 'challenge', parts: string[]) =>
  utf8([`amizu-${use}`, ...parts].join('\n'));

/** 鍵がないか短ければ、例外を投げる */
export async function sign(
  key: string | undefined,
  use: 'code' | 'challenge',
  parts: string[],
): Promise<string> {
  const signature = await crypto.subtle.sign('HMAC', await importKey(key), message(use, parts));
  return toBase64Url(new Uint8Array(signature));
}

/** 比べる時間から署名を推し量れないように、crypto.subtle.verify で比べる */
export async function isSignedBy(
  key: string | undefined,
  use: 'code' | 'challenge',
  parts: string[],
  signature: string,
): Promise<boolean> {
  return crypto.subtle.verify(
    'HMAC',
    await importKey(key),
    fromBase64Url(signature),
    message(use, parts),
  );
}
