import { LIMITS } from '@amizu/contract';
import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { takeWrite } from '../src/db/daily-usage.ts';
import { count, edit, outcome, Server } from './support/server.ts';

const LIMITED = [429, 'daily_limit'];
const DAY = 24 * 60 * 60 * 1000;

/** 書いた行の数を足していく D1 */
function metered(database: D1Database) {
  let rows = 0;
  const add = <T extends D1Result>(result: T): T => {
    rows += result.meta.rows_written;
    return result;
  };
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const all = async () => add(await statement.all());
    return {
      bind: (...values: unknown[]) => wrap(statement.bind(...values)),
      all,
      run: async () => add(await statement.run()),
      // raw() は書いた数を返さないので、all() から作る
      raw: async () => (await all()).results.map((row) => Object.values(row)),
    } as unknown as D1PreparedStatement;
  };
  const DB = { prepare: (query: string) => wrap(database.prepare(query)) } as unknown as D1Database;
  return { DB, written: () => rows };
}

it('1 回の書き込みは、数える行を入れて 2 行。読むときと断るときは 0 行', async () => {
  const { DB, written } = metered(env.DB);
  const server = new Server({ DB });
  const [a, b] = [server.person('a@example.com'), server.person('b@example.com')];
  const rowsOf = async (action: () => Promise<unknown>) => {
    const before = written();
    await action();
    return written() - before;
  };
  // 初めての人の分は、行と一意の索引
  expect(await rowsOf(() => a.send('GET'))).toBe(2);
  await b.send('GET');
  const work = await a.create();
  expect([
    await rowsOf(() => a.create()),
    await rowsOf(() => a.send('PUT', `/${work.id}`, edit(work))),
    await rowsOf(() => a.share(work)),
    await rowsOf(() => b.send('PUT', `/${work.id}`, edit(work, { version: 2 }))),
  ]).toEqual([2, 2, 2, 2]);
  expect([
    await rowsOf(() => a.send('GET')),
    await rowsOf(() => a.send('GET', `/${work.id}`)),
    await rowsOf(() => a.send('PUT', `/${work.id}`, edit(work))),
    await rowsOf(() => b.send('DELETE', `/${work.id}`)),
    await rowsOf(() => a.post({ name: '' })),
  ]).toEqual([0, 0, 0, 0, 0]);
  server.env.DAILY_WRITE_LIMIT = '1';
  expect(await rowsOf(() => a.post({ name: 'x' }))).toBe(0);
  server.env.DAILY_WRITE_LIMIT = '1000';
  expect(await rowsOf(() => a.send('DELETE', `/${work.id}`))).toBe(2);
});

it('上限に届くと、全員のすべての書き込みを断り、次の日 (UTC) に戻る', async () => {
  const server = new Server({ DAILY_WRITE_LIMIT: '3' });
  const [a, b] = [server.person('a@example.com'), server.person('b@example.com')];
  const work = await a.create();
  await a.share(work);
  await b.create();
  for (const response of [
    await a.post({ name: 'x' }),
    await b.send('PUT', `/${work.id}`, edit(work)),
    await a.share(work),
    await a.send('DELETE', `/${work.id}`),
  ]) {
    expect(await outcome(response)).toEqual(LIMITED);
  }
  expect(await count('works')).toBe(2);
  expect((await a.send('GET')).status).toBe(200);
  server.time += DAY;
  expect((await a.post({ name: 'x' })).status).toBe(201);
});

it('同時に来ても、上限を超えない', async () => {
  const taken = await Promise.all(Array.from({ length: 10 }, () => takeWrite(env.DB, 4, 0)));
  expect(taken.filter(Boolean)).toHaveLength(4);
});

it.each(['0', '', 'x', '-1'])('上限が %j なら、何も書かせない', async (DAILY_WRITE_LIMIT) => {
  const a = new Server({ DAILY_WRITE_LIMIT }).person('a@example.com');
  expect(await outcome(await a.post({ name: 'x' }))).toEqual(LIMITED);
});

it('1 人が登録できる数に上限がある', async () => {
  const server = new Server();
  const a = server.person('a@example.com');
  const { id } = await a.create();
  await env.DB.prepare(
    `WITH RECURSIVE n (i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
     INSERT INTO works SELECT 'w' || i, owner_id, visibility, status, version, name, source_kind,
       height_mm, width_mm, depth_mm, yarns, hook_size, gauge_stitch_mm, gauge_round_mm, target,
       memo, created_at, updated_at FROM works, n`,
  )
    .bind(LIMITS.worksPerPerson)
    .run();
  expect(await count('works')).toBe(LIMITS.worksPerPerson);
  // 最後の 1 つの送り直しは、数が増えないので通す
  expect((await a.post({ id, name: 'x' })).status).toBe(201);
  expect(await outcome(await a.post({ name: 'x' }))).toEqual([409, 'too_many_works']);
  expect((await server.person('b@example.com').post({ name: 'x' })).status).toBe(201);
});
