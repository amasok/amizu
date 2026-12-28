import { bodyLimit } from 'hono/body-limit';
import { defineMiddleware } from 'hono/handler';
import { failure } from './failure.ts';

/** すべての欄を上限まで埋めた作品が、25 KB ほどになる */
const MAX_BODY = 32 * 1024;
const JSON_TYPE = /^application\/json\s*(?:;|$)/i;

/** Access の Cookie で通る書き込みは、自分の画面からの JSON だけを受け付ける */
export const sameOriginJson = defineMiddleware<{ Bindings: Env }>(async (c, next) => {
  if (!['GET', 'HEAD'].includes(c.req.method)) {
    if (!isOwnOrigin(c.req.header('Origin'), new URL(c.req.url), c.env.APP_ENV)) {
      return failure(c, 403, 'forbidden');
    }
    if (c.req.method !== 'DELETE' && !JSON_TYPE.test(c.req.header('Content-Type') ?? '')) {
      return failure(c, 415, 'unsupported_media_type');
    }
  }
  return next();
});

export const limitBody = bodyLimit({
  maxSize: MAX_BODY,
  onError: (c) => failure(c, 413, 'payload_too_large'),
});

function isOwnOrigin(origin: string | undefined, url: URL, environment: string): boolean {
  if (origin === undefined) return false;
  // 手元では、別のポートの dev:web からも使う
  if (environment === 'local' && /^http:\/\/localhost(?::[0-9]+)?$/.test(origin)) return true;
  return url.protocol === 'https:' && origin === url.origin;
}
