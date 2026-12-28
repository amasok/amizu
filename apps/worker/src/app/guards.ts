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

/** Access の Cookie で通る書き込みは、自分の画面からの、決まった種類の本文だけを受け付ける */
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

export const limitBody = defineMiddleware((c, next) => bodyOf(c).limit(c, next));

function tooLarge(c: Context) {
  return failure(c, 413, 'payload_too_large');
}

function isOwnOrigin(origin: string | undefined, url: URL, environment: string): boolean {
  if (origin === undefined) return false;
  // 手元では、別のポートの dev:web からも使う
  if (environment === 'local' && /^http:\/\/localhost(?::[0-9]+)?$/.test(origin)) return true;
  return url.protocol === 'https:' && origin === url.origin;
}
