import { LIMITS } from '@amizu/contract';
import { env } from 'cloudflare:workers';
import { expect, it, vi } from 'vitest';
import { takeRows } from '../src/db/daily-usage.ts';
import { Agent } from './support/agent.ts';
import { broken } from './support/bucket.ts';
import { metered } from './support/metered.ts';
import { count, edit, outcome, Server } from './support/server.ts';

const LIMITED = [429, 'daily_limit'];
const DAY = 24 * 60 * 60 * 1000;

it('書く前に数えた行が、実際に書いた行と同じになる。読むときと断るときは 0 行', async () => {
  const { DB, written } = metered(env.DB);
  const server = new Server({ DB });
  const [a, b] = [server.person('a@example.com'), server.person('b@example.com')];
  const counted = async () =>
    (await env.DB.prepare('SELECT rows_written FROM daily_usage').first<number>('rows_written')) ??
    0;
  /** [数えた行, 書いた行] */
  const rowsOf = async (action: () => Promise<unknown>) => {
    const before = [await counted(), written()] as const;
    await action();
    return [(await counted()) - before[0], written() - before[1]];
  };
  const same = (rows: number) => [rows, rows];
  const work = await a.create();
  expect(await rowsOf(() => a.create())).toEqual(same(2));
  expect(await rowsOf(() => a.send('PUT', `/${work.id}`, edit(work)))).toEqual(same(2));
  expect(await rowsOf(() => a.share(work))).toEqual(same(2));

  // 写真を足すときは、書き終える 2 行 (行・見本の索引) と、R2 に書けずにやめる 2 行の、どちらでも同じ
  const id = crypto.randomUUID();
  const photo = `/${work.id}/photos/${id}`;
  expect(await rowsOf(() => a.upload(work, { id }))).toEqual(same(6));
  const failing = new Server({ DB, PHOTOS: broken(env.PHOTOS, 'put') }).person('a@example.com');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  expect(await rowsOf(() => failing.upload(work))).toEqual(same(6));
  expect(
    await rowsOf(() => b.send('PATCH', photo, { view: 'side', note: '定規と一緒に' })),
  ).toEqual(same(2));
  const marks = { top: { x: 0.5, y: 0.1 } };
  expect(await rowsOf(() => b.send('PATCH', `${photo}/marks`, marks))).toEqual(same(2));

  for (const action of [
    () => a.send('GET'),
    () => a.send('GET', `/${work.id}`),
    () => a.send('GET', photo),
    () => a.upload(work, { id }),
    () => a.send('PATCH', `${photo}/marks`, {}),
    () => a.upload(work, { content: new Uint8Array(3) }),
    () => a.send('PUT', `/${work.id}`, edit(work)),
    () => b.send('DELETE', `/${work.id}`),
    () => a.post({ name: '' }),
  ]) {
    expect(await rowsOf(action)).toEqual(same(0));
  }
  server.env.DAILY_ROW_LIMIT = '1';
  expect(await rowsOf(() => a.post({ name: 'x' }))).toEqual(same(0));
  server.env.DAILY_ROW_LIMIT = '1000';

  // 外す印で 3 行、片付けで 3 行
  expect(await rowsOf(() => a.send('DELETE', photo))).toEqual(same(6));
  await a.addPhoto(work);
  await a.addPhoto(work);
  // 作品の 2 行と、写真 1 枚ごとに 2 行。片付けは 1 行と、1 枚ごとに 2 行
  expect(await rowsOf(() => a.send('DELETE', `/${work.id}`))).toEqual(same(2 + 4 + 1 + 4));
  expect(await count('photos')).toBe(0);

  // 編み図。保存は版・合計・作品、確定は版・作品。消すときは版ごとに 1 行と、合計
  const other = await a.create();
  const agent = new Agent(server, 'a@example.com');
  const confirm = (number: number) => a.send('PUT', `/${other.id}/confirmation`, { number });
  expect(await rowsOf(() => agent.save(other, 0))).toEqual(same(4));
  expect(await rowsOf(() => agent.save(other, 1))).toEqual(same(4));
  for (const action of [
    () => agent.save(other, 1),
    () => a.send('GET', `/${other.id}/versions`),
    () => a.send('GET', `/${other.id}/versions/2`),
    () => confirm(1),
  ]) {
    expect(await rowsOf(action)).toEqual(same(0));
  }
  expect(await rowsOf(() => confirm(2))).toEqual(same(3));
  expect(await rowsOf(() => confirm(2))).toEqual(same(0));
  expect(await rowsOf(() => a.send('DELETE', `/${other.id}`))).toEqual(same(2 + 2 + 1));
});

it('上限に届くと、全員のすべての書き込みを断り、次の日 (UTC) に戻る', async () => {
  const server = new Server({ DAILY_ROW_LIMIT: '7' });
  const [a, b] = [server.person('a@example.com'), server.person('b@example.com')];
  const work = await a.create();
  await a.share(work);
  await b.create();
  for (const response of [
    await a.post({ name: 'x' }),
    await b.send('PUT', `/${work.id}`, edit(work)),
    await a.share(work),
    await b.upload(work),
    await a.send('DELETE', `/${work.id}`),
  ]) {
    expect(await outcome(response)).toEqual(LIMITED);
  }
  expect(await new Agent(server, 'a@example.com').save(work, 0)).toEqual({
    ok: false,
    reason: 'daily_limit',
  });
  expect(await count('works')).toBe(2);
  expect((await a.send('GET')).status).toBe(200);
  server.time += DAY;
  expect((await a.post({ name: 'x' })).status).toBe(201);
});

it('同時に来ても、上限を超えない', async () => {
  const taken = await Promise.all(Array.from({ length: 10 }, () => takeRows(env.DB, 9, 0, 2)));
  expect(taken.filter(Boolean)).toHaveLength(4);
});

it.each(['0', '', 'x', '-1'])('上限が %j なら、何も書かせない', async (DAILY_ROW_LIMIT) => {
  const a = new Server({ DAILY_ROW_LIMIT }).person('a@example.com');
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
