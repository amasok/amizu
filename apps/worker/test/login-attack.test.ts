// ログインを壊しにいく側のテスト。ふつうの道は login.test.ts
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { isAllowed } from '../src/auth/allowed.ts';
import { hashToken } from '../src/auth/secrets.ts';
import { Authenticator } from './support/authenticator.ts';
import { Browser, wrong } from './support/browser.ts';
import { gated } from './support/gated.ts';
import { metered } from './support/metered.ts';
import { count, ORIGIN, outcome, Server, SESSION } from './support/server.ts';

const A = 'a@example.com';
const B = 'b@example.com';
const STRANGER = 'stranger@example.com';
const CHALLENGE = '__Host-amizu-challenge';
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

const userIdOf = async (email: string) =>
  (await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<string>('id')) ??
  '';
const countedRows = async () =>
  (await env.DB.prepare("SELECT sum(amount) AS n FROM login_counts WHERE name = 'rows'").first<
    number | null
  >('n')) ?? 0;

/** 同じ Cookie を持つ別のタブ */
function tab(browser: Browser): Browser {
  const copy = new Browser(browser.server);
  for (const [name, value] of browser.cookies) copy.cookies.set(name, value);
  return copy;
}

async function withPasskey(server: Server, email = A) {
  const browser = new Browser(server);
  await browser.loginByCode(email);
  const key = await Authenticator.create();
  expect((await browser.addPasskey(key)).status).toBe(201);
  return { browser, key, userId: await userIdOf(email) };
}

describe('割り込み', () => {
  it('使った日を延ばす途中でログアウトしても、セッションは生き返らない', async () => {
    const server = new Server();
    const browser = new Browser(server);
    await browser.loginByCode(A);
    const copy = tab(browser);
    const gate = gated(env.DB, /^update "sessions"/i);
    server.env.DB = gate.DB;
    server.time += DAY;

    const slow = tab(browser).send('GET', '/session');
    await gate.reached;
    expect((await browser.post('/logout')).status).toBe(204);
    gate.open();
    await slow;

    expect(await count('sessions')).toBe(0);
    expect(await copy.isIn()).toBe(false);
  });

  it('ログインの途中でパスキーを外すと、入れず、セッションも作らない', async () => {
    const server = new Server();
    const { browser, key, userId } = await withPasskey(server);
    const gate = gated(env.DB, /^update "passkeys"/i);
    server.env.DB = gate.DB;

    const other = new Browser(server);
    const login = other.loginByPasskey(key, userId);
    await gate.reached;
    expect((await browser.send('DELETE', `/passkeys/${key.id}`)).status).toBe(204);
    gate.open();

    expect(await outcome(await login)).toEqual([400, 'invalid_passkey']);
    expect(other.cookies.has(SESSION)).toBe(false);
    expect(await count('sessions')).toBe(1);
  });

  it('正しい番号と間違いを混ぜて同時に送っても、通るのは 1 回まで。間違いは 5 回を超えない', async () => {
    const server = new Server();
    const code = await new Browser(server).requestCode(A);
    for (let i = 0; i < 4; i++) await new Browser(server).checkCode(A, wrong(code));
    const guesses = [wrong(code), code, wrong(code), code, wrong(code)];
    const responses = await Promise.all(
      guesses.map((guess) => new Browser(server).checkCode(A, guess)),
    );
    const passed = responses.filter(({ status }) => status === 200).length;
    expect(passed).toBeLessThanOrEqual(1);
    expect(await count('sessions')).toBe(passed);
    const row = await env.DB.prepare('SELECT failures FROM email_codes').first<number>('failures');
    expect(row ?? 0).toBeLessThanOrEqual(5);
    expect((await new Browser(server).checkCode(A, code)).status).toBe(400);
  });

  it('応答は、許可したアドレスでも D1 の書き込みを待たない', async () => {
    const gate = gated(env.DB, /insert into "login_counts"/i);
    const server = new Server({ DB: gate.DB });
    const { response, finished } = await server.respond('/api/login/code', {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: A }),
    });
    expect(response.status).toBe(202);
    expect(server.mails).toEqual([]);
    gate.open();
    await finished;
    expect(server.mails).toHaveLength(1);
  });
});

describe('同時に動いても、数えた行は書いた行より少なくならない', () => {
  async function measure(setup: (server: Server) => Promise<() => Promise<unknown>>) {
    const { DB, written } = metered(env.DB);
    const server = new Server({ DB });
    const action = await setup(server);
    const before = [await countedRows(), written()] as const;
    await action();
    return { counted: (await countedRows()) - before[0], written: written() - before[1] };
  }

  it('日をまたいだ直後の、同時の要求', async () => {
    const result = await measure(async (server) => {
      const browser = new Browser(server);
      await browser.loginByCode(A);
      server.time += DAY;
      // 前の日の数は、数え直しになるので消しておく
      await env.DB.prepare('DELETE FROM login_counts').run();
      return () => Promise.all(Array.from({ length: 6 }, () => tab(browser).isIn()));
    });
    expect(result.written).toBeGreaterThan(0);
    expect(result.counted).toBeGreaterThanOrEqual(result.written);
  });

  it.each(['logout', 'delete'])('同時の %s', async (kind) => {
    const result = await measure(async (server) => {
      const { browser, key } = await withPasskey(server);
      return () =>
        Promise.all(
          Array.from({ length: 4 }, () =>
            kind === 'logout'
              ? tab(browser).post('/logout')
              : tab(browser).send('DELETE', `/passkeys/${key.id}`),
          ),
        );
    });
    expect(result.written).toBeGreaterThan(0);
    expect(result.counted).toBeGreaterThanOrEqual(result.written);
  });

  it('期限が切れた行の片付けが重なる', async () => {
    const result = await measure(async (server) => {
      const { key, userId } = await withPasskey(server);
      await env.DB.batch(
        Array.from({ length: 25 }, (_, index) =>
          env.DB.prepare('INSERT INTO used_challenges VALUES (?, 1)').bind(`old-${String(index)}`),
        ),
      );
      return () =>
        Promise.all(
          Array.from({ length: 3 }, () => new Browser(server).loginByPasskey(key, userId)),
        );
    });
    expect(result.counted).toBeGreaterThanOrEqual(result.written);
  });
});

describe('片付け', () => {
  it('期限がちょうどの行は消し、1 ミリ秒でも残っている行は消さない', async () => {
    const server = new Server();
    const { key, userId } = await withPasskey(server);
    const now = server.time;
    const tables = [
      ['email_codes', 'email', (id: string) => [id, 'x', 0]],
      ['sessions', 'token_hash', (id: string) => [id, userId, 0, 0]],
      ['used_challenges', 'value', (id: string) => [id]],
      ['login_counts', 'name', (id: string) => [id, 'p', 1]],
    ] as const;
    for (const [table, , values] of tables) {
      for (const [id, expiresAt] of [
        ['gone', now],
        ['kept', now + 1],
      ] as const) {
        const bound = [...values(id), expiresAt];
        const marks = bound.map(() => '?').join();
        await env.DB.prepare(`INSERT INTO ${table} VALUES (${marks})`)
          .bind(...bound)
          .run();
      }
    }
    await new Browser(server).loginByPasskey(key, userId);
    for (const [table, column] of tables) {
      const { results } = await env.DB.prepare(
        `SELECT ${column} AS id FROM ${table} WHERE ${column} IN ('gone', 'kept')`,
      ).all();
      expect([table, results]).toEqual([table, [{ id: 'kept' }]]);
    }
  });

  it('送った数は、片付けの後も、期間の中なら残る', async () => {
    const server = new Server({ MAIL_MONTHLY_LIMIT: '1' });
    const { key, userId } = await withPasskey(server);
    server.time += 2 * DAY;
    await env.DB.prepare('INSERT INTO used_challenges VALUES (?, 1)').bind('old').run();
    await new Browser(server).loginByPasskey(key, userId);
    expect(await count('used_challenges')).toBe(1);
    await new Browser(server).post('/login/code', { email: A });
    // 月の上限に届いたままなので、2 通目は出ない
    expect(server.mails).toHaveLength(1);
  });
});

describe('許可したアドレスかを、応答から見分けられない', () => {
  const seen = async (response: Response) => [
    response.status,
    await response.text(),
    [...response.headers],
  ];

  it('番号の確かめは、どの断り方も、本文とヘッダまで同じ', async () => {
    const server = new Server();
    const check = async (email: string, code: string) =>
      seen(await new Browser(server).checkCode(email, code));
    const expected = await check(STRANGER, '000000');
    expect(expected[0]).toBe(400);
    expect(await check(A, '000000')).toEqual(expected);

    const locked = await new Browser(server).requestCode(A);
    for (let i = 0; i < 5; i++) expect(await check(A, wrong(locked))).toEqual(expected);
    expect(await check(A, locked)).toEqual(expected);

    const removed = await new Browser(server).requestCode(B);
    server.env.ALLOWED_EMAILS = A;
    expect(await check(B, removed)).toEqual(expected);

    const expired = await new Browser(server).requestCode(A);
    server.time += 10 * MINUTE;
    expect(await check(A, expired)).toEqual(expected);
    // どれも、同じ時間だけ待たせる
    expect(new Set(server.waits.filter((wait) => wait > 0))).toEqual(new Set([300]));
  });

  it.each<[string, Partial<Env>]>([
    ['行の枠がない', { LOGIN_ROW_LIMIT: '0' }],
    ['メールの枠がない', { MAIL_DAILY_LIMIT: '0' }],
    ['署名の鍵が短い', { LOGIN_KEY: 'short' }],
  ])('番号の申し込みは、%s ときも同じ応答', async (_name, settings) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const server = new Server(settings);
    const answers = [];
    for (const email of [STRANGER, A]) {
      answers.push(await seen(await new Browser(server).post('/login/code', { email })));
    }
    expect(answers[0]?.[0]).toBe(202);
    expect(answers[1]).toEqual(answers[0]);
  });
});

describe('許可の一覧の書き方', () => {
  it.each([
    `${A}\r\n${B}\r\n`,
    `\t${A},,${B},`,
    `\uFEFF${A}\u3000${B}`,
    `${A.toUpperCase()} , ${B}`,
  ])('%j は、2 人とも通す', (list) => {
    expect([isAllowed(list, A), isAllowed(list, B), isAllowed(list, '')]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it.each(['*', '*@example.com', 'example.com', `x${A}`, `${A}.evil.example.com`, ',', ' '])(
    '%j は、通さない',
    (list) => {
      expect(isAllowed(list, A)).toBe(false);
    },
  );
});

describe('壊れた入力と偽の Cookie', () => {
  const bodies: [string, string, number][] = [
    ['空', '', 400],
    ['JSON でない', '{', 400],
    ['null', 'null', 400],
    ['配列', '[]', 400],
    ['知らない欄', `{"__proto__":{"email":"${A}"}}`, 400],
    ['深い入れ子', `${'['.repeat(10_000)}${']'.repeat(10_000)}`, 400],
    ['大きすぎる', JSON.stringify({ email: 'a'.repeat(40_000) }), 413],
  ];
  it.each(bodies)('本文が%sなら断り、D1 に書かない', async (_name, body, status) => {
    const { DB, written } = metered(env.DB);
    const server = new Server({ DB });
    for (const path of ['/login/code', '/login/code/check', '/login/passkey']) {
      const response = await server.fetch(`/api${path}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body,
      });
      expect([path, response.status]).toEqual([path, status]);
    }
    expect([written(), server.mails.length]).toEqual([0, 0]);
  });

  it.each(['１２３４５６', '12345', '1234567', '123456\n', ' 123456', '12345a'])(
    '番号が %j なら、数えずに断る',
    async (code) => {
      const server = new Server();
      await new Browser(server).requestCode(A);
      const response = await new Browser(server).checkCode(A, code);
      expect(await outcome(response)).toEqual([400, 'invalid_code']);
      const failures = env.DB.prepare('SELECT failures FROM email_codes');
      expect(await failures.first<number>('failures')).toBe(0);
    },
  );

  it.each(['a', '!!!!', 'A'.repeat(4_096)])(
    'パスキーの欄が %j でも、500 にしない',
    async (value) => {
      const server = new Server();
      const { browser, key, userId } = await withPasskey(server);
      const next = await Authenticator.create();
      for (const field of ['clientDataJSON', 'authenticatorData', 'signature', 'userHandle']) {
        const body = { ...(await key.assert(await browser.challenge(), userId)), [field]: value };
        expect((await browser.post('/login/passkey', body)).status).toBe(400);
      }
      for (const field of ['clientDataJSON', 'attestationObject']) {
        const { challenge } = await (
          await browser.post('/passkeys/challenge')
        ).json<{ challenge: string }>();
        const body = { ...(await next.attest(challenge)), device: 'phone', [field]: value };
        expect((await browser.post('/passkeys', body)).status).toBe(400);
      }
      expect(await count('passkeys')).toBe(1);
    },
  );

  it('ログインしていない人は、設定にもパスキーにも届かず、D1 に書かない', async () => {
    const { DB, written } = metered(env.DB);
    const server = new Server({ DB });
    const { key } = await withPasskey(server);
    const hash = await hashToken('A'.repeat(43));
    await env.DB.prepare('UPDATE sessions SET token_hash = ?').bind(hash).run();
    const before = written();
    // D1 の中身 (ハッシュ) が漏れても、Cookie には使えない。名前の違う Cookie も読まない
    for (const [name, value] of [
      [SESSION, ''],
      [SESSION, hash],
      ['amizu-session', 'A'.repeat(43)],
    ] as const) {
      const browser = new Browser(server);
      browser.cookies.set(name, value);
      for (const [method, path] of [
        ['GET', '/session'],
        ['GET', '/settings'],
        ['POST', '/passkeys/challenge'],
        ['POST', '/passkeys'],
        ['DELETE', `/passkeys/${key.id}`],
      ] as const) {
        const response = await browser.send(method, path);
        expect([path, ...(await outcome(response))]).toEqual([path, 401, 'unauthorized']);
      }
    }
    expect([written(), await count('passkeys')]).toEqual([before, 1]);
  });

  it('別の鍵で署名した challenge は使えない', async () => {
    const server = new Server();
    const { key, userId } = await withPasskey(server);
    const forger = new Server({ LOGIN_KEY: 'another-login-key-0123456789abcdef' });
    forger.time = server.time;
    const browser = new Browser(forger);
    const body = await key.assert(await browser.challenge(), userId);
    const victim = new Browser(server);
    victim.cookies.set(CHALLENGE, browser.cookies.get(CHALLENGE) ?? '');
    expect(await outcome(await victim.post('/login/passkey', body))).toEqual([
      400,
      'invalid_passkey',
    ]);
  });

  it('ほかの人のパスキーと同じ ID は登録できず、持ち主は変わらない', async () => {
    const server = new Server();
    const { key, userId } = await withPasskey(server);
    const other = new Browser(server);
    await other.loginByCode(B);
    expect(await outcome(await other.addPasskey(key))).toEqual([400, 'invalid_passkey']);
    const settings = await (await other.send('GET', '/settings')).json<{ passkeys: unknown[] }>();
    expect(settings.passkeys).toEqual([]);
    const login = await new Browser(server).loginByPasskey(key, userId);
    expect(await login.json()).toMatchObject({ email: A });
  });
});

it('どの失敗でも、ログには決まった文だけを出す', async () => {
  const logs = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => undefined),
  );
  const server = new Server();
  const { browser, key, userId } = await withPasskey(server);
  const secret = `${A} ${browser.cookies.get(SESSION) ?? ''} 123456`;

  server.mailAnswer = () => Promise.reject(new Error(secret));
  await new Browser(server).post('/login/code', { email: A });
  await new Browser(server).loginByPasskey(key, userId, { origin: 'https://evil.example.com' });
  await new Browser(server).post('/login/passkey', { id: secret });

  // 片付けの失敗は、ログインを止めない
  const failing = (pattern: RegExp) =>
    ({
      prepare: (query: string) => {
        if (pattern.test(query)) throw new Error(secret);
        return env.DB.prepare(query);
      },
      batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
    }) as unknown as D1Database;
  server.env.DB = failing(/SELECT count\(\*\) FROM \(SELECT 1/);
  expect((await new Browser(server).loginByPasskey(key, userId)).status).toBe(200);
  server.env.DB = failing(/./);
  expect((await browser.post('/logout')).status).toBe(500);
  expect((await new Browser(server).checkCode(A, '000000')).status).toBe(500);

  const lines = logs.flatMap((log) => log.mock.calls);
  expect(lines).toEqual(
    expect.arrayContaining([['login_mail_failed'], ['login_cleanup_failed'], ['unhandled_error']]),
  );
  for (const line of lines) {
    expect(['login_mail_failed', 'login_cleanup_failed', 'unhandled_error']).toContain(line[0]);
    expect(line).toHaveLength(1);
  }
});
