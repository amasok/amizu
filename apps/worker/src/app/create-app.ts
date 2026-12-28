import type { Health } from '@amizu/contract';
import { Hono } from 'hono';
import { defineMiddleware } from 'hono/handler';
import { sessionToken } from '../auth/cookies.ts';
import { accountRoutes, loginRoutes, type LoginTools } from '../auth/routes.ts';
import { findSession } from '../auth/sessions.ts';
import { takeRows } from '../db/daily-usage.ts';
import { patternsRoutes } from '../patterns/routes.ts';
import { patternStore } from '../patterns/store.ts';
import { photosRoutes, signedPhotosRoutes } from '../photos/routes.ts';
import { photoStore } from '../photos/store.ts';
import { worksRoutes } from '../works/routes.ts';
import { workStore } from '../works/store.ts';
import { apiHeaders } from './api-headers.ts';
import { failure } from './failure.ts';
import { limitBody, ownRequest } from './guards.ts';
import type { SignedInEnv } from './signed-in.ts';

const TOOLS: LoginTools = {
  now: Date.now,
  send: (input, init) => fetch(input, init),
  wait: (milliseconds) => scheduler.wait(milliseconds),
};

/** @param tools 時刻・メールの送信・待ち時間。テストで差し替える */
export function createApp(tools: LoginTools = TOOLS) {
  const { now } = tools;
  const app = new Hono<SignedInEnv>();

  app.use(apiHeaders);
  app.use('/api/*', ownRequest, limitBody);

  app.get('/api/health', (c) => c.json<Health>({ status: 'ok', version: c.env.APP_VERSION }));

  /** だれの要求かを確かめ、その人から見た作品と写真を渡す。確かめられなければ断る */
  const signedIn = defineMiddleware<SignedInEnv>(async (c, next) => {
    const { DB, DAILY_ROW_LIMIT, PHOTOS, PHOTO_STORAGE_LIMIT, PATTERN_STORAGE_LIMIT } = c.env;
    const time = now();
    const session = await findSession(c.env, sessionToken(c), time);
    if (!session) return failure(c, 401, 'unauthorized');
    const { userId } = session;
    const take = (rows: number) => takeRows(DB, Number(DAILY_ROW_LIMIT), time, rows);
    const storage = { d1: DB, bucket: PHOTOS, limit: Number(PHOTO_STORAGE_LIMIT) };
    const photos = photoStore(storage, userId, now, take);
    c.set('session', session);
    c.set('photos', photos);
    const patterns = { d1: DB, limit: Number(PATTERN_STORAGE_LIMIT) };
    c.set('patterns', patternStore(patterns, { userId, tokenId: null }, now, take));
    c.set('works', workStore(DB, userId, time, take, photos.discardDue));
    return next();
  });

  app.route('/api', loginRoutes(tools));
  for (const path of ['/api/session', '/api/settings', '/api/passkeys/*', '/api/works/*']) {
    app.use(path, signedIn);
  }
  app.route('/api', accountRoutes(now));
  app.route('/api/works', worksRoutes());
  app.route('/api/works', photosRoutes());
  app.route('/api/works', patternsRoutes());

  app.route('/photos', signedPhotosRoutes(now));

  app.notFound((c) => failure(c, 404, 'not_found'));

  // 例外には利用者の入力が入りうるので、中身は応答にもログにも出さない
  app.onError((_error, c) => {
    // eslint-disable-next-line no-console -- 決まった文だけを出す
    console.error('unhandled_error');
    return failure(c, 500, 'internal_error');
  });

  return app;
}
