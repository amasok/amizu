import { type Health, USER_HEADER } from '@amizu/contract';
import { Hono } from 'hono';
import { defineMiddleware } from 'hono/handler';
import { sessionToken } from '../auth/cookies.ts';
import { accountRoutes, loginRoutes, type LoginTools } from '../auth/routes.ts';
import { findSession } from '../auth/sessions.ts';
import { mcpRoutes } from '../mcp/routes.ts';
import { patternsRoutes } from '../patterns/routes.ts';
import { photosRoutes, signedPhotosRoutes } from '../photos/routes.ts';
import { signedPicturesRoutes } from '../pictures/routes.ts';
import { tokensRoutes } from '../tokens/routes.ts';
import { worksRoutes } from '../works/routes.ts';
import { apiHeaders } from './api-headers.ts';
import { failure } from './failure.ts';
import { limitBody, ownRequest } from './guards.ts';
import { type SignedInEnv, storesFor } from './signed-in.ts';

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

  // 環境の名前は、デプロイが出した先を確かめるのに使う (tools/deploy/check-version.sh)
  app.get('/api/health', (c) => {
    const { APP_ENV: environment, APP_VERSION: version } = c.env;
    return c.json<Health>({ status: 'ok', version, environment });
  });

  /** だれの要求かを確かめ、その人から見た作品と写真を渡す。確かめられなければ断る */
  const signedIn = defineMiddleware<SignedInEnv>(async (c, next) => {
    const session = await findSession(c.env, sessionToken(c), now());
    if (!session) return failure(c, 401, 'unauthorized');
    // 画面が思っている人と違えば断る。ヘッダのない要求は、アドレスを直に開いたものなので、これも断る。
    // だれかをまだ知らない画面が、初めに読むログインの確かめだけは、ヘッダがなくても通す
    const expected = c.req.header(USER_HEADER);
    const asks = c.req.method === 'GET' && c.req.path === '/api/session' && expected === undefined;
    if (!asks && expected !== session.userId) return failure(c, 409, 'other_user');
    const author = { userId: session.userId, tokenId: null, tokenName: null };
    const { photos, works, patterns } = storesFor(c.env, author, now);
    c.set('session', session);
    c.set('photos', photos);
    c.set('works', works);
    c.set('patterns', patterns);
    return next();
  });

  app.route('/api', loginRoutes(tools));
  for (const path of ['session', 'sessions/*', 'settings', 'passkeys/*', 'tokens/*', 'works/*']) {
    app.use(`/api/${path}`, signedIn);
  }
  app.route('/api', accountRoutes(now));
  app.route('/api/tokens', tokensRoutes(now));
  app.route('/api/works', worksRoutes());
  app.route('/api/works', photosRoutes());
  app.route('/api/works', patternsRoutes());

  // この 3 つは、ログインの Cookie を見ない
  app.route('/mcp', mcpRoutes(now));
  app.route('/photos', signedPhotosRoutes(now));
  app.route('/pictures', signedPicturesRoutes(now));

  app.notFound((c) => failure(c, 404, 'not_found'));

  // 例外には利用者の入力が入りうるので、中身は応答にもログにも出さない
  app.onError((_error, c) => {
    // eslint-disable-next-line no-console -- 決まった文だけを出す
    console.error('unhandled_error');
    return failure(c, 500, 'internal_error');
  });

  return app;
}
