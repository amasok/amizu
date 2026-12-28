import { type Passkey, sessionSchema, settingsSchema } from '@amizu/contract';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { isAllowed } from '../src/auth/allowed.ts';
import { periodsAt } from '../src/auth/counts.ts';
import { clientKey } from '../src/app/guards.ts';
import { Authenticator, type Overrides } from './support/authenticator.ts';
import { Browser, codeIn, headersOf, wrong } from './support/browser.ts';
import { metered } from './support/metered.ts';
import { count, jpeg, ORIGIN, outcome, Server, SESSION } from './support/server.ts';

const A = 'a@example.com';
const B = 'b@example.com';
const STRANGER = 'stranger@example.com';
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const DENIED = [401, 'unauthorized'];
const BAD_CODE = [400, 'invalid_code'];
const BAD_PASSKEY = [400, 'invalid_passkey'];

const rowsOf = async (table: string) =>
  (await env.DB.prepare(`SELECT * FROM ${table}`).all()).results;
const counted = async (name: string) =>
  (await env.DB.prepare('SELECT sum(amount) FROM login_counts WHERE name = ?')
    .bind(name)
    .first<number>('sum(amount)')) ?? 0;
const userIdOf = async (email: string) =>
  (await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<string>('id')) ??
  '';

/** 番号でログインし、パスキーを 1 つ登録したブラウザ */
async function withPasskey(server: Server, email = A, key?: Authenticator) {
  const browser = new Browser(server);
  await browser.loginByCode(email);
  const passkey = key ?? (await Authenticator.create());
  expect((await browser.addPasskey(passkey)).status).toBe(201);
  return { browser, key: passkey, userId: await userIdOf(email) };
}

describe('番号の申し込み', () => {
  it('許可したアドレスに、Resend から番号を送る。番号は HMAC だけを残す', async () => {
    const server = new Server();
    const code = await new Browser(server).requestCode(' A@Example.com ');
    expect(code).toMatch(/^[0-9]{6}$/);
    expect(server.mails).toEqual([
      {
        url: 'https://api.resend.com/emails',
        authorization: 'Bearer example-resend-key',
        from: 'amizu@example.com',
        to: [A],
        subject: 'amizu のログイン番号',
        text: expect.stringContaining('10 分') as unknown,
      },
    ]);
    expect(JSON.stringify(await rowsOf('email_codes'))).not.toContain(code);
  });

  it('許可していないアドレスは、応答が同じで、D1 に書かず、メールも送らない', async () => {
    const { DB, written } = metered(env.DB);
    const server = new Server({ DB });
    const browser = new Browser(server);
    const answers = [];
    for (const email of [STRANGER, A]) {
      const response = await browser.post('/login/code', { email });
      answers.push([response.status, await response.text(), headersOf(response)]);
      if (email === STRANGER) {
        expect(written()).toBe(0);
        expect(server.mails).toEqual([]);
      }
    }
    expect(answers[0]).toEqual(answers[1]);
    // 番号の確かめも同じ。断るまでの時間もそろえる
    const { waits } = server;
    waits.length = 0;
    const before = written();
    const unknown = await browser.checkCode(STRANGER, '000000');
    expect(written()).toBe(before);
    const known = await browser.checkCode(A, wrong(codeIn(server.mails[0]?.text)));
    expect(written()).toBe(before + 1);
    expect([await outcome(unknown), await outcome(known)]).toEqual([BAD_CODE, BAD_CODE]);
    expect(waits).toEqual([300, 300]);
  });

  it('応答は、メールを送り終えるのを待たない', async () => {
    const server = new Server();
    const answer = Promise.withResolvers<Response>();
    server.mailAnswer = () => answer.promise;
    const { response, finished } = await server.respond('/api/login/code', {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: A }),
    });
    expect(response.status).toBe(202);
    answer.resolve(Response.json({}));
    await finished;
    expect(server.mails).toHaveLength(1);
  });

  it.each<[string, Partial<Env>]>([
    ['Resend の鍵', { RESEND_API_KEY: '' }],
    ['差出人', { MAIL_FROM: '' }],
  ])('%s がなければ、どのアドレスでも同じに断る', async (_name, settings) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const server = new Server(settings);
    for (const email of [A, STRANGER]) {
      const response = await new Browser(server).post('/login/code', { email });
      expect(await outcome(response)).toEqual([500, 'internal_error']);
    }
    expect(server.mails).toEqual([]);
    expect(await count('login_counts')).toBe(0);
  });

  it('署名の鍵が短ければ、番号もパスキーも断る', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const server = new Server({ LOGIN_KEY: 'short' });
    const browser = new Browser(server);
    await browser.post('/login/code', { email: A });
    expect(server.mails).toEqual([]);
    expect((await browser.checkCode(A, '000000')).status).toBe(500);
    expect((await browser.post('/login/passkey/challenge')).status).toBe(500);
  });

  it('送れなくても応答は変わらず、アドレスと番号をログに出さない', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const server = new Server();
    server.mailAnswer = () => Promise.resolve(new Response(A, { status: 500 }));
    expect((await new Browser(server).post('/login/code', { email: A })).status).toBe(202);
    expect(log.mock.calls).toEqual([['login_mail_failed']]);
  });

  it.each(['', 'a', 'a@', `a@example.com\n${B}`, `${A},${B}`, [A], null])(
    'メールアドレスでない %j は断る',
    async (email) => {
      const server = new Server();
      const response = await new Browser(server).post('/login/code', { email });
      expect(await outcome(response)).toEqual([400, 'invalid_request']);
      expect(server.mails).toEqual([]);
    },
  );
});

describe('番号でのログイン', () => {
  it('ログインでき、Cookie の属性を付け、D1 にはハッシュだけを置く', async () => {
    const server = new Server();
    const browser = new Browser(server);
    const response = await browser.loginByCode(A);
    expect(sessionSchema.parse(await response.json())).toEqual({
      userId: await userIdOf(A),
      email: A,
      hasPasskey: false,
    });
    const [cookie = ''] = response.headers
      .getSetCookie()
      .filter((line) => line.startsWith(SESSION));
    const [value, ...attributes] = cookie.split('; ');
    expect(value).toMatch(/^__Host-amizu-session=[\w-]{43}$/);
    expect(attributes.sort()).toEqual([
      'HttpOnly',
      'Max-Age=15552000',
      'Path=/',
      'SameSite=Lax',
      'Secure',
    ]);
    expect(JSON.stringify(await rowsOf('sessions'))).not.toContain(browser.cookies.get(SESSION));
    expect(await browser.isIn()).toBe(true);
    expect((await browser.send('GET', '/works')).status).toBe(200);
  });

  it('10 分で使えなくなる', async () => {
    const server = new Server();
    const [a, b] = [new Browser(server), new Browser(server)];
    const codes = [await a.requestCode(A), await b.requestCode(B)] as const;
    server.time += 10 * MINUTE - 1;
    expect((await a.checkCode(A, codes[0])).status).toBe(200);
    server.time += 1;
    expect(await outcome(await b.checkCode(B, codes[1]))).toEqual(BAD_CODE);
  });

  it('5 回間違えると、正しい番号でも断る。4 回なら通る', async () => {
    const server = new Server();
    for (const [email, failures, status] of [
      [A, 5, 400],
      [B, 4, 200],
    ] as const) {
      const browser = new Browser(server);
      const code = await browser.requestCode(email);
      for (let i = 0; i < failures; i++) {
        expect(await outcome(await browser.checkCode(email, wrong(code)))).toEqual(BAD_CODE);
      }
      expect((await browser.checkCode(email, code)).status).toBe(status);
    }
  });

  it('同時に試しても、間違えられるのは 5 回まで', async () => {
    const browser = new Browser(new Server());
    const code = await browser.requestCode(A);
    await Promise.all(Array.from({ length: 12 }, () => browser.checkCode(A, wrong(code))));
    expect(await rowsOf('email_codes')).toMatchObject([{ failures: 5 }]);
  });

  it('使った番号・前の番号・別のアドレスの番号は使えない', async () => {
    const server = new Server();
    const browser = new Browser(server);
    const old = await browser.requestCode(A);
    const code = await browser.requestCode(A);
    if (old !== code) expect(await outcome(await browser.checkCode(A, old))).toEqual(BAD_CODE);
    const other = await new Browser(server).requestCode(B);
    if (other !== code) expect(await outcome(await browser.checkCode(A, other))).toEqual(BAD_CODE);
    expect((await browser.checkCode(A, code)).status).toBe(200);
    expect(await outcome(await browser.checkCode(A, code))).toEqual(BAD_CODE);
  });

  it('同時に 2 つ確かめても、1 回だけ通る', async () => {
    const server = new Server();
    const browser = new Browser(server);
    const code = await browser.requestCode(A);
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => browser.tab().checkCode(A, code)),
    );
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 400, 400, 400]);
    expect([await count('sessions'), await count('users')]).toEqual([1, 1]);
  });

  it('送った後に許可の一覧から外れていれば断る', async () => {
    const server = new Server();
    const browser = new Browser(server);
    const code = await browser.requestCode(A);
    server.env.ALLOWED_EMAILS = B;
    expect(await outcome(await browser.checkCode(A, code))).toEqual(BAD_CODE);
    expect([await count('users'), await count('sessions')]).toEqual([0, 0]);
  });
});

describe('番号と、申し込んだブラウザ', () => {
  const COOKIE = '__Host-amizu-code';

  it('申し込むと、どのアドレスにも同じ形の Cookie を渡す。送り直しでは変えず、入ると消す', async () => {
    const server = new Server();
    const lines = [];
    for (const email of [STRANGER, A]) {
      const browser = new Browser(server);
      const response = await browser.post('/login/code', { email });
      const [line = ''] = response.headers.getSetCookie();
      expect(browser.cookies.get(COOKIE)).toMatch(/^[\w-]{43}$/);
      lines.push(line.replace(browser.cookies.get(COOKIE) ?? '', 'x'));
      const before = browser.cookies.get(COOKIE);
      await browser.post('/login/code', { email });
      expect(browser.cookies.get(COOKIE)).toBe(before);
    }
    const [first = '', second] = lines;
    expect(first).toBe(second);
    expect(first.split('; ').sort()).toEqual(
      [`${COOKIE}=x`, 'HttpOnly', 'Max-Age=600', 'Path=/', 'SameSite=Strict', 'Secure'].sort(),
    );
    const browser = new Browser(server);
    await browser.loginByCode(A);
    expect(browser.cookies.has(COOKIE)).toBe(false);
  });

  it('形の違う Cookie は使わず、新しい乱数に替える', async () => {
    const browser = new Browser(new Server());
    browser.cookies.set(COOKIE, 'x');
    const code = await browser.requestCode(A);
    expect(browser.cookies.get(COOKIE)).toMatch(/^[\w-]{43}$/);
    expect((await browser.checkCode(A, code)).status).toBe(200);
  });

  it('ほかのブラウザでは、正しい番号でも入れず、間違いも本人の番号に数えない', async () => {
    const { DB, written } = metered(env.DB);
    const server = new Server({ DB });
    const owner = new Browser(server);
    const code = await owner.requestCode(A);
    const [without, other] = [new Browser(server), new Browser(server)];
    await other.requestCode(B);
    const before = written();
    for (let i = 0; i < 6; i++) {
      for (const browser of [without, other]) {
        expect(await outcome(await browser.checkCode(A, code))).toEqual(BAD_CODE);
        expect(await outcome(await browser.checkCode(A, wrong(code)))).toEqual(BAD_CODE);
      }
    }
    expect(written()).toBe(before);
    expect((await owner.checkCode(A, code)).status).toBe(200);
  });

  it('同じアドレスをほかのブラウザで申し込んでも、前の番号はそのまま使える', async () => {
    const server = new Server();
    const [owner, other] = [new Browser(server), new Browser(server)];
    const code = await owner.requestCode(A);
    const theirs = await other.requestCode(A);
    for (let i = 0; i < 5; i++) await other.checkCode(A, wrong(theirs));
    expect(await outcome(await other.checkCode(A, theirs))).toEqual(BAD_CODE);
    expect((await owner.checkCode(A, code)).status).toBe(200);
  });

  it('上限に届いて送れなかったときも、前に届いた番号は使える', async () => {
    const server = new Server({ MAIL_DAILY_LIMIT: '2' });
    const browser = new Browser(server);
    const code = await browser.requestCode(A);
    expect(await browser.requestCode(A)).toBe('');
    expect((await browser.checkCode(A, code)).status).toBe(200);
  });

  it('1 つのアドレスで同時に使える番号は 5 つまで。送り直しと、ほかのアドレスは断らない', async () => {
    const { DB, written } = metered(env.DB);
    const server = new Server({ DB, MAIL_DAILY_LIMIT: '100' });
    // 1 時間の上限をまたぐ
    server.time += 59 * MINUTE;
    const browsers = Array.from({ length: 5 }, () => new Browser(server));
    const codes: string[] = [];
    for (const browser of browsers) codes.push(await browser.requestCode(A));
    server.time += 2 * MINUTE;
    const before = written();
    expect(await new Browser(server).requestCode(A)).toBe('');
    expect(written()).toBe(before);
    expect(await new Browser(server).requestCode(B)).not.toBe('');
    const again = await browsers[0]?.requestCode(A);
    expect(again).not.toBe('');
    expect((await browsers[4]?.checkCode(A, codes[4] ?? ''))?.status).toBe(200);
    server.time += 10 * MINUTE;
    expect(await new Browser(server).requestCode(A)).not.toBe('');
  });
});

describe('許可の一覧', () => {
  it('空白とコンマで区切り、大文字と小文字を分けない。一部だけの一致は通さない', () => {
    const list = ` A@example.com,\n${B} `;
    expect([A, B, 'example.com', 'aa@example.com', ''].map((one) => isAllowed(list, one))).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
    for (const empty of ['', undefined]) expect(isAllowed(empty, A)).toBe(false);
  });

  it('外すと、ログイン中でもすぐに断る', async () => {
    const server = new Server();
    const { browser, key, userId } = await withPasskey(server);
    server.env.ALLOWED_EMAILS = B;
    for (const path of ['/session', '/settings', '/works']) {
      expect(await outcome(await browser.send('GET', path))).toEqual(DENIED);
    }
    expect(await outcome(await browser.loginByPasskey(key, userId))).toEqual(BAD_PASSKEY);
    expect(await count('sessions')).toBe(1);
  });
});

describe('セッション', () => {
  it('ない・知らない・壊れた Cookie は断る', async () => {
    const server = new Server();
    for (const value of [undefined, 'x', 'A'.repeat(43), `${'A'.repeat(43)}'`]) {
      const browser = new Browser(server);
      if (value !== undefined) browser.cookies.set(SESSION, value);
      expect(await outcome(await browser.send('GET', '/works'))).toEqual(DENIED);
    }
  });

  it('使わないまま 30 日で切れる。使えば延びるが、書くのは 1 日 1 回まで', async () => {
    const { DB, written } = metered(env.DB);
    const server = new Server({ DB });
    const browser = new Browser(server);
    await browser.loginByCode(A);
    const start = written();
    expect(await browser.isIn()).toBe(true);
    expect(written()).toBe(start);
    server.time += 30 * DAY - 1;
    expect(await browser.isIn()).toBe(true);
    expect(written()).toBe(start + 2);
    expect(await browser.isIn()).toBe(true);
    expect(written()).toBe(start + 2);
    server.time += 30 * DAY;
    expect(await browser.isIn()).toBe(false);
  });

  it('使い続けても、180 日で切れる', async () => {
    const server = new Server();
    const browser = new Browser(server);
    await browser.loginByCode(A);
    for (let day = 0; day < 160; day += 20) {
      server.time += 20 * DAY;
      expect(await browser.isIn()).toBe(true);
    }
    server.time += 20 * DAY - 1;
    expect(await browser.isIn()).toBe(true);
    server.time += 1;
    expect(await browser.isIn()).toBe(false);
  });

  it('ログアウトすると、写しておいた Cookie でも使えない。ログインし直すと、前のものを消す', async () => {
    const server = new Server();
    const browser = new Browser(server);
    await browser.loginByCode(A);
    await browser.loginByCode(A);
    expect(await count('sessions')).toBe(1);
    const copy = new Browser(server);
    copy.cookies.set(SESSION, browser.cookies.get(SESSION) ?? '');
    expect((await browser.post('/logout')).status).toBe(204);
    expect(browser.cookies.has(SESSION)).toBe(false);
    expect(await copy.isIn()).toBe(false);
    expect((await browser.post('/logout')).status).toBe(204);
  });
});

describe('パスキー', () => {
  it('登録して、アドレスを入れずにログインできる', async () => {
    const server = new Server();
    const { key, userId } = await withPasskey(server);
    server.time += DAY;
    const browser = new Browser(server);
    const response = await browser.loginByPasskey(key, userId);
    expect(sessionSchema.parse(await response.json())).toEqual({
      userId,
      email: A,
      hasPasskey: true,
    });
    const settings = settingsSchema.parse(await (await browser.send('GET', '/settings')).json());
    expect(settings).toMatchObject({
      email: A,
      passkeys: [
        { id: key.id, device: 'phone', createdAt: server.time - DAY, lastUsedAt: server.time },
      ],
      photoStorage: { used: 0, limit: 100_000_000 },
    });
  });

  const BAD: [string, Overrides][] = [
    ['別のドメイン', { rpId: 'evil.example.com' }],
    ['別の origin', { origin: 'https://evil.example.com' }],
    ['http の origin', { origin: ORIGIN.replace('https', 'http') }],
    ['別のサブドメインの origin', { origin: 'https://x.amizu.example.com' }],
    ['違う challenge', { challenge: 'A'.repeat(43) }],
    ['userVerification なし', { userVerified: false }],
    ['人がいた印なし', { userPresent: false }],
    ['別のサイトの枠の中', { crossOrigin: true }],
    ['違う種類', { type: 'webauthn.x' }],
  ];
  it.each(BAD)('%s のログインと登録を断り、D1 に書かない', async (_name, overrides) => {
    const { DB, written } = metered(env.DB);
    const server = new Server({ DB });
    const { browser, key, userId } = await withPasskey(server);
    const before = written();
    const login = await new Browser(server).loginByPasskey(key, userId, overrides);
    expect(await outcome(login)).toEqual(BAD_PASSKEY);
    const add = await browser.addPasskey(await Authenticator.create(), overrides);
    expect(await outcome(add)).toEqual(BAD_PASSKEY);
    expect(written()).toBe(before);
  });

  it('知らないパスキー・別の人の userHandle・ほかの鍵の署名を断る', async () => {
    const server = new Server();
    const { key, userId } = await withPasskey(server);
    const other = await withPasskey(server, B);
    const browser = new Browser(server);
    const unknown = await Authenticator.create();
    expect(await outcome(await browser.loginByPasskey(unknown, userId))).toEqual(BAD_PASSKEY);
    expect(await outcome(await browser.loginByPasskey(key, other.userId))).toEqual(BAD_PASSKEY);
    const forged = { ...(await other.key.assert(await browser.challenge(), userId)), id: key.id };
    expect(await outcome(await browser.post('/login/passkey', forged))).toEqual(BAD_PASSKEY);
    expect(await browser.isIn()).toBe(false);
  });

  it('challenge は 1 回だけ。同時に送っても、Cookie を写しておいても使い回せない', async () => {
    const server = new Server();
    const { key, userId } = await withPasskey(server);
    const browser = new Browser(server);
    const body = await key.assert(await browser.challenge(), userId);
    const copies = Array.from({ length: 3 }, () => {
      const copy = new Browser(server);
      for (const [name, value] of browser.cookies) copy.cookies.set(name, value);
      return copy;
    });
    const responses = await Promise.all(copies.map((copy) => copy.post('/login/passkey', body)));
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 400, 400]);
    expect(await outcome(await browser.post('/login/passkey', body))).toEqual(BAD_PASSKEY);
  });

  it('challenge は 5 分で切れ、Cookie がないか書き換えてあれば断る', async () => {
    const server = new Server();
    const { key, userId } = await withPasskey(server);
    const name = '__Host-amizu-challenge';
    const attempt = async (change: (browser: Browser, cookie: string) => void) => {
      const browser = new Browser(server);
      const body = await key.assert(await browser.challenge(), userId);
      change(browser, browser.cookies.get(name) ?? '');
      return outcome(await browser.post('/login/passkey', body));
    };
    const changes: ((browser: Browser, cookie: string) => void)[] = [
      () => (server.time += 5 * MINUTE),
      (browser) => browser.cookies.delete(name),
      (browser, cookie) =>
        browser.cookies.set(
          name,
          cookie.replace(/\.([0-9]+)\./, (_, at) => `.${String(Number(at) + 1)}.`),
        ),
    ];
    for (const change of changes) expect(await attempt(change)).toEqual(BAD_PASSKEY);
    expect(await attempt(() => (server.time += 5 * MINUTE - 1))).toEqual([200, undefined]);
  });

  it('登録用とログイン用、別のセッションの challenge を混ぜられない', async () => {
    const server = new Server();
    const { browser, key, userId } = await withPasskey(server);
    const next = await Authenticator.create();
    const forLogin = await browser.challenge();
    const add = await browser.post('/passkeys', {
      ...(await next.attest(forLogin)),
      device: 'phone',
    });
    expect(await outcome(add)).toEqual(BAD_PASSKEY);
    const { challenge } = await (
      await browser.post('/passkeys/challenge')
    ).json<{ challenge: string }>();
    const login = await browser.post('/login/passkey', await key.assert(challenge, userId));
    expect(await outcome(login)).toEqual(BAD_PASSKEY);
    // A のセッションで出した値を、B のセッションに持ち込む
    await browser.post('/passkeys/challenge');
    const other = new Browser(server);
    await other.loginByCode(B);
    const value = browser.cookies.get('__Host-amizu-challenge') ?? '';
    other.cookies.set('__Host-amizu-challenge', value);
    const body = { ...(await next.attest(value.split('.')[0] ?? '')), device: 'phone' };
    expect(await outcome(await other.post('/passkeys', body))).toEqual(BAD_PASSKEY);
    expect(await count('passkeys')).toBe(1);
  });

  it('足せるのは、ログインしてから 10 分まで', async () => {
    const server = new Server();
    const browser = new Browser(server);
    await browser.loginByCode(A);
    const { challenge } = await (
      await browser.post('/passkeys/challenge')
    ).json<{ challenge: string }>();
    server.time += 10 * MINUTE;
    const again = [403, 'login_again'];
    expect(await outcome(await browser.post('/passkeys/challenge'))).toEqual(again);
    const body = { ...(await (await Authenticator.create()).attest(challenge)), device: 'phone' };
    expect(await outcome(await browser.post('/passkeys', body))).toEqual(again);
    await browser.loginByCode(A);
    expect((await browser.addPasskey(await Authenticator.create())).status).toBe(201);
  });

  it('1 人 10 個まで。同時に足しても超えず、同じパスキーは 2 度足せない', async () => {
    const server = new Server();
    const { browser, key } = await withPasskey(server);
    expect(await outcome(await browser.addPasskey(key))).toEqual(BAD_PASSKEY);
    for (let i = 0; i < 7; i++) await browser.addPasskey(await Authenticator.create());
    expect(await count('passkeys')).toBe(8);
    const session = browser.cookies.get(SESSION) ?? '';
    const responses = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const tab = new Browser(server);
        tab.cookies.set(SESSION, session);
        return tab.addPasskey(await Authenticator.create());
      }),
    );
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 201, 409, 409]);
    expect(await count('passkeys')).toBe(10);
  });

  it('ほかの人のパスキーは、ないものと同じ 404 で外せない。自分のものは外せて、もう使えない', async () => {
    const server = new Server();
    const { browser, key, userId } = await withPasskey(server);
    const other = new Browser(server);
    await other.loginByCode(B);
    const missing = [404, 'not_found'];
    expect(await outcome(await other.send('DELETE', `/passkeys/${key.id}`))).toEqual(missing);
    expect(await outcome(await other.send('DELETE', '/passkeys/x'))).toEqual(missing);
    expect(await count('passkeys')).toBe(1);
    expect((await browser.send('DELETE', `/passkeys/${key.id}`)).status).toBe(204);
    const login = await new Browser(server).loginByPasskey(key, userId);
    expect(await outcome(login)).toEqual(BAD_PASSKEY);
  });

  it('回数が進んでいなければ、写されたパスキーとして断る', async () => {
    const server = new Server();
    const key = await Authenticator.create({ signCount: 5 });
    const { userId } = await withPasskey(server, A, key);
    const browser = new Browser(server);
    for (const signCount of [5, 4, 0]) {
      const response = await browser.loginByPasskey(key, userId, { signCount });
      expect(await outcome(response)).toEqual(BAD_PASSKEY);
    }
    expect((await browser.loginByPasskey(key, userId, { signCount: 6 })).status).toBe(200);
  });
});

describe('ログインの書き込みの守り', () => {
  it.each([
    'https://evil.example.com',
    'null',
    `${ORIGIN}.evil.example.com`,
    'http://localhost:5173',
  ])('Origin が %s なら、すべて断る', async (Origin) => {
    const server = new Server();
    const { browser, key } = await withPasskey(server);
    const mails = server.mails.length;
    for (const [method, path] of [
      ['POST', '/login/code'],
      ['POST', '/login/code/check'],
      ['POST', '/login/passkey/challenge'],
      ['POST', '/login/passkey'],
      ['POST', '/passkeys/challenge'],
      ['POST', '/passkeys'],
      ['DELETE', `/passkeys/${key.id}`],
      ['POST', '/logout'],
    ] as const) {
      const response = await browser.send(method, path, { email: A }, { Origin });
      expect(await outcome(response)).toEqual([403, 'forbidden']);
    }
    expect(server.mails).toHaveLength(mails);
    expect(await count('passkeys')).toBe(1);
    expect(await browser.isIn()).toBe(true);
  });

  it('ログインを試す経路は、接続元ごとの上限で断る', async () => {
    const keys: string[] = [];
    const server = new Server({
      LOGIN_LIMITER: {
        limit: ({ key }) => {
          keys.push(key);
          return Promise.resolve({ success: false });
        },
      },
    });
    const browser = new Browser(server);
    const paths = [
      '/login/code',
      '/login/code/check',
      '/login/passkey/challenge',
      '/login/passkey',
    ];
    for (const path of paths) {
      const response = await browser.post(path, { email: A }, { 'CF-Connecting-IP': '192.0.2.1' });
      expect(await outcome(response)).toEqual([429, 'too_many_requests']);
    }
    expect(keys).toEqual(paths.map(() => '192.0.2.1'));
    expect(server.mails).toEqual([]);
  });

  it('IPv6 は /64 ごとに数える', () => {
    expect(clientKey('2001:db8:0:1:2:3:4:5')).toBe('2001:db8:0:1');
    expect(clientKey('2001:0DB8::1')).toBe('2001:db8:0:0');
    expect(clientKey(undefined)).toBe('unknown');
  });
});

describe('メールと行の上限', () => {
  it('1 つのアドレスには 1 時間に 5 通まで。届いた後は、1 行も書かない', async () => {
    const { DB, written } = metered(env.DB);
    const server = new Server({ DB, MAIL_DAILY_LIMIT: '100' });
    const browser = new Browser(server);
    for (let i = 0; i < 5; i++) expect(await browser.requestCode(A)).not.toBe('');
    const before = written();
    const response = await browser.post('/login/code', { email: A });
    expect(response.status).toBe(202);
    expect([server.mails.length, written()]).toEqual([5, before]);
    expect(await browser.requestCode(B)).not.toBe('');
    server.time += 60 * MINUTE;
    expect(await browser.requestCode(A)).not.toBe('');
  });

  it.each<[string, Partial<Env>, number]>([
    ['1 日', { MAIL_DAILY_LIMIT: '2' }, DAY],
    ['1 か月', { MAIL_MONTHLY_LIMIT: '2' }, 4 * DAY],
  ])('アプリ全体で %s の上限があり、同時に来ても超えない', async (_name, settings, period) => {
    const server = new Server(settings);
    await Promise.all(
      [A, B, A, B].map((email) => new Browser(server).post('/login/code', { email })),
    );
    expect(server.mails).toHaveLength(2);
    server.time += period;
    expect(await new Browser(server).requestCode(A)).not.toBe('');
  });

  it.each<[string, Partial<Env>, number]>([
    ['1 日', { MAIL_DAILY_LIMIT: '5' }, DAY],
    ['1 か月', { MAIL_MONTHLY_LIMIT: '5' }, 4 * DAY],
  ])('1 人が使えるのは、%s の半分まで。もう 1 人には届く', async (_name, settings, period) => {
    const server = new Server(settings);
    const sent = [];
    for (let i = 0; i < 4; i++) sent.push(await new Browser(server).requestCode(A));
    expect(sent.map((code) => code !== '')).toEqual([true, true, false, false]);
    expect(await new Browser(server).requestCode(B)).not.toBe('');
    server.time += period;
    expect(await new Browser(server).requestCode(A)).not.toBe('');
  });

  it.each<Partial<Env>>([
    { MAIL_DAILY_LIMIT: 'x' },
    { MAIL_MONTHLY_LIMIT: '' },
    { LOGIN_ROW_LIMIT: '' },
  ])('上限が読めなければ送らない: %j', async (settings) => {
    const server = new Server(settings);
    await new Browser(server).post('/login/code', { email: A });
    expect(server.mails).toEqual([]);
  });

  it('作品の枠を使い切っても、ログインできる', async () => {
    const server = new Server({ DAILY_ROW_LIMIT: '0' });
    const { browser, key, userId } = await withPasskey(server);
    const work = await browser.post('/works', { id: crypto.randomUUID(), name: 'くま' });
    expect(await outcome(work)).toEqual([429, 'daily_limit']);
    expect((await new Browser(server).loginByPasskey(key, userId)).status).toBe(200);
  });

  it('ログインの枠を使い切っても、作品の枠は減らず、ログイン中の人は使える', async () => {
    const server = new Server({ LOGIN_ROW_LIMIT: '30' });
    const { browser, key, userId } = await withPasskey(server);
    const answers = [];
    for (let i = 0; i < 8; i++) {
      answers.push(await outcome(await new Browser(server).loginByPasskey(key, userId)));
    }
    expect(answers.at(-1)).toEqual([429, 'login_limit']);
    expect(await counted('rows')).toBeLessThanOrEqual(30);
    expect(await rowsOf('daily_usage')).toEqual([]);
    const work = await browser.post('/works', { id: crypto.randomUUID(), name: 'くま' });
    expect(work.status).toBe(201);
    // 日が変わる前に枠が尽きても、ログアウトは必ずできる
    server.env.LOGIN_ROW_LIMIT = '0';
    expect((await browser.post('/logout')).status).toBe(204);
    expect(await browser.isIn()).toBe(false);
  });

  it('ログインの枠が尽きていても、日をまたいで使い続けられる', async () => {
    const server = new Server();
    const browser = new Browser(server);
    await browser.loginByCode(A);
    server.env.LOGIN_ROW_LIMIT = '0';
    server.time += DAY;
    expect(await browser.isIn()).toBe(true);
  });

  it('数えた行は、実際に書いた行より少なくならない', async () => {
    const { DB, written } = metered(env.DB);
    const server = new Server({ DB });
    const browser = new Browser(server);
    /** [数えた行, 書いた行] */
    const measure = async (action: () => Promise<unknown>) => {
      const before = [await counted('rows'), written()] as const;
      await action();
      return [(await counted('rows')) - before[0], written() - before[1]];
    };
    let code = '';
    // 間違いの 5 行と、使って消す 1 行を、先に数えておく
    expect(await measure(async () => (code = await browser.requestCode(A)))).toEqual([13, 7]);
    expect(await measure(() => browser.checkCode(A, wrong(code)))).toEqual([0, 1]);
    // 初めての人。前のセッションがないので 1 行少ない。番号を消す 1 行は、数えてある
    expect(await measure(() => browser.checkCode(A, code))).toEqual([5, 5]);
    expect(await measure(() => browser.loginByCode(A))).toEqual([16, 11]);

    const key = await Authenticator.create();
    const userId = await userIdOf(A);
    expect(await measure(() => browser.addPasskey(key))).toEqual([3, 3]);
    expect(await measure(() => browser.loginByPasskey(key, userId))).toEqual([5, 5]);
    expect(await measure(() => browser.send('GET', '/settings'))).toEqual([0, 0]);
    expect(await measure(() => browser.send('DELETE', `/passkeys/${key.id}`))).toEqual([2, 2]);
    server.time += DAY;
    expect(await measure(() => browser.isIn())).toEqual([2, 2]);
    expect(await measure(() => browser.post('/logout'))).toEqual([2, 2]);
  });
});

it('期限が切れたものを、ログインのときに少しずつ消し、その行も数える', async () => {
  const { DB, written } = metered(env.DB);
  const server = new Server({ DB });
  const { key, userId } = await withPasskey(server);
  await new Browser(server).loginByPasskey(key, userId);
  await new Browser(server).requestCode(B);
  await env.DB.batch(
    Array.from({ length: 12 }, (_, index) =>
      env.DB.prepare('INSERT INTO used_challenges VALUES (?, 1)').bind(`old-${String(index)}`),
    ),
  );
  // 期限の中のものは残す
  await new Browser(server).loginByPasskey(key, userId);
  expect([await count('sessions'), await count('email_codes')]).toEqual([3, 1]);
  expect(await count('used_challenges')).toBe(3 + 2);

  server.time += 31 * DAY;
  const before = written();
  await new Browser(server).loginByPasskey(key, userId);
  // 残るのは、いまのログインの分だけ
  expect(await count('sessions')).toBe(1);
  expect(await count('email_codes')).toBe(0);
  expect(await count('used_challenges')).toBe(1);
  expect(await rowsOf('login_counts')).toEqual([
    {
      name: 'rows',
      period: periodsAt(server.time).day.name,
      // 前のセッションを消す分は、なくても数える
      amount: written() - before + 1,
      expires_at: periodsAt(server.time).day.endsAt,
    },
  ]);
});

it('設定に、写真の合計を出す', async () => {
  const server = new Server();
  const a = server.person(A);
  await a.addPhoto(await a.create(), { content: jpeg(1234) });
  const browser = new Browser(server);
  await browser.loginByCode(A);
  const settings = settingsSchema.parse(await (await browser.send('GET', '/settings')).json());
  expect(settings.photoStorage.used).toBe(1234);
  expect(settings.passkeys).toEqual<Passkey[]>([]);
});
