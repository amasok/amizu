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

/**
 * Access の JWT を確かめ、メールアドレス (小文字) を返す。確かめられなければ null。
 * 公開鍵は 10 分覚える。知らない `kid` が来ても、30 秒に 1 回までしか取り直さない (どちらも jose)
 */
export function accessVerifier(fetchKeys: typeof fetch): VerifyAccess {
  const keySets = new Map<string, JWTVerifyGetKey>();

  function keysOf(issuer: string): JWTVerifyGetKey {
    const known = keySets.get(issuer);
    if (known) return known;
    const keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), {
      cacheMaxAge: 10 * 60_000,
      cooldownDuration: 30_000,
      [customFetch]: (url, options) => fetchKeys(url, options),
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
      });
      // サービストークンには email がない。人だけを通す
      const { email } = payload;
      return typeof email === 'string' && email.includes('@') ? email.toLowerCase() : null;
    } catch {
      return null;
    }
  };
}
