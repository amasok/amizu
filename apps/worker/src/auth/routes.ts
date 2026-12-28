import {
  type AddChallenge,
  addPasskeySchema,
  LOGIN,
  type LoginChallenge,
  type Passkey,
  passkeyLoginSchema,
  requestCodeSchema,
  type Session,
  type Settings,
  useCodeSchema,
} from '@amizu/contract';
import { type Context, Hono } from 'hono';
import { failure, read } from '../app/failure.ts';
import { limitRate } from '../app/guards.ts';
import type { SignedInEnv } from '../app/signed-in.ts';
import { COUNTING } from '../db/daily-usage.ts';
import { usedBytes } from '../photos/store.ts';
import { isAllowed } from './allowed.ts';
import { issueChallenge, readChallenge } from './challenge.ts';
import { discardExpired } from './cleanup.ts';
import { matchCode, sendCode, spendCode } from './codes.ts';
import {
  challengeCookie,
  clearChallenge,
  clearCodeBrowser,
  clearSession,
  codeBrowser,
  sessionToken,
  setChallenge,
  setCodeBrowser,
  setSession,
} from './cookies.ts';
import { rowsCount, take } from './counts.ts';
import { mailCode, mailDestination } from './mailer.ts';
import {
  deletePasskey,
  hasPasskey,
  insertPasskey,
  passkeysOf,
  relyingParty,
  spendChallenge,
  usePasskey,
  verifyNewPasskey,
  verifyPasskey,
} from './passkeys.ts';
import { randomToken } from './secrets.ts';
import { tokensOf } from '../tokens/store.ts';
import { endOtherSessions, endSession, isFresh, ROWS_TO_START, startSession } from './sessions.ts';
import { addUser, findUserId, ROWS_TO_ADD_USER } from './users.ts';

/**
 * 番号の確かめが断られるまでの、いちばん短い時間 (ミリ秒)。
 * 間違いを数える書き込みの有無から、許可したアドレスかを見分けられないようにする
 */
const LEAST_TIME = 300;

export interface LoginTools {
  now: () => number;
  /** メールを渡す */
  send: typeof fetch;
  /** 指定のミリ秒だけ待つ */
  wait: (milliseconds: number) => Promise<unknown>;
}

type PublicContext = Context<{ Bindings: Env }>;

/** ログインしていない人も使う経路。`/api` の下 */
export function loginRoutes({ now, send, wait }: LoginTools) {
  const app = new Hono<{ Bindings: Env }>();
  app.use(
    '/login/*',
    limitRate(({ LOGIN_LIMITER }) => LOGIN_LIMITER),
  );

  const takeRows = (c: PublicContext, rows: number) =>
    take(c.env.DB, [rowsCount(c.env.LOGIN_ROW_LIMIT, now(), COUNTING + rows)]);

  /** 応答を返した後に行う。失敗しても、中身はログに出さない */
  const later = (c: PublicContext, failed: string, task: () => Promise<void>) => {
    const run = async () => {
      await wait(0);
      try {
        await task();
      } catch {
        // eslint-disable-next-line no-console -- 決まった文だけを出す
        console.error(failed);
      }
    };
    c.executionCtx.waitUntil(run());
  };

  /** セッションを始めて、Cookie を付けて応える */
  const enter = async (c: PublicContext, userId: string, email: string) => {
    const { DB } = c.env;
    const time = now();
    setSession(c, await startSession(DB, userId, sessionToken(c), time));
    later(c, 'login_cleanup_failed', () => discardExpired(c.env, time));
    const has = (await passkeysOf(DB, userId)).length > 0;
    return c.json<Session>({ userId, email, hasPasskey: has });
  };

  // 許可したアドレスかどうかは、応答にも、かかる時間にも出さない。調べるのも送るのも、応答の後にする
  app.post('/login/code', async (c) => {
    const body = await read(c, requestCodeSchema);
    if (!body) return failure(c, 400, 'invalid_request');
    const { email } = body;
    // 設定が足りなければ、どのアドレスでも同じに断る
    const destination = mailDestination(c.env, new URL(c.req.url));
    // 番号は、申し込んだブラウザだけで使える。送り直しでは同じ乱数を使い、上限に届いて送らないときは前の番号を残す
    const browser = codeBrowser(c) ?? randomToken();
    setCodeBrowser(c, browser);
    later(c, 'login_mail_failed', () =>
      sendCode(c.env, { email, browser }, now(), (code) =>
        mailCode(destination, send, email, code),
      ),
    );
    return c.json({}, 202);
  });

  app.post('/login/code/check', async (c) => {
    const body = await read(c, useCodeSchema);
    if (!body) return failure(c, 400, 'invalid_code');
    const { email, code } = body;
    const { DB, ALLOWED_EMAILS } = c.env;
    const browser = codeBrowser(c);
    const [matched] = await Promise.all([
      browser === undefined ? null : matchCode(c.env, { email, browser }, code, now()),
      wait(LEAST_TIME),
    ]);
    // 番号を送った後に、許可の一覧から外れていることがある
    if (!matched || !isAllowed(ALLOWED_EMAILS, email)) return failure(c, 400, 'invalid_code');
    const known = await findUserId(DB, email);
    const rows = ROWS_TO_START + (known === undefined ? ROWS_TO_ADD_USER : 0);
    // 枠が尽きていれば、番号を使い終えずに断る。枠が戻ってから、同じ番号で入れるようにするため
    if (!(await takeRows(c, rows))) return failure(c, 429, 'login_limit');
    if (!(await spendCode(DB, matched, now()))) return failure(c, 400, 'invalid_code');
    clearCodeBrowser(c);
    return enter(c, known ?? (await addUser(DB, email, now())), email);
  });

  app.post('/login/passkey/challenge', async (c) => {
    const { value, cookie } = await issueChallenge(c.env.LOGIN_KEY, 'login', now());
    setChallenge(c, cookie);
    return c.json<LoginChallenge>({ challenge: value, rpId: relyingParty(c.env).rpId });
  });

  app.post('/login/passkey', async (c) => {
    const { DB, LOGIN_KEY, ALLOWED_EMAILS } = c.env;
    const body = await read(c, passkeyLoginSchema);
    const challenge = await readChallenge(LOGIN_KEY, 'login', challengeCookie(c), now());
    clearChallenge(c);
    const passkey = body && challenge && (await verifyPasskey(c.env, body, challenge));
    if (!passkey || !isAllowed(ALLOWED_EMAILS, passkey.email)) {
      return failure(c, 400, 'invalid_passkey');
    }
    // challenge とパスキーの 1 行ずつも書く
    if (!(await takeRows(c, 2 + ROWS_TO_START))) return failure(c, 429, 'login_limit');
    if (
      !(await spendChallenge(DB, challenge)) ||
      !(await usePasskey(DB, body.id, passkey.signCount, now()))
    ) {
      return failure(c, 400, 'invalid_passkey');
    }
    return enter(c, passkey.userId, passkey.email);
  });

  app.post('/logout', async (c) => {
    const token = sessionToken(c);
    if (token !== undefined) await endSession(c.env, token, now());
    clearSession(c);
    return c.body(null, 204);
  });

  return app;
}

/** ログインした人が、自分の設定を見て直す経路。`/api` の下 */
export function accountRoutes(now: () => number) {
  const app = new Hono<SignedInEnv>();

  const takeRows = (c: Context<SignedInEnv>, rows: number) =>
    take(c.env.DB, [rowsCount(c.env.LOGIN_ROW_LIMIT, now(), COUNTING + rows)]);

  app.get('/session', async (c) => {
    const { email, userId } = c.var.session;
    const has = (await passkeysOf(c.env.DB, userId)).length > 0;
    return c.json<Session>({ userId, email, hasPasskey: has });
  });

  app.get('/settings', async (c) => {
    const { DB, PHOTO_STORAGE_LIMIT } = c.env;
    const { email, userId } = c.var.session;
    return c.json<Settings>({
      email,
      tokens: await tokensOf(DB, userId),
      passkeys: await passkeysOf(DB, userId),
      photoStorage: { used: await usedBytes(DB), limit: Number(PHOTO_STORAGE_LIMIT) },
    });
  });

  app.delete('/sessions/others', async (c) => {
    await endOtherSessions(c.env, c.var.session, now());
    return c.body(null, 204);
  });

  app.post('/passkeys/challenge', async (c) => {
    const { session } = c.var;
    if (!isFresh(session, now())) return failure(c, 403, 'login_again');
    const registered = await passkeysOf(c.env.DB, session.userId);
    if (registered.length >= LOGIN.passkeys) return failure(c, 409, 'too_many_passkeys');
    const use = `add:${session.tokenHash}` as const;
    const { value, cookie } = await issueChallenge(c.env.LOGIN_KEY, use, now());
    setChallenge(c, cookie);
    return c.json<AddChallenge>({
      challenge: value,
      rpId: relyingParty(c.env).rpId,
      userId: session.userId,
      email: session.email,
      registeredIds: registered.map(({ id }) => id),
    });
  });

  app.post('/passkeys', async (c) => {
    const { DB, LOGIN_KEY } = c.env;
    const { userId, tokenHash } = c.var.session;
    if (!isFresh(c.var.session, now())) return failure(c, 403, 'login_again');
    const body = await read(c, addPasskeySchema);
    const cookie = challengeCookie(c);
    const challenge = await readChallenge(LOGIN_KEY, `add:${tokenHash}`, cookie, now());
    clearChallenge(c);
    const verified = body && challenge && (await verifyNewPasskey(c.env, body, challenge));
    if (!verified) return failure(c, 400, 'invalid_passkey');
    // challenge とパスキーの 1 行ずつを書く
    if (!(await takeRows(c, 2))) return failure(c, 429, 'login_limit');
    if (!(await spendChallenge(DB, challenge))) return failure(c, 400, 'invalid_passkey');
    const { id, device } = body;
    const added = await insertPasskey(DB, { id, userId, device, ...verified, createdAt: now() });
    if (added) return c.json<Passkey>(added, 201);
    const count = (await passkeysOf(DB, userId)).length;
    return count >= LOGIN.passkeys
      ? failure(c, 409, 'too_many_passkeys')
      : failure(c, 400, 'invalid_passkey');
  });

  app.delete('/passkeys/:id', async (c) => {
    const { userId } = c.var.session;
    const id = c.req.param('id');
    if (!(await hasPasskey(c.env.DB, userId, id))) return failure(c, 404, 'not_found');
    if (!(await takeRows(c, 1))) return failure(c, 429, 'login_limit');
    await deletePasskey(c.env.DB, userId, id);
    return c.body(null, 204);
  });

  return app;
}
