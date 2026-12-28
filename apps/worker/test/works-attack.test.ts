import { type Work, workSchema } from '@amizu/contract';
import { env } from 'cloudflare:workers';
import { exportJWK, generateKeyPair } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app/create-app.ts';
import { count, edit, ORIGIN, outcome, type Person, Server } from './support/server.ts';

/**
 * 書き込みの回数を数える直前に、1 回だけほかの要求を割り込ませる D1。
 * そこは、権限と版を確かめた後で、作品を書く前
 */
function interrupting(database: D1Database) {
  let pending: (() => Promise<unknown>) | undefined;
  const wrap = (statement: D1PreparedStatement, counts: boolean): D1PreparedStatement => {
    const before = async () => {
      const other = counts ? pending : undefined;
      if (!other) return;
      pending = undefined;
      await other();
    };
    return {
      bind: (...values: unknown[]) => wrap(statement.bind(...values), counts),
      all: async () => (await before(), statement.all()),
      run: async () => (await before(), statement.run()),
      raw: async () => (await before(), statement.raw()),
    } as unknown as D1PreparedStatement;
  };
  const DB = {
    prepare: (query: string) =>
      wrap(database.prepare(query), query.startsWith('insert into "daily_usage"')),
  } as unknown as D1Database;
  return {
    DB,
    next: (other: () => Promise<unknown>) => {
      pending = other;
    },
    done: () => pending === undefined,
  };
}

async function racing() {
  const d1 = interrupting(env.DB);
  const slow = new Server({ DB: d1.DB });
  const fast = new Server();
  const owner = fast.person('a@example.com');
  const work = await owner.create();
  await owner.share(work);
  return {
    d1,
    work,
    owner,
    slowOwner: slow.person('a@example.com'),
    slowOther: slow.person('b@example.com'),
  };
}
const stored = () => env.DB.prepare('SELECT name, visibility, version FROM works').first();

describe('確かめてから書くまでの割り込み', () => {
  it.each<[string, (owner: Person, work: Work) => Promise<Response>, unknown[], unknown]>([
    [
      '作った人が「自分だけ」に戻した',
      (owner, work) => owner.send('PUT', `/${work.id}/visibility`, { visibility: 'private' }),
      [404, 'not_found'],
      { name: 'くま', visibility: 'private', version: 1 },
    ],
    [
      '作った人が消した',
      (owner, work) => owner.send('DELETE', `/${work.id}`),
      [404, 'not_found'],
      null,
    ],
    [
      '作った人が先に直した',
      (owner, work) => owner.send('PUT', `/${work.id}`, edit(work, { name: '先' })),
      [409, 'conflict'],
      { name: '先', visibility: 'shared', version: 2 },
    ],
  ])('ほかの人の編集の途中で%sら、書かない', async (_name, act, expected, after) => {
    const { d1, work, owner, slowOther } = await racing();
    d1.next(() => act(owner, work));
    const response = await slowOther.send('PUT', `/${work.id}`, edit(work, { name: '後' }));
    expect(d1.done()).toBe(true);
    expect(await outcome(response)).toEqual(expected);
    expect(await stored()).toEqual(after);
  });

  it.each(['公開範囲を変える', '消す'])('%s途中で消されたら、404 で作り直さない', async (name) => {
    const { d1, work, owner, slowOwner } = await racing();
    d1.next(() => owner.send('DELETE', `/${work.id}`));
    const response =
      name === '消す' ? await slowOwner.send('DELETE', `/${work.id}`) : await slowOwner.share(work);
    expect(d1.done()).toBe(true);
    expect(await outcome(response)).toEqual([404, 'not_found']);
    expect(await count('works')).toBe(0);
  });
});

describe('メソッドとパスの変え方', () => {
  it('ほかの人の「自分だけ」の作品は、どう呼んでも見えず、変わらない', async () => {
    const server = new Server();
    const [a, b] = [server.person('a@example.com'), server.person('b@example.com')];
    const work = await a.create({ name: 'ひみつ' });
    const override = { 'X-HTTP-Method-Override': 'DELETE' };
    for (const [method, path, headers] of [
      ['HEAD', `/${work.id}`, {}],
      ['OPTIONS', `/${work.id}`, {}],
      ['PATCH', `/${work.id}`, {}],
      ['GET', `/${work.id}/`, {}],
      ['GET', `/${work.id}/visibility`, {}],
      ['GET', `%2F${work.id}`, {}],
      ['GET', `/${work.id}?_method=DELETE`, override],
      ['POST', `/${work.id}?_method=DELETE`, override],
      ['DELETE', `/${work.id}/`, {}],
    ] as const) {
      const response = await b.send(method, path, undefined, headers);
      expect(response.status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
      expect(await response.text()).not.toContain('ひみつ');
    }
    expect(await (await a.send('GET', `/${work.id}`)).json()).toEqual(work);
  });

  it.each(['/api/works/', '/api/%77orks', '/api/w%6Frks/x', '/api/works%2Fx'])(
    'ログインしていなければ、%s でも中身を返さない',
    async (path) => {
      const response = await new Server().fetch(path);
      expect([401, 404]).toContain(response.status);
      expect(await count('users')).toBe(0);
    },
  );
});

describe('公開鍵の取得', () => {
  const app = (server: Server, answer: () => Promise<Response>) => {
    const made = createApp(() => server.time, answer);
    return async () => {
      const headers = { 'Cf-Access-Jwt-Assertion': await server.token() };
      return made.fetch(new Request(`${ORIGIN}/api/works`, { headers }), server.env);
    };
  };

  it.each<[string, () => Promise<Response>]>([
    ['つながらない', () => Promise.reject(new TypeError('offline'))],
    ['429', () => Promise.resolve(new Response('', { status: 429 }))],
    ['500', () => Promise.resolve(new Response('', { status: 500 }))],
    ['移動', () => Promise.resolve(Response.redirect('https://evil.example.com/', 302))],
    ['JSON でない', () => Promise.resolve(new Response('<html>'))],
    ['鍵の形でない', () => Promise.resolve(Response.json({ keys: 'x' }))],
    ['鍵がない', () => Promise.resolve(Response.json({ keys: [] }))],
  ])('%s ときは、ログイン切れと分けて断り、要求のたびには取り直さない', async (_name, answer) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchKeys = vi.fn(answer);
    const get = app(new Server(), fetchKeys);
    for (let i = 0; i < 5; i++) {
      expect(await outcome(await get())).toEqual([500, 'internal_error']);
    }
    expect(fetchKeys).toHaveBeenCalledOnce();
    expect(await count('users')).toBe(0);
  });

  it('鍵が入れ替わったら、取り直した後は、古い署名を断る', async () => {
    const server = new Server();
    const next = await generateKeyPair('RS256');
    const oldToken = await server.token();
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwks = async (key: Parameters<typeof exportJWK>[0], kid: string) => ({
      keys: [{ ...(await exportJWK(key)), kid, alg: 'RS256' }],
    });
    let certs = await jwks(publicKey, 'key-1');
    const made = createApp(
      () => server.time,
      () => Promise.resolve(Response.json(certs)),
    );
    const status = async (token: string) => {
      const headers = { 'Cf-Access-Jwt-Assertion': token };
      return (await made.fetch(new Request(`${ORIGIN}/api/works`, { headers }), server.env)).status;
    };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const first = await server.token({}, { key: privateKey });
    expect([await status(first), await status(oldToken)]).toEqual([200, 401]);
    certs = await jwks(next.publicKey, 'key-2');
    const second = await server.token(
      {},
      { key: next.privateKey, header: { alg: 'RS256', kid: 'key-2' } },
    );
    clock.mockReturnValue(1_000_000 + 31_000);
    expect(await status(second)).toBe(200);
    expect(await status(first)).toBe(401);
  });
});

it.each([
  [
    '__proto__ で状態を足す',
    '{"id":"00000000-0000-4000-8000-000000000000","name":"a","__proto__":{"status":"confirmed","mine":false}}',
  ],
  [
    'constructor を足す',
    '{"id":"00000000-0000-4000-8000-000000000000","name":"a","constructor":{"prototype":{"status":"confirmed"}}}',
  ],
  [
    'とても深い配列',
    `{"id":"00000000-0000-4000-8000-000000000000","name":"a","yarns":${'['.repeat(15_000)}${']'.repeat(15_000)}}`,
  ],
  ['とても大きい版', '{"id":"00000000-0000-4000-8000-000000000000","name":"a","version":1e400}'],
])('細工した本文 (%s) で、状態も原型も変わらない', async (_name, body) => {
  const a = new Server().person('a@example.com');
  const response = await a.send('POST', '', body);
  expect([201, 400]).toContain(response.status);
  if (response.status === 201) {
    expect(workSchema.parse(await response.json())).toMatchObject({
      status: 'waiting',
      mine: true,
    });
  }
  expect(({} as { status?: unknown }).status).toBeUndefined();
});
