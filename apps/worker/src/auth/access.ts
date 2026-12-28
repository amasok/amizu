import { createRemoteJWKSet, customFetch, jwtVerify, type JWTVerifyGetKey } from 'jose';

/** Cloudflare Access が、通した要求に付けるヘッダ */
export const ACCESS_HEADER = 'Cf-Access-Jwt-Assertion';

export interface AccessSettings {
  /** `<team>.cloudflareaccess.com` */
  readonly teamDomain: string | undefined;
  /** Access のアプリケーションの AUD */
  readonly audience: string | undefined;
}

export type VerifyAccess = (
  token: string | undefined,
  settings: AccessSettings,
  now: number,
) => Promise<string | null>;

const TEAM_DOMAIN = /^[a-z0-9-]+\.cloudflareaccess\.com$/;

/** 取得に失敗した後、次に取りに行くまでの時間 */
const RETRY_AFTER = 5_000;

/** 公開鍵を取れなかった。ログインが切れたのとは分けて、サーバーの問題として知らせる */
class KeysUnavailable extends Error {}

/**
 * Access の JWT を確かめ、メールアドレス (小文字) を返す。確かめられなければ null。
 * 公開鍵を取れなければ例外を投げる。どちらでも通さない。
 *
 * 公開鍵は 10 分覚える。知らない `kid` が続いても、取り直した後の 30 秒は取りに行かない (どちらも jose)。
 * 取得に失敗した後の 5 秒も取りに行かない
 */
export function accessVerifier(fetchKeys: typeof fetch): VerifyAccess {
  const keySets = new Map<string, JWTVerifyGetKey>();

  /** 使える鍵の一覧だけを jose に渡す */
  function keyFetcher(): typeof fetch {
    let failedAt = -Infinity;
    return async (input, init) => {
      if (Date.now() - failedAt < RETRY_AFTER) throw new KeysUnavailable();
      try {
        const response = await fetchKeys(input, init);
        const body = await response.json<{ keys?: unknown }>();
        if (!response.ok || !Array.isArray(body.keys) || body.keys.length === 0) {
          throw new KeysUnavailable();
        }
        return Response.json(body);
      } catch {
        failedAt = Date.now();
        throw new KeysUnavailable();
      }
    };
  }

  function keysOf(issuer: string): JWTVerifyGetKey {
    const known = keySets.get(issuer);
    if (known) return known;
    const keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), {
      cacheMaxAge: 10 * 60_000,
      cooldownDuration: 30_000,
      [customFetch]: keyFetcher(),
    });
    keySets.set(issuer, keys);
    return keys;
  }

  return async (token, { teamDomain, audience }, now) => {
    // audience が空だと jose は確かめを飛ばすので、ここで必ず断る
    if (!token || !audience || !teamDomain || !TEAM_DOMAIN.test(teamDomain)) return null;
    const issuer = `https://${teamDomain}`;
    try {
      const { payload } = await jwtVerify(token, keysOf(issuer), {
        algorithms: ['RS256'],
        issuer,
        audience,
        currentDate: new Date(now),
        requiredClaims: ['exp', 'iat'],
        // Access との時計のずれ (秒)
        clockTolerance: 5,
      });
      // サービストークンには email がない。人だけを通す
      const { email } = payload;
      return typeof email === 'string' && email.includes('@') ? email.toLowerCase() : null;
    } catch (error) {
      if (error instanceof KeysUnavailable) throw error;
      return null;
    }
  };
}
