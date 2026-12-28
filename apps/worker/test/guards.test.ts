import { healthSchema, LIMITS, workSchema } from '@amizu/contract';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { count, edit, ORIGIN, outcome, Server } from './support/server.ts';

describe('GET /api/health', () => {
  it('ログインしていなくても、環境の名前と版だけを返す', async () => {
    const response = await new Server({ APP_VERSION: 'v1' }).fetch('/api/health');
    const health = await response.json();
    expect(health).toEqual({ status: 'ok', version: 'v1', environment: 'production' });
    expect(healthSchema.safeParse(health).success).toBe(true);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('書き込みの Origin', () => {
  it.each([
    ['ほかのサイト', 'https://evil.example.com'],
    ['http の自分', ORIGIN.replace('https', 'http')],
    ['自分の名前で始まるサイト', `${ORIGIN}.evil.example.com`],
    ['null', 'null'],
    ['手元', 'http://localhost:5173'],
  ])('%s からの登録・編集・公開・削除を断る', async (_name, Origin) => {
    const a = new Server().person('a@example.com');
    const work = await a.create();
    for (const [method, path, body] of [
      ['POST', '', { name: 'x' }],
      ['PUT', `/${work.id}`, edit(work, { name: 'x' })],
      ['PUT', `/${work.id}/visibility`, { visibility: 'shared' }],
      ['DELETE', `/${work.id}`, undefined],
    ] as const) {
      const response = await a.send(method, path, body, { Origin });
      expect(await outcome(response)).toEqual([403, 'forbidden']);
    }
    const now = await (await a.send('GET', `/${work.id}`)).json();
    expect(now).toEqual(work);
    expect(await count('works')).toBe(1);
  });

  it('Origin がなくても断る', async () => {
    const server = new Server();
    const response = await server.fetch('/api/works', {
      method: 'POST',
      headers: {
        ...(await server.signIn('a@example.com')),
        'Content-Type': 'application/json',
      },
      body: '{"name":"x"}',
    });
    expect(await outcome(response)).toEqual([403, 'forbidden']);
  });
});

describe('本文', () => {
  it('JSON でない種類と、読めない JSON を断る', async () => {
    const a = new Server().person('a@example.com');
    const form = await a.send('POST', '', '{}', { 'Content-Type': 'text/plain' });
    expect(await outcome(form)).toEqual([415, 'unsupported_media_type']);
    for (const body of ['', '{', 'null', '[]', '{}']) {
      expect(await outcome(await a.send('POST', '', body))).toEqual([400, 'invalid_request']);
    }
  });

  it('32 KB を超えると断る。長さを書かずに分けて送っても同じ', async () => {
    const server = new Server();
    const a = server.person('a@example.com');
    const big = JSON.stringify({ name: 'x', memo: 'a'.repeat(32 * 1024) });
    expect(await outcome(await a.send('POST', '', big))).toEqual([413, 'payload_too_large']);
    const streamed = await server.fetch('/api/works', {
      method: 'POST',
      headers: {
        ...(await server.signIn('a@example.com')),
        Origin: ORIGIN,
        'Content-Type': 'application/json',
      },
      body: new Blob([big]).stream(),
    });
    expect(await outcome(streamed)).toEqual([413, 'payload_too_large']);
    expect(await count('works')).toBe(0);
  });

  it('すべての欄を上限まで埋めた作品は、保存できる', async () => {
    const yarn = {
      name: '糸'.repeat(LIMITS.yarnName),
      color: '色'.repeat(LIMITS.yarnColor),
      weight: '太'.repeat(LIMITS.yarnWeight),
    };
    const yarns = Array.from({ length: LIMITS.yarns }, () => yarn);
    const size = { heightMm: 1234.5678, widthMm: 1234.5678, depthMm: 1234.5678 };
    const fields = {
      name: '名'.repeat(LIMITS.name),
      memo: '\n'.repeat(LIMITS.memo / 2) + 'メ'.repeat(LIMITS.memo / 2),
      sourceKind: 'mascot',
      size,
      yarns,
      hookSize: '号'.repeat(LIMITS.hookSize),
      gauge: { stitchMm: 100.123456, roundMm: 100.123456 },
      target: { size, yarns },
    };
    const response = await new Server().person('a@example.com').post(fields);
    expect(response.status).toBe(201);
    expect(workSchema.parse(await response.json())).toMatchObject(fields);
  });
});

it('知らない API は 404 の JSON を返す', async () => {
  for (const path of ['/api', '/api/unknown']) {
    expect(await outcome(await new Server().fetch(path))).toEqual([404, 'not_found']);
  }
});

it('例外の中身を、応答にもログにも出さない', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await env.DB.prepare('DROP TABLE works').run();
  const response = await new Server().person('a@example.com').send('GET');
  expect(await outcome(response)).toEqual([500, 'internal_error']);
  expect(log.mock.calls).toEqual([['unhandled_error']]);
});
