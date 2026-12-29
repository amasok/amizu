// D1 の読む行は、同じアカウントのアプリ全体で 1 日 500 万行まで。1 回の要求で読む行が、増えすぎないことを守る
import { LIMITS, PHOTO_LIMITS, VERSION_LIMITS, type Work } from '@amizu/contract';
import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { Agent } from './support/agent.ts';
import { call, connect, type Connected, tokenOf } from './support/mcp.ts';
import { metered } from './support/metered.ts';
import { type Person, Server } from './support/server.ts';

const A = 'a@example.com';
const HOUR = 60 * 60 * 1000;

let server: Server;
let a: Person;
let work: Work;
let client: Connected;
let read: () => number;

/** `action` の間に読んだ行 */
async function rowsOf(action: () => Promise<unknown>) {
  const before = read();
  await action();
  return read() - before;
}

/** 2 人が、作品・写真・版を上限まで足した状態 */
beforeEach(async () => {
  const meter = metered(env.DB);
  read = meter.read;
  server = new Server({ DB: meter.DB, PHOTO_URL_KEY: 'example-key-for-tests-0123456789abcdef' });
  a = server.person(A);
  work = await a.create();
  const theirs = await server.person('b@example.com').create();
  await env.DB.batch([
    env.DB.prepare(`UPDATE works SET visibility = 'shared', updated_at = updated_at + 1000`),
    env.DB.prepare(
      `WITH RECURSIVE n (i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO works SELECT id || i, owner_id, visibility, status, version, name, source_kind,
         height_mm, width_mm, depth_mm, yarns, hook_size, gauge_stitch_mm, gauge_round_mm, target,
         memo, created_at, updated_at - i FROM works, n WHERE id IN (?, ?)`,
    ).bind(LIMITS.worksPerPerson, work.id, theirs.id),
    env.DB.prepare(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO photos (work_id, id, view, note, bytes, created_at, discard_after)
       SELECT id, 'p' || i, 'front', '', 1, 100 - i, NULL FROM works, n`,
    ).bind(PHOTO_LIMITS.perWork),
  ]);
  const agent = new Agent(server, A);
  expect(await agent.save(work, 0)).toMatchObject({ ok: true });
  await env.DB.prepare(
    `WITH RECURSIVE n (i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
     INSERT INTO pattern_versions SELECT work_id, i, reason, author_id, token_id, token_name,
       created_at, confirmed_at, bytes, pattern FROM pattern_versions, n`,
  )
    .bind(VERSION_LIMITS.perWork - 1)
    .run();
  client = await connect(server, (await tokenOf(server, A, 'write')).secret);
}, 30_000);

it('一覧は、見本の写真を、出す作品の分だけ 1 行ずつ読む', async () => {
  const works = 2 * LIMITS.worksPerPerson;
  let listed = { works: [] as { cover: string }[] };
  const rows = await rowsOf(async () => {
    listed = (await call(client, 'list_works')) as typeof listed;
  });
  expect(listed.works).toHaveLength(50);
  // 初めに足した写真
  expect(new Set(listed.works.map(({ cover }) => cover))).toEqual(
    new Set([`p${String(PHOTO_LIMITS.perWork)}`]),
  );
  expect(rows).toBeLessThan(works * 2.5);
  // 画面には全部を出す
  expect(await rowsOf(() => a.send('GET'))).toBeLessThan(works * 4);
});

it('1 つの作品を読むツールと画面は、その作品の行だけを読む', async () => {
  const workId = work.id;
  const tools: [string, object][] = [
    ['get_work', { id: workId }],
    ['get_photo', { workId, photoId: crypto.randomUUID() }],
    ['get_pattern', { workId }],
    ['get_pattern', { workId, version: 1 }],
    ['set_status', { workId, status: 'reviewing' }],
  ];
  for (const [name, args] of tools) {
    const rows = await rowsOf(() => call(client, name, { ...args }));
    expect(rows, name).toBeLessThan(50);
  }
  for (const [path, most] of [
    ['', 50],
    ['/versions/1', 50],
    ['/versions', VERSION_LIMITS.perWork + 50],
  ] as const) {
    const rows = await rowsOf(() => a.send('GET', `/${workId}${path}`));
    expect(rows, path).toBeLessThan(most);
  }
});

it('続けて書いて断られるときも、版を全部は読まない', async () => {
  const agent = new Agent(server, A);
  const base = VERSION_LIMITS.perWork - 1;
  let refused: unknown;
  const rows = await rowsOf(async () => (refused = await agent.save(work, base)));
  expect(refused).toEqual({ ok: false, reason: 'too_many_requests' });
  expect(rows).toBeLessThan(50);
  server.time += HOUR;
  expect(await agent.save(work, base)).toMatchObject({ ok: true });
});
