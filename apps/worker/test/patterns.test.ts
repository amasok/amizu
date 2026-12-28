import {
  patternVersionSchema,
  VERSION_LIMITS,
  versionListSchema,
  versionSchema,
  type Work,
  workSchema,
} from '@amizu/contract';
import { parsePattern } from '@amizu/pattern';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { Agent, bear } from './support/agent.ts';
import { gated } from './support/gated.ts';
import { count, outcome, type Person, Server } from './support/server.ts';

async function setUp(settings: Partial<Env> = {}) {
  const server = new Server(settings);
  const [a, b] = [server.person('a@example.com'), server.person('b@example.com')];
  const work = await a.create();
  await b.signIn();
  const agent = new Agent(server, 'a@example.com');
  return { server, a, b, work, agent, stranger: new Agent(server, 'b@example.com') };
}
const read = async (person: Person, work: Work) =>
  workSchema.parse(await (await person.send('GET', `/${work.id}`)).json());
const list = async (person: Person, work: Work) =>
  versionListSchema.parse(await (await person.send('GET', `/${work.id}/versions`)).json()).versions;
const confirm = (person: Person, work: Work, number: unknown) =>
  person.send('PUT', `/${work.id}/confirmation`, { number });
/** 数えている編み図の合計と、実際の合計。1 版ごとに 4 KB の倍数に切り上げる */
const storage = async () => [
  await env.DB.prepare('SELECT bytes FROM pattern_storage').first<number>('bytes'),
  await env.DB.prepare(
    `SELECT coalesce(
       sum((length(CAST(reason AS BLOB)) + length(CAST(pattern AS BLOB)) + 4095) / 4096 * 4096), 0) AS n
     FROM pattern_versions`,
  ).first<number>('n'),
];
const refused = (reason: string) => ({ ok: false, reason });

describe('版の保存', () => {
  it('初めての版で「確認中」になり、理由・書いた人・日時・編み図を読める', async () => {
    const { server, a, work, agent } = await setUp();
    expect(work).toMatchObject({ status: 'waiting', latestVersion: null });
    server.time += 1000;
    const saved = await agent.save(work, 0, { reason: ' 写真から作った ' });
    const version = {
      number: 1,
      reason: '写真から作った',
      by: 'agent',
      createdAt: server.time,
      confirmedAt: null,
    };
    expect(saved).toEqual({ ok: true, value: version });
    expect(await list(a, work)).toEqual([version]);
    const response = await a.send('GET', `/${work.id}/versions/1`);
    expect(response.headers.get('content-type')).toBe('application/json');
    const parsed = parsePattern(bear);
    expect(patternVersionSchema.parse(await response.json())).toEqual({
      ...version,
      pattern: parsed.ok && parsed.pattern,
    });
    expect(await read(a, work)).toEqual({
      ...work,
      status: 'reviewing',
      latestVersion: { number: 1, createdAt: server.time },
      updatedAt: server.time,
    });
  });

  it('元の版がいまの版と違えば断る', async () => {
    const { a, work, agent } = await setUp();
    expect(await agent.save(work, 1)).toEqual(refused('conflict'));
    await agent.save(work, 0);
    for (const base of [0, 2]) expect(await agent.save(work, base)).toEqual(refused('conflict'));
    expect(await agent.save(work, 1)).toMatchObject({ ok: true, value: { number: 2 } });
    expect((await list(a, work)).map(({ number }) => number)).toEqual([2, 1]);
  });

  it('同時に書いても、片方だけが通る', async () => {
    const { a, work, agent, server } = await setUp();
    // どちらも元の版を確かめ終えてから、足す文を流す
    const { DB, reached, open } = gated(env.DB, /INSERT INTO pattern_versions/);
    server.env.DB = DB;
    const first = agent.save(work, 0, { reason: '先' });
    await reached;
    server.env.DB = env.DB;
    expect(await agent.save(work, 0, { reason: '後' })).toMatchObject({ ok: true });
    open();
    expect(await first).toEqual(refused('conflict'));
    expect((await list(a, work)).map(({ reason }) => reason)).toEqual(['後']);

    const results = await Promise.all(Array.from({ length: 5 }, () => agent.save(work, 1)));
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect((await read(a, work)).latestVersion?.number).toBe(2);
    const [counted, actual] = await storage();
    expect(counted).toBe(actual);
  });

  it.each([
    ['理由なし', { reason: '' }],
    ['空白だけの理由', { reason: ' \u3000' }],
    ['改行のある理由', { reason: 'a\nb' }],
    ['長すぎる理由', { reason: 'あ'.repeat(VERSION_LIMITS.reason + 1) }],
    ['欄のない理由', { reason: undefined as unknown as string }],
    ['負の元の版', { base: -1 }],
  ])('%s は断る', async (_name, changed) => {
    const { work, agent } = await setUp();
    expect(await agent.save(work, 0, changed)).toEqual(refused('invalid_request'));
    expect(await count('pattern_versions')).toBe(0);
  });

  it('壊れた編み図は、直す所を付けて断り、何も書かない', async () => {
    const { a, work, agent } = await setUp();
    const [head, ...others] = bear.parts;
    const rounds = [
      { yarn: 'A', ops: [{ st: 'sc', n: 6 }] },
      { yarn: 'A', ops: [{ st: 'dec' }] },
    ];
    const result = await agent.save(work, 0, {
      pattern: { ...bear, parts: [{ ...head, rounds, placements: [] }, ...others] },
    });
    expect(result).toMatchObject({ ok: false, reason: 'invalid_pattern', truncated: false });
    expect(JSON.stringify(result)).toContain('"code":"stitch_mismatch"');
    for (const pattern of [undefined, null, '{}', []]) {
      expect(await agent.save(work, 0, { pattern })).toMatchObject(refused('invalid_pattern'));
    }
    expect((await read(a, work)).status).toBe('waiting');
    expect(await storage()).toEqual([0, 0]);
  });

  it('1 作品の版の数に上限がある', async () => {
    const { work, agent } = await setUp();
    await agent.save(work, 0);
    await env.DB.prepare(
      `WITH RECURSIVE n (i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO pattern_versions
       SELECT work_id, i, reason, author_id, token_id, created_at, NULL, bytes, pattern
       FROM pattern_versions, n`,
    )
      .bind(VERSION_LIMITS.perWork - 1)
      .run();
    expect(await agent.save(work, VERSION_LIMITS.perWork - 1)).toMatchObject({ ok: true });
    expect(await agent.save(work, VERSION_LIMITS.perWork)).toEqual(refused('too_many_versions'));
    expect(await count('pattern_versions')).toBe(VERSION_LIMITS.perWork);
  });

  it('アプリ全体の編み図の合計に上限がある。同時に来ても超えない', async () => {
    const { server, a, work, agent } = await setUp();
    await agent.save(work, 0);
    const [bytes = 0] = await storage();
    server.env.PATTERN_STORAGE_LIMIT = String(Number(bytes) * 3);
    const others = await Promise.all(Array.from({ length: 4 }, () => a.create()));
    const results = await Promise.all(others.map((other) => agent.save(other, 0)));
    expect(results.filter(({ ok }) => ok)).toHaveLength(2);
    expect(results.filter(({ ok }) => !ok)).toEqual([
      refused('pattern_storage_full'),
      refused('pattern_storage_full'),
    ]);
    expect(await storage()).toEqual([Number(bytes) * 3, Number(bytes) * 3]);
    for (const limit of ['', 'x', '0']) {
      server.env.PATTERN_STORAGE_LIMIT = limit;
      expect(await agent.save(work, 1)).toEqual(refused('pattern_storage_full'));
    }
  });

  it('書いた版は、DB でも書き換えられない', async () => {
    const { work, agent } = await setUp();
    await agent.save(work, 0);
    for (const column of ['reason', 'pattern', 'created_at', 'number']) {
      const update = env.DB.prepare(`UPDATE pattern_versions SET ${column} = ${column}`).run();
      await expect(update).rejects.toThrow('append only');
    }
  });
});

describe('確定', () => {
  it('見ている版が最新のときだけ確定でき、新しい版で「確認中」に戻っても印が残る', async () => {
    const { server, a, work, agent } = await setUp();
    expect(await outcome(await confirm(a, work, 1))).toEqual([404, 'not_found']);
    await agent.save(work, 0);
    await agent.save(work, 1);
    expect(await outcome(await confirm(a, work, 1))).toEqual([409, 'newer_version']);
    expect(await outcome(await confirm(a, work, 3))).toEqual([404, 'not_found']);
    for (const number of [0, '2', null, 1.5]) {
      expect(await outcome(await confirm(a, work, number))).toEqual([400, 'invalid_request']);
    }
    expect((await read(a, work)).status).toBe('reviewing');

    const response = await confirm(a, work, 2);
    expect(response.status).toBe(200);
    const confirmedAt = server.time;
    expect(versionSchema.parse(await response.json())).toMatchObject({ number: 2, confirmedAt });
    expect((await read(a, work)).status).toBe('confirmed');
    // 応答が届かずに送り直しても、初めの時刻のまま
    server.time += 1000;
    expect(versionSchema.parse(await (await confirm(a, work, 2)).json()).confirmedAt).toBe(
      confirmedAt,
    );

    await agent.save(work, 2);
    expect((await read(a, work)).status).toBe('reviewing');
    const marks = (await list(a, work)).map((version) => [version.number, version.confirmedAt]);
    expect(marks).toEqual([
      [3, null],
      [2, confirmedAt],
      [1, null],
    ]);
    expect(await outcome(await confirm(a, work, 2))).toEqual([409, 'newer_version']);
  });

  it('確かめてから書くまでに新しい版ができたら断る', async () => {
    const { server, a, work, agent } = await setUp();
    await agent.save(work, 0);
    const { DB, reached, open } = gated(env.DB, /update "pattern_versions"/i);
    server.env.DB = DB;
    const late = confirm(a, work, 1);
    await reached;
    server.env.DB = env.DB;
    await agent.save(work, 1);
    open();
    expect(await outcome(await late)).toEqual([409, 'newer_version']);
    expect(await read(a, work)).toMatchObject({ status: 'reviewing' });
    expect((await list(a, work)).every((version) => version.confirmedAt === null)).toBe(true);
  });

  it('エージェントは確定できない', async () => {
    const { a, work, agent } = await setUp();
    await agent.save(work, 0);
    expect(await (await agent.store()).confirm(work.id, 1)).toEqual(refused('forbidden'));
    expect((await read(a, work)).status).toBe('reviewing');
  });

  it('ログインしていなければ、ほかのサイトからなら、断る', async () => {
    const { server, a, work, agent } = await setUp();
    await agent.save(work, 0);
    const path = `/api/works/${work.id}/confirmation`;
    const init = { method: 'PUT', body: '{"number":1}' };
    const own = { Origin: 'https://amizu.example.com', 'Content-Type': 'application/json' };
    expect((await server.fetch(path, { ...init, headers: own })).status).toBe(401);
    const Origin = 'https://evil.example.com';
    const other = await a.send('PUT', `/${work.id}/confirmation`, { number: 1 }, { Origin });
    expect(other.status).toBe(403);
    expect((await read(a, work)).status).toBe('reviewing');
  });
});

describe('見える人', () => {
  it('見えない作品は、読む・書く・確定のどれも、ない作品と同じになる', async () => {
    const { a, b, work, agent, stranger } = await setUp();
    await agent.save(work, 0);
    const missing = { ...work, id: crypto.randomUUID() };
    for (const act of [
      (one: Work) => b.send('GET', `/${one.id}/versions`),
      (one: Work) => b.send('GET', `/${one.id}/versions/1`),
      (one: Work) => confirm(b, one, 1),
    ]) {
      const hidden = await act(work);
      expect(hidden.status).toBe(404);
      expect(await hidden.text()).toBe(await (await act(missing)).text());
    }
    expect(await stranger.save(work, 1)).toEqual(refused('not_found'));
    expect(await list(a, work)).toHaveLength(1);
  });

  it('「全員」の作品は、ほかの人も読んで、書いて、確定できる', async () => {
    const { a, b, work, stranger } = await setUp();
    await a.share(work);
    expect(await stranger.save(work, 0)).toMatchObject({ ok: true });
    expect(await list(b, work)).toHaveLength(1);
    expect((await confirm(b, work, 1)).status).toBe(200);
    expect((await read(a, work)).status).toBe('confirmed');
  });

  it('ない版と、番号でない版は 404', async () => {
    const { a, work, agent } = await setUp();
    expect(await list(a, work)).toEqual([]);
    await agent.save(work, 0);
    for (const number of ['2', '0', '01', '-1', '1.0', 'x', '1e0', '9999999']) {
      expect((await a.send('GET', `/${work.id}/versions/${number}`)).status).toBe(404);
    }
  });
});

it('作品を消すと、その作品の版だけが消え、合計が減る', async () => {
  const { a, work, agent } = await setUp();
  const other = await a.create();
  await agent.save(work, 0);
  await agent.save(work, 1);
  await agent.save(other, 0);
  expect((await a.send('DELETE', `/${work.id}`)).status).toBe(204);
  expect(await count('pattern_versions')).toBe(1);
  const [counted, actual] = await storage();
  expect(counted).toBe(actual);
  expect(await list(a, other)).toHaveLength(1);
});
