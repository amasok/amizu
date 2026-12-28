import { type CreatedToken, createTokenSchema, TOKEN } from '@amizu/contract';
import { Hono } from 'hono';
import { failure, read } from '../app/failure.ts';
import type { SignedInEnv } from '../app/signed-in.ts';
import { rowsCount, take } from '../auth/counts.ts';
import { isFresh } from '../auth/sessions.ts';
import { COUNTING } from '../db/daily-usage.ts';
import { createToken, revokeToken, tokensOf } from './store.ts';

/** ログインした人が、自分のエージェントのトークンを作る・止める経路。`/api/tokens` の下 */
export function tokensRoutes(now: () => number) {
  const app = new Hono<SignedInEnv>();

  app.post('/', async (c) => {
    const { session } = c.var;
    if (!isFresh(session, now())) return failure(c, 403, 'login_again');
    const fields = await read(c, createTokenSchema);
    if (!fields) return failure(c, 400, 'invalid_request');
    const { DB, LOGIN_ROW_LIMIT } = c.env;
    const usable = (await tokensOf(DB, session.userId)).filter(
      ({ expiresAt }) => expiresAt > now(),
    );
    if (usable.length >= TOKEN.perPerson) return failure(c, 409, 'too_many_tokens');
    if (!(await take(DB, [rowsCount(LOGIN_ROW_LIMIT, now(), COUNTING + 1)]))) {
      return failure(c, 429, 'login_limit');
    }
    const created = await createToken(DB, session.userId, fields, now());
    return created ? c.json<CreatedToken>(created, 201) : failure(c, 409, 'too_many_tokens');
  });

  app.delete('/:id', async (c) => {
    const { userId } = c.var.session;
    return (await revokeToken(c.env, userId, c.req.param('id'), now()))
      ? c.body(null, 204)
      : failure(c, 404, 'not_found');
  });

  return app;
}
