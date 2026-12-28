import { exportJWK, generateKeyPair } from 'jose';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { accessVerifier } from '../src/auth/access.ts';
import { localUser } from '../src/auth/local-user.ts';
import { userIdOf } from '../src/auth/users.ts';
import { AUDIENCE, count, KID, ORIGIN, outcome, Server, TEAM } from './support/server.ts';

const DENIED = [401, 'unauthorized'];
const list = (server: Server, token?: string) =>
  server.fetch('/api/works', token ? { headers: { 'Cf-Access-Jwt-Assertion': token } } : {});

describe('Access の JWT', () => {
  it('確かめが通れば使える。公開鍵は、チームの決まった場所から 1 回だけ取る', async () => {
    const server = new Server();
    expect((await list(server, await server.token())).status).toBe(200);
    expect((await list(server, await server.token({ email: 'b@example.com' }))).status).toBe(200);
    expect(server.keyRequests).toEqual([`https://${TEAM}/cdn-cgi/access/certs`]);
  });

  it('トークンがなければ断る。メールアドレスのヘッダは信用しない', async () => {
    const headers = { 'Cf-Access-Authenticated-User-Email': 'a@example.com' };
    expect(await outcome(await new Server().fetch('/api/works', { headers }))).toEqual(DENIED);
  });

  const NOW = Math.floor(new Server().time / 1000);
  it.each<[string, Record<string, unknown>]>([
    ['ほかのアプリの aud', { aud: ['other'] }],
    ['aud がない', { aud: undefined }],
    ['ほかの発行者', { iss: 'https://evil.cloudflareaccess.com' }],
    ['発行者がない', { iss: undefined }],
    ['期限切れ', { exp: NOW - 6 }],
    ['期限がない', { exp: undefined }],
    ['まだ使えない', { nbf: NOW + 60 }],
    ['email がない (サービストークン)', { email: undefined, common_name: 'service' }],
    ['email が文字列でない', { email: ['a@example.com'] }],
  ])('%s なら断る', async (_name, claims) => {
    const server = new Server();
    expect(await outcome(await list(server, await server.token(claims)))).toEqual(DENIED);
    expect(await count('users')).toBe(0);
  });

  it('公開鍵の取得に失敗しても、少し待てば使えるようになる', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const server = new Server();
    const certs = await generateKeyPair('RS256').then(({ publicKey }) => exportJWK(publicKey));
    let down = true;
    const verify = accessVerifier(() =>
      Promise.resolve(down ? new Response('', { status: 500 }) : Response.json({ keys: [certs] })),
    );
    const settings = { teamDomain: TEAM, audience: AUDIENCE };
    const token = await server.token();
    await expect(verify(token, settings, server.time)).rejects.toThrow();
    down = false;
    await expect(verify(token, settings, server.time)).rejects.toThrow();
    clock.mockReturnValue(1_000_000 + 5_000);
    // 取り直せたので、署名の違いとして断る
    expect(await verify(token, settings, server.time)).toBeNull();
  });

  it('ほかの鍵の署名・書き換えた中身・壊れた文字列は断る', async () => {
    const server = new Server();
    const { privateKey } = await generateKeyPair('RS256');
    const [head = '', , signature = ''] = (await server.token()).split('.');
    const [, other = ''] = (await server.token({ email: 'b@example.com' })).split('.');
    for (const token of [
      await server.token({}, { key: privateKey }),
      `${head}.${other}.${signature}`,
      `${head}.${other}.`,
      'x',
    ]) {
      expect(await outcome(await list(server, token))).toEqual(DENIED);
    }
  });

  it('RS256 でない署名は、正しい kid でも断る', async () => {
    const server = new Server();
    const { privateKey } = await generateKeyPair('PS256');
    const none = [{ alg: 'none', kid: KID }, { email: 'a@example.com' }]
      .map((part) => btoa(JSON.stringify(part)).replaceAll('=', ''))
      .join('.');
    for (const token of [
      await server.token({}, { key: privateKey, header: { alg: 'PS256', kid: KID } }),
      await server.token(
        {},
        { key: new TextEncoder().encode('0'.repeat(32)), header: { alg: 'HS256', kid: KID } },
      ),
      `${none}.`,
    ]) {
      expect(await outcome(await list(server, token))).toEqual(DENIED);
    }
  });

  it.each<[string, Partial<Env>]>([
    ['チームがない', { ACCESS_TEAM_DOMAIN: '' }],
    ['aud がない', { ACCESS_AUD: '' }],
    ['Access でないドメイン', { ACCESS_TEAM_DOMAIN: 'evil.example.com' }],
    ['ドメインにパスを足した', { ACCESS_TEAM_DOMAIN: `evil.example.com/${TEAM}` }],
  ])('設定が欠けていれば、正しいトークンも断る: %s', async (_name, settings) => {
    const server = new Server(settings);
    expect(await outcome(await list(server, await server.token()))).toEqual(DENIED);
    expect(server.keyRequests).toEqual([]);
  });

  it('設定の変数そのものがなくても断る', async () => {
    const server = new Server();
    const verify = accessVerifier(() => Promise.reject(new Error('呼ばれない')));
    for (const settings of [
      { teamDomain: TEAM, audience: undefined },
      { teamDomain: undefined, audience: AUDIENCE },
    ]) {
      expect(await verify(await server.token(), settings, server.time)).toBeNull();
    }
  });

  it('知らない kid が続いても、公開鍵は 30 秒に 1 回までしか取り直さない', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const server = new Server();
    const unknown = (kid: string) =>
      server.token({}, { header: { alg: 'RS256', kid } }).then((token) => list(server, token));
    for (let i = 0; i < 10; i++) {
      expect(await outcome(await unknown(`unknown-${String(i)}`))).toEqual(DENIED);
    }
    expect(server.keyRequests).toHaveLength(1);
    clock.mockReturnValue(1_000_000 + 31_000);
    await unknown('unknown-a');
    await unknown('unknown-b');
    expect(server.keyRequests).toHaveLength(2);
  });
});

describe('利用者', () => {
  it('同時に来ても、大文字と小文字が違っても、1 人 1 行', async () => {
    const server = new Server();
    const responses = await Promise.all(
      ['a@example.com', 'A@Example.com', 'a@example.com', 'a@example.com'].map(async (email) =>
        list(server, await server.token({ email })),
      ),
    );
    expect(responses.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    expect(await count('users')).toBe(1);
  });

  it('調べた後にほかの要求が先に作っても、その行を使う', async () => {
    const DB = {
      prepare: (query: string) => {
        const statement = env.DB.prepare(query);
        if (!query.startsWith('insert')) return statement;
        return {
          bind: (...values: unknown[]) => ({
            run: async () => {
              await env.DB.prepare("INSERT INTO users VALUES ('first', 'a@example.com', 1)").run();
              return statement.bind(...values).run();
            },
          }),
        };
      },
    } as unknown as D1Database;
    expect(await userIdOf(DB, 'a@example.com', 2)).toBe('first');
    expect(await count('users')).toBe(1);
  });
});

describe('手元の架空の利用者', () => {
  const local = { APP_ENV: 'local', LOCAL_USER_EMAIL: 'local@example.com' };

  it('手元の設定で localhost を開いたときだけ有効になる', async () => {
    expect(localUser(local, new URL('http://localhost:8787/'))).toBe('local@example.com');
    const server = new Server(local);
    expect((await server.fetch('/api/works', {}, 'http://localhost:8787')).status).toBe(200);
  });

  it.each([
    ['デプロイした環境', { ...local, APP_ENV: 'production' }, 'http://localhost'],
    ['開発環境', { ...local, APP_ENV: 'development' }, 'http://localhost'],
    ['環境の名前がない', { ...local, APP_ENV: '' }, 'http://localhost'],
    ['利用者の設定がない', { APP_ENV: 'local' }, 'http://localhost'],
    ['手元の設定のまま公開された', local, ORIGIN],
  ])('%s なら断る', async (_name, settings, origin) => {
    expect(localUser(settings, new URL(origin))).toBeNull();
    const server = new Server({ LOCAL_USER_EMAIL: '', ...settings });
    expect(await outcome(await server.fetch('/api/works', {}, origin))).toEqual(DENIED);
  });
});
