import { isSignedBy, randomToken, sign } from './secrets.ts';

/** challenge が使える時間 (ミリ秒) */
export const CHALLENGE_LIFETIME = 5 * 60 * 1000;

/** ログインか、そのセッションでパスキーを足すか。違う用途には使えない */
export type ChallengeUse = 'login' | `add:${string}`;

export interface Challenge {
  value: string;
  expiresAt: number;
}

/** 使い捨ての値と、それを覚えさせる Cookie の中身。D1 には書かない */
export async function issueChallenge(key: string | undefined, use: ChallengeUse, now: number) {
  const value = randomToken();
  const expires = String(now + CHALLENGE_LIFETIME);
  const signature = await sign(key, 'challenge', [use, value, expires]);
  return { value, cookie: `${value}.${expires}.${signature}` };
}

/** Cookie が、この用途に出したもので、期限の中なら、その値を返す */
export async function readChallenge(
  key: string | undefined,
  use: ChallengeUse,
  cookie: string | undefined,
  now: number,
): Promise<Challenge | null> {
  const [, value = '', expires = '', signature = ''] =
    /^([\w-]{43})\.([0-9]{1,15})\.([\w-]{43})$/.exec(cookie ?? '') ?? [];
  const expiresAt = Number(expires);
  if (!value || expiresAt <= now) return null;
  return (await isSignedBy(key, 'challenge', [use, value, expires], signature))
    ? { value, expiresAt }
    : null;
}
