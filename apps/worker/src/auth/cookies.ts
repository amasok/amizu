import { LOGIN } from '@amizu/contract';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { CHALLENGE_LIFETIME } from './challenge.ts';
import { LONGEST } from './sessions.ts';

// `__Host-` は、Secure で、ほかのサブドメインから置けない Cookie だけに付けられる
const SESSION = '__Host-amizu-session';
const CHALLENGE = '__Host-amizu-challenge';
const CODE = '__Host-amizu-code';
const OPTIONS = { path: '/', secure: true, httpOnly: true } as const;
const LAX = { ...OPTIONS, sameSite: 'Lax' } as const;
const STRICT = { ...OPTIONS, sameSite: 'Strict' } as const;

export function sessionToken(c: Context): string | undefined {
  const token = getCookie(c, SESSION);
  return token !== undefined && /^[\w-]{43}$/.test(token) ? token : undefined;
}
/** 期限はサーバーが決める。Cookie は、いちばん長い場合まで残す */
export const setSession = (c: Context, token: string) => {
  setCookie(c, SESSION, token, { ...LAX, maxAge: LONGEST / 1000 });
};
export const clearSession = (c: Context) => {
  deleteCookie(c, SESSION, LAX);
};

/** 番号を申し込んだブラウザの乱数。形が違えば、ないものとみなす */
export function codeBrowser(c: Context): string | undefined {
  const value = getCookie(c, CODE);
  return value !== undefined && /^[\w-]{43}$/.test(value) ? value : undefined;
}
export const setCodeBrowser = (c: Context, value: string) => {
  setCookie(c, CODE, value, { ...STRICT, maxAge: LOGIN.codeMinutes * 60 });
};
export const clearCodeBrowser = (c: Context) => {
  deleteCookie(c, CODE, STRICT);
};

export const challengeCookie = (c: Context) => getCookie(c, CHALLENGE);
export const setChallenge = (c: Context, value: string) => {
  setCookie(c, CHALLENGE, value, { ...STRICT, maxAge: CHALLENGE_LIFETIME / 1000 });
};
export const clearChallenge = (c: Context) => {
  deleteCookie(c, CHALLENGE, STRICT);
};
