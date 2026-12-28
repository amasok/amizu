import {
  type CreatedToken,
  createdTokenSchema,
  settingsSchema,
  USER_HEADER,
} from '@amizu/contract';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { Authenticator } from './support/authenticator.ts';
import { Browser, codeIn } from './support/browser.ts';
import { metered } from './support/metered.ts';
import { count, outcome, Server, SESSION } from './support/server.ts';

const A = 'a@example.com';
const B = 'b@example.com';
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const DENIED = [401, 'unauthorized'];
const OTHER_USER = [409, 'other_user'];

const loggedIn = async (server: Server, email = A) => {
  const browser = new Browser(server);
  expect((await browser.loginByCode(email)).status).toBe(200);
  return browser;
};
const create = (browser: Browser, name = 'ためし用') =>
  browser.post('/tokens', { name, scope: 'read' });
const created = async (browser: Browser, name?: string): Promise<CreatedToken> =>
  createdTokenSchema.parse(await (await create(browser, name)).json());
const listed = async (browser: Browser) =>
  settingsSchema.parse(await (await browser.send('GET', '/settings')).json()).tokens;
const callMcp = (server: Server, secret: string) =>
  server.fetch('/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });

describe('トークン', () => {
  it('作った応答だけにトークンが入り、D1 にはハッシュだけを置く。90 日で切れる', async () => {
    const server = new Server();
    const browser = await loggedIn(server);
    const { secret, ...token } = await created(browser, ' チャットのエージェント ');
    expect(secret).toMatch(/^amizu_[\w-]{43}$/);
    expect(token).toEqual({
      id: token.id,
      name: 'チャットのエージェント',
      scope: 'read',
      expiresAt: server.time + 90 * DAY,
      lastUsedAt: null,
    });
    expect(await listed(browser)).toEqual([token]);
    const { results } = await env.DB.prepare('SELECT * FROM tokens').all();
    expect(JSON.stringify(results)).not.toContain(secret.slice('amizu_'.length));
    // 止めるための ID では入れない
    for (const wrong of [token.id, `amizu_${'A'.repeat(43)}`, secret.toLowerCase()]) {
      expect(await outcome(await callMcp(server, wrong))).toEqual(DENIED);
    }
    server.time = token.expiresAt - 1;
    expect((await callMcp(server, secret)).status).toBe(200);
    server.time += 1;
    expect(await outcome(await callMcp(server, secret))).toEqual(DENIED);
  });

  it('作れるのは、ログインしてから 10 分まで', async () => {
    const server = new Server();
    const browser = await loggedIn(server);
    server.time += 10 * MINUTE - 1;
    expect((await create(browser)).status).toBe(201);
    server.time += 1;
    expect(await outcome(await create(browser))).toEqual([403, 'login_again']);
    expect(await count('tokens')).toBe(1);
  });

  it.each([
    { name: '', scope: 'read' },
    { name: '\u202e', scope: 'read' },
    { name: 'x'.repeat(61), scope: 'read' },
    { name: 'x' },
    { name: 'x', scope: 'admin' },
    { name: 'x', scope: ['write'] },
    { name: 'x', scope: 'read', userId: 'x' },
  ])('%j は断る', async (body) => {
    const browser = await loggedIn(new Server());
    expect(await outcome(await browser.post('/tokens', body))).toEqual([400, 'invalid_request']);
    expect(await count('tokens')).toBe(0);
  });

  it('1 人 5 個まで。同時に作っても超えない。止めたものと切れたものは数えない', async () => {
    const server = new Server();
    const browser = await loggedIn(server);
    const first = await created(browser);
    const responses = await Promise.all(Array.from({ length: 6 }, () => create(browser)));
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 201, 201, 201, 409, 409]);
    expect(await outcome(await create(browser))).toEqual([409, 'too_many_tokens']);
    expect((await create(await loggedIn(server, B))).status).toBe(201);
    await browser.send('DELETE', `/tokens/${first.id}`);
    expect((await create(browser)).status).toBe(201);
    server.time += 90 * DAY;
    const later = await loggedIn(server);
    expect((await create(later)).status).toBe(201);
    // 切れたものも、しばらくは一覧に残る
    expect(await listed(later)).toHaveLength(6);
    server.time += 30 * DAY;
    await loggedIn(server);
    expect(await listed(await loggedIn(server))).toHaveLength(1);
  });

  it('止めると、すぐに使えない。ほかの人のものは、ないものと同じ 404 で止められない', async () => {
    const server = new Server();
    const browser = await loggedIn(server);
    const { id, secret } = await created(browser);
    const other = await loggedIn(server, B);
    const missing = [404, 'not_found'];
    expect(await outcome(await other.send('DELETE', `/tokens/${id}`))).toEqual(missing);
    expect(await outcome(await other.send('DELETE', '/tokens/x'))).toEqual(missing);
    expect(await listed(other)).toEqual([]);
    expect((await callMcp(server, secret)).status).toBe(200);
    // 枠を使い切っていても、止めることは必ずできる
    server.env.LOGIN_ROW_LIMIT = '0';
    expect((await browser.send('DELETE', `/tokens/${id}`)).status).toBe(204);
    expect(await outcome(await callMcp(server, secret))).toEqual(DENIED);
  });

  it('使った日を残すのは 1 日 1 回まで。枠が尽きていても使える', async () => {
    const { DB, written } = metered(env.DB);
    const server = new Server({ DB });
    const browser = await loggedIn(server);
    const counted = () =>
      env.DB.prepare(`SELECT sum(amount) AS n FROM login_counts WHERE name = 'rows'`).first<number>(
        'n',
      );
    /** [数えた行, 書いた行] */
    const measure = async (action: () => Promise<unknown>) => {
      const before = [(await counted()) ?? 0, written()] as const;
      await action();
      return [((await counted()) ?? 0) - before[0], written() - before[1]];
    };
    let token: CreatedToken | undefined;
    expect(await measure(async () => (token = await created(browser)))).toEqual([2, 2]);
    const { id = '', secret = '' } = token ?? {};
    expect(await measure(() => callMcp(server, secret))).toEqual([2, 2]);
    server.time += MINUTE;
    expect(await measure(() => callMcp(server, secret))).toEqual([0, 0]);
    expect(await measure(() => callMcp(server, `amizu_${'A'.repeat(43)}`))).toEqual([0, 0]);
    expect(await listed(browser)).toMatchObject([{ lastUsedAt: server.time - MINUTE }]);
    server.time += DAY;
    const limit = server.env.LOGIN_ROW_LIMIT;
    server.env.LOGIN_ROW_LIMIT = '0';
    expect(await measure(() => callMcp(server, secret))).toEqual([0, 0]);
    server.env.LOGIN_ROW_LIMIT = limit;
    await browser.isIn();
    expect(await measure(() => browser.send('DELETE', `/tokens/${id}`))).toEqual([2, 2]);
  });
});

describe('ほかの端末のログアウト', () => {
  it('いまの端末のほかを全部切る。ほかの人と、トークンはそのまま', async () => {
    const { DB, written } = metered(env.DB);
    const server = new Server({ DB });
    const [here, ...others] = [
      await loggedIn(server),
      await loggedIn(server),
      await loggedIn(server),
    ];
    const someone = await loggedIn(server, B);
    const { secret } = await created(here);
    server.env.LOGIN_ROW_LIMIT = '0';
    const before = written();
    expect((await here.send('DELETE', '/sessions/others')).status).toBe(204);
    expect(written() - before).toBe(2);
    for (const other of others) expect(await other.isIn()).toBe(false);
    expect([await here.isIn(), await someone.isIn()]).toEqual([true, true]);
    expect((await callMcp(server, secret)).status).toBe(200);
    expect((await here.send('DELETE', '/sessions/others')).status).toBe(204);
    expect(written() - before).toBe(2);
  });
});

describe('別のタブで人が替わったとき', () => {
  it('前の人の画面からの要求を、読むのも書くのも断る', async () => {
    const server = new Server();
    const tab = await loggedIn(server);
    const next = await loggedIn(server, B);
    // Cookie は、2 つのタブで同じになる
    tab.cookies.set(SESSION, next.cookies.get(SESSION) ?? '');
    const work = { id: crypto.randomUUID(), name: 'くま' };
    for (const [method, path, body] of [
      ['POST', '/works', work],
      ['POST', '/tokens', { name: 'x', scope: 'read' }],
      ['POST', '/passkeys/challenge', {}],
      ['DELETE', '/sessions/others', undefined],
      ['GET', '/works', undefined],
      ['GET', '/settings', undefined],
    ] as const) {
      expect(await outcome(await tab.send(method, path, body))).toEqual(OTHER_USER);
    }
    expect([await count('works'), await count('tokens')]).toEqual([0, 0]);
    // 元の人でログインし直せば、続けられる
    await tab.loginByCode(A);
    expect((await tab.post('/works', work)).status).toBe(201);
  });

  it('書き込みも読み取りも、だれの画面かを必ず書かせる', async () => {
    const server = new Server();
    const { Cookie } = await server.signIn(A);
    const send = (method: string, headers: Record<string, string> = {}) =>
      server.fetch('/api/works', {
        method,
        headers: {
          Cookie,
          Origin: 'https://amizu.example.com',
          'Content-Type': 'application/json',
          ...headers,
        },
        ...(method === 'POST' && { body: JSON.stringify({ id: crypto.randomUUID(), name: 'x' }) }),
      });
    expect(await outcome(await send('POST'))).toEqual(OTHER_USER);
    expect(await outcome(await send('POST', { [USER_HEADER]: '' }))).toEqual(OTHER_USER);
    expect(await outcome(await send('GET'))).toEqual(OTHER_USER);
  });
});

describe('ログインの枠が尽きているとき', () => {
  it('正しい番号を使用済みにせず、枠が戻れば同じ番号で入れる', async () => {
    const server = new Server();
    const browser = new Browser(server);
    const code = await browser.requestCode(A);
    const limit = server.env.LOGIN_ROW_LIMIT;
    server.env.LOGIN_ROW_LIMIT = '0';
    for (let i = 0; i < 6; i++) {
      expect(await outcome(await browser.checkCode(A, code))).toEqual([429, 'login_limit']);
    }
    expect(await count('users')).toBe(0);
    server.env.LOGIN_ROW_LIMIT = limit;
    expect(codeIn(server.mails[0]?.text)).toBe(code);
    expect((await browser.checkCode(A, code)).status).toBe(200);
    expect(await outcome(await browser.checkCode(A, code))).toEqual([400, 'invalid_code']);
  });

  it('パスキーの challenge も、使用済みにしない', async () => {
    const server = new Server();
    const browser = await loggedIn(server);
    await browser.addPasskey(await Authenticator.create());
    const spent = await count('used_challenges');
    server.env.LOGIN_ROW_LIMIT = '0';
    const response = await browser.addPasskey(await Authenticator.create());
    expect(await outcome(response)).toEqual([429, 'login_limit']);
    expect(await count('used_challenges')).toBe(spent);
  });
});
