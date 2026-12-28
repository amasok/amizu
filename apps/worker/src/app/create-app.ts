import type { Health } from '@amizu/contract';
import { Hono } from 'hono';
import { defineMiddleware } from 'hono/handler';
import { ACCESS_HEADER, accessVerifier } from '../auth/access.ts';
import { localUser } from '../auth/local-user.ts';
import { userIdOf } from '../auth/users.ts';
import { takeRows } from '../db/daily-usage.ts';
import { photosRoutes, signedPhotosRoutes } from '../photos/routes.ts';
import { photoStore } from '../photos/store.ts';
import { worksRoutes } from '../works/routes.ts';
import { workStore } from '../works/store.ts';
import { apiHeaders } from './api-headers.ts';
import { failure } from './failure.ts';
import { limitBody, ownRequest } from './guards.ts';
import type { SignedInEnv } from './signed-in.ts';

/**
 * @param now いまの時刻。テストで進めるために受け取る
 * @param fetchKeys Access の公開鍵を取りに行く
 */
export function createApp(
  now: () => number = Date.now,
  fetchKeys: typeof fetch = (input, init) => fetch(input, init),
) {
  const app = new Hono<SignedInEnv>();
  const verifyAccess = accessVerifier(fetchKeys);

  app.use(apiHeaders);
  app.use('/api/*', ownRequest, limitBody);

  app.get('/api/health', (c) => c.json<Health>({ status: 'ok', version: c.env.APP_VERSION }));

  /** だれの要求かを確かめ、その人から見た作品と写真を渡す。確かめられなければ断る */
  const signedIn = defineMiddleware<SignedInEnv>(async (c, next) => {
    const { DB, ACCESS_TEAM_DOMAIN, ACCESS_AUD, DAILY_ROW_LIMIT, PHOTOS, PHOTO_STORAGE_LIMIT } =
      c.env;
    const time = now();
    const email =
      localUser(c.env, new URL(c.req.url)) ??
      (await verifyAccess(
        c.req.header(ACCESS_HEADER),
        { teamDomain: ACCESS_TEAM_DOMAIN, audience: ACCESS_AUD },
        time,
      ));
    if (email === null) return failure(c, 401, 'unauthorized');
    const userId = await userIdOf(DB, email, time);
    const take = (rows: number) => takeRows(DB, Number(DAILY_ROW_LIMIT), time, rows);
    const storage = { d1: DB, bucket: PHOTOS, limit: Number(PHOTO_STORAGE_LIMIT) };
    const photos = photoStore(storage, userId, time, take);
    c.set('photos', photos);
    c.set('works', workStore(DB, userId, time, take, photos.discardDue));
    return next();
  });

  app.use('/api/works/*', signedIn);
  app.route('/api/works', worksRoutes());
  app.route('/api/works', photosRoutes());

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
