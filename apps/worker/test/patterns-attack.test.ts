// 確かめてから書くまでの間に、ほかの操作が割り込む場合
import { versionSchema, type Work, workSchema } from '@amizu/contract';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { Agent } from './support/agent.ts';
import { gated } from './support/gated.ts';
import { count, edit, outcome, type Person, Server } from './support/server.ts';

const SAVE = /INSERT INTO pattern_versions/;
const CONFIRM = /update "pattern_versions"/i;
const NOT_FOUND = { ok: false, reason: 'not_found' };

async function setUp() {
  const server = new Server();
  const [a, b] = [server.person('a@example.com'), server.person('b@example.com')];
  const work = await a.create();
  await b.signIn();
  const agent = new Agent(server, 'a@example.com');
  return { server, a, b, work, agent, stranger: new Agent(server, 'b@example.com') };
}
/** `pattern` に合う文の手前で止めて `act` を始め、`between` を済ませてから続ける */
async function interrupted<T>(
  server: Server,
  pattern: RegExp,
  act: () => Promise<T>,
  between: () => Promise<unknown>,
): Promise<T> {
  const { DB, reached, open } = gated(env.DB, pattern);
  server.env.DB = DB;
  const late = act();
  await reached;
  server.env.DB = env.DB;
  await between();
  open();
  return late;
}
const read = async (person: Person, work: Work) =>
  workSchema.parse(await (await person.send('GET', `/${work.id}`)).json());
const confirm = (person: Person, work: Work, number: number) =>
  person.send('PUT', `/${work.id}/confirmation`, { number });
const counted = () => env.DB.prepare('SELECT bytes FROM pattern_storage').first<number>('bytes');
const marked = () =>
  env.DB.prepare(
    'SELECT count(*) AS n FROM pattern_versions WHERE confirmed_at IS NOT NULL',
  ).first<number>('n');
const hide = (person: Person, work: Work) =>
  person.send('PUT', `/${work.id}/visibility`, { visibility: 'private' });

describe('割り込み', () => {
  it('保存の途中で作品が消えたら、版も合計も残さない', async () => {
    const { server, a, work, agent } = await setUp();
    const saved = await interrupted(
      server,
      SAVE,
      () => agent.save(work, 0),
      () => a.send('DELETE', `/${work.id}`),
    );
    expect(saved).toEqual(NOT_FOUND);
    expect([await count('pattern_versions'), await counted()]).toEqual([0, 0]);
  });

  it('削除の途中で版が足されても、版も合計も残さない', async () => {
    const { server, a, work, agent } = await setUp();
    await agent.save(work, 0);
    const response = await interrupted(
      server,
      /delete from "works"/i,
      () => a.send('DELETE', `/${work.id}`),
      async () => {
        expect(await agent.save(work, 1)).toMatchObject({ ok: true });
      },
    );
    expect(response.status).toBe(204);
    expect([await count('pattern_versions'), await counted()]).toEqual([0, 0]);
  });

  it('確定の途中で作品が消えたら 404', async () => {
    const { server, a, work, agent } = await setUp();
    await agent.save(work, 0);
    const response = await interrupted(
      server,
      CONFIRM,
      () => confirm(a, work, 1),
      () => a.send('DELETE', `/${work.id}`),
    );
    expect(await outcome(response)).toEqual([404, 'not_found']);
  });

  it('確定の途中で公開をやめたら、ほかの人の確定は通らない', async () => {
    const { server, a, b, work, agent } = await setUp();
    await a.share(work);
    await agent.save(work, 0);
    const response = await interrupted(
      server,
      CONFIRM,
      () => confirm(b, work, 1),
      () => hide(a, work),
    );
    expect(await outcome(response)).toEqual([404, 'not_found']);
    expect(await marked()).toBe(0);
    expect((await read(a, work)).status).toBe('reviewing');
  });

  it('保存の途中で公開をやめたら、ほかの人の版は足されない', async () => {
    const { server, a, work, stranger } = await setUp();
    await a.share(work);
    const saved = await interrupted(
      server,
      SAVE,
      () => stranger.save(work, 0),
      () => hide(a, work),
    );
    expect(saved).toEqual(NOT_FOUND);
    expect([await count('pattern_versions'), await counted()]).toEqual([0, 0]);
    expect((await read(a, work)).status).toBe('waiting');
  });

  it('同じ版を同時に確定したら、どちらも通り、初めの時刻が残る', async () => {
    const { server, a, work, agent } = await setUp();
    await agent.save(work, 0);
    const first = server.time + 1000;
    const late = await interrupted(
      server,
      CONFIRM,
      () => confirm(a, work, 1),
      async () => {
        server.time = first;
        expect((await confirm(a, work, 1)).status).toBe(200);
        server.time += 1000;
      },
    );
    expect(versionSchema.parse(await late.json()).confirmedAt).toBe(first);
    expect((await read(a, work)).updatedAt).toBe(first);
  });
});

describe('作品の状態', () => {
  it('版を書いた後の、登録の送り直しと編集は、状態を戻さない', async () => {
    const { a, work, agent } = await setUp();
    await agent.save(work, 0);
    const resend = () => a.send('POST', '', { id: work.id, name: 'くま' });
    expect(workSchema.parse(await (await resend()).json()).status).toBe('reviewing');
    await confirm(a, work, 1);
    expect(workSchema.parse(await (await resend()).json()).status).toBe('confirmed');
    // 確定の前に開いた画面からの編集
    const response = await a.send('PUT', `/${work.id}`, edit(work, { name: 'くま 2' }));
    expect(workSchema.parse(await response.json()).status).toBe('confirmed');
  });

  it('1 日の行を使い切ったら、確定は何も書かない', async () => {
    const { server, a, work, agent } = await setUp();
    await agent.save(work, 0);
    server.env.DAILY_ROW_LIMIT = '0';
    expect(await outcome(await confirm(a, work, 1))).toEqual([429, 'daily_limit']);
    expect(await marked()).toBe(0);
    expect((await read(a, work)).status).toBe('reviewing');
  });
});
