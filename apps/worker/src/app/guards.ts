import { PHOTO_LIMITS } from '@amizu/contract';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { defineMiddleware } from 'hono/handler';
import { failure } from './failure.ts';

/** 送ってよい本文。写真のほかは、すべて JSON */
const JSON_BODY = {
  type: /^application\/json\s*(?:;|$)/i,
  /** すべての欄を上限まで埋めた作品が、25 KB ほどになる */
  limit: bodyLimit({ maxSize: 32 * 1024, onError: tooLarge }),
};
const PHOTO_BODY = {
  type: /^image\/jpeg$/i,
  limit: bodyLimit({ maxSize: PHOTO_LIMITS.bytes, onError: tooLarge }),
};
const PHOTO_PATH = /^\/api\/works\/[^/]+\/photos\/[^/]+$/;

const bodyOf = (c: Context) =>
  c.req.method === 'PUT' && PHOTO_PATH.test(c.req.path) ? PHOTO_BODY : JSON_BODY;

/** ログインの Cookie で通る書き込みは、自分の画面からの、決まった種類の本文だけを受け付ける */
export const ownRequest = defineMiddleware<{ Bindings: Env }>(async (c, next) => {
  if (!['GET', 'HEAD'].includes(c.req.method)) {
    if (!isOwnOrigin(c.req.header('Origin'), new URL(c.req.url), c.env.APP_ENV)) {
      return failure(c, 403, 'forbidden');
    }
    if (c.req.method !== 'DELETE' && !bodyOf(c).type.test(c.req.header('Content-Type') ?? '')) {
      return failure(c, 415, 'unsupported_media_type');
    }
  }
  return next();
});

/** 決まった大きさまでの JSON だけを受け付ける */
export const limitJson = JSON_BODY.limit;

export const limitBody = defineMiddleware((c, next) => bodyOf(c).limit(c, next));

function tooLarge(c: Context) {
  return failure(c, 413, 'payload_too_large');
}

/** 接続元ごとの回数の上限。Cloudflare の拠点ごとに数える、おおよその数 */
export const limitRate = (limiterOf: (env: Env) => RateLimit) =>
  defineMiddleware<{ Bindings: Env }>(async (c, next) => {
    const key = clientKey(c.req.header('CF-Connecting-IP'));
    const { success } = await limiterOf(c.env).limit({ key });
    return success ? next() : failure(c, 429, 'too_many_requests');
  });

/** IPv6 は、1 つの契約に割り当てられる /64 をまとめて 1 つと数える */
export function clientKey(ip: string | undefined): string {
  if (!ip?.includes(':')) return ip ?? 'unknown';
  const [head = '', tail] = ip.toLowerCase().split('::');
  const groups = head === '' ? [] : head.split(':');
  if (tail !== undefined) {
    const rest = tail === '' ? 0 : tail.split(':').length;
    while (groups.length + rest < 8) groups.push('0');
    if (tail !== '') groups.push(...tail.split(':'));
  }
  return groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':');
}

/** 要求を受けた、このサーバーの origin。手元のほかでは、暗号化していない要求なら null */
export const secureOrigin = ({ protocol, origin }: URL, environment: string): string | null =>
  protocol === 'https:' || environment === 'local' ? origin : null;

export function isOwnOrigin(origin: string | undefined, url: URL, environment: string): boolean {
  if (origin === undefined) return false;
  // 手元では、別のポートの dev:web からも使う
  if (environment === 'local' && /^http:\/\/localhost(?::[0-9]+)?$/.test(origin)) return true;
  return url.protocol === 'https:' && origin === url.origin;
}
