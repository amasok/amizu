import { type Work, workListSchema, workSchema } from '@amizu/contract';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { count, edit, outcome, type Person, Server } from './support/server.ts';

const FULL = {
  name: 'ねこのマスコット',
  memo: '1 行目\n2 行目',
  sourceKind: 'mascot',
  size: { heightMm: 80.5, widthMm: 60, depthMm: null },
  yarns: [{ name: '並太', color: '茶', weight: '並太' }],
  hookSize: '5/0 号',
  gauge: { stitchMm: 5, roundMm: 4.8 },
  target: {
    size: { heightMm: 120, widthMm: null, depthMm: null },
    yarns: [{ name: '', color: '白', weight: '' }],
  },
} as const;

function people() {
  const server = new Server();
  return { server, a: server.person('a@example.com'), b: server.person('b@example.com') };
}
const get = async (person: Person, work: Work) =>
  workSchema.parse(await (await person.send('GET', `/${work.id}`)).json());
const listed = async (person: Person) =>
  workListSchema.parse(await (await person.send('GET')).json()).works;

describe('作品', () => {
  it('登録すると、自分だけが見える「編み図案待ち」になる', async () => {
    const { a } = people();
    const response = await a.post({ name: 'くま' });
    expect(response.status).toBe(201);
    const work = workSchema.parse(await response.json());
    expect(work).toMatchObject({ status: 'waiting', visibility: 'private', mine: true });
    expect(await get(a, work)).toEqual(work);
  });

  it('すべての欄を、登録・編集・詳細で同じに返す', async () => {
    const { server, a } = people();
    const work = await a.create(FULL);
    expect(work).toMatchObject(FULL);
    server.time += 1000;
    const changed = { ...FULL, name: 'いぬ', sourceKind: 'other', target: null } as const;
    const response = await a.send('PUT', `/${work.id}`, { ...changed, version: 1 });
    expect(response.status).toBe(200);
    const after = await get(a, work);
    expect(after).toEqual({ ...work, ...changed, version: 2, updatedAt: server.time });
  });

  it('応答が届かずに送り直しても、作品は 1 つで、最後に送った中身になる', async () => {
    const { a } = people();
    const { id } = await a.create({ name: '1 回目' });
    const again = await a.post({ id, name: '2 回目' });
    expect(again.status).toBe(201);
    expect((await listed(a)).map(({ name }) => name)).toEqual(['2 回目']);
  });

  it('登録の送り直しで、直した後の作品と、ほかの人の作品を書き換えない', async () => {
    const { a, b } = people();
    const work = await a.create();
    await a.share(work);
    const { id } = work;
    expect(await outcome(await b.post({ id, name: 'x' }))).toEqual([409, 'conflict']);
    expect(await get(a, work)).toEqual({ ...work, visibility: 'shared' });
    await a.send('PUT', `/${id}`, edit(work, { name: '直した' }));
    expect(await outcome(await a.post({ id, name: 'x' }))).toEqual([409, 'conflict']);
    expect((await get(a, work)).name).toBe('直した');
  });

  it('一覧は、新しく直した順', async () => {
    const { server, a } = people();
    const first = await a.create({ name: '1' });
    server.time += 1000;
    await a.create({ name: '2' });
    server.time += 1000;
    await a.send('PUT', `/${first.id}`, edit(first));
    expect((await listed(a)).map(({ name }) => name)).toEqual(['1', '2']);
  });

  it('消すと、なくなる', async () => {
    const { a } = people();
    const work = await a.create();
    expect((await a.send('DELETE', `/${work.id}`)).status).toBe(204);
    expect(await outcome(await a.send('GET', `/${work.id}`))).toEqual([404, 'not_found']);
    expect(await count('works')).toBe(0);
  });

  it('状態を API から変えられない', async () => {
    const { a } = people();
    const refused = [400, 'invalid_request'];
    const status = 'confirmed';
    expect(await outcome(await a.post({ name: 'a', status }))).toEqual(refused);
    const work = await a.create();
    const update = await a.send('PUT', `/${work.id}`, { ...edit(work), status });
    expect(await outcome(update)).toEqual(refused);
    expect((await get(a, work)).status).toBe('waiting');
  });

  it('開いた後にほかの人が直していたら、上書きしない', async () => {
    const { a, b } = people();
    const work = await a.create();
    await a.share(work);
    const [first, second] = await Promise.all([
      a.send('PUT', `/${work.id}`, edit(work, { name: 'a' })),
      b.send('PUT', `/${work.id}`, edit(work, { name: 'b' })),
    ]);
    const statuses = [first.status, second.status];
    expect(statuses.toSorted()).toEqual([200, 409]);
    const { name, version } = await get(a, work);
    expect([name, version]).toEqual([statuses[0] === 200 ? 'a' : 'b', 2]);
    const again = await a.send('PUT', `/${work.id}`, edit(work));
    expect(await outcome(again)).toEqual([409, 'conflict']);
  });
});

describe('権限', () => {
  /** 作品への操作のすべて */
  const actions: [string, (person: Person, work: Work) => Promise<Response>][] = [
    ['見る', (person, work) => person.send('GET', `/${work.id}`)],
    ['直す', (person, work) => person.send('PUT', `/${work.id}`, edit(work, { name: 'x' }))],
    ['公開範囲を変える', (person, work) => person.share(work)],
    ['消す', (person, work) => person.send('DELETE', `/${work.id}`)],
  ];

  it.each(actions)(
    'ほかの人の「自分だけ」の作品を%sと、ない作品と同じ応答になる',
    async (_name, act) => {
      const { a, b } = people();
      const work = await a.create();
      const hidden = await act(b, work);
      const missing = await act(b, { ...work, id: crypto.randomUUID() });
      expect(hidden.status).toBe(404);
      expect(await hidden.text()).toBe(await missing.text());
      expect(await listed(b)).toEqual([]);
      expect(await get(a, work)).toEqual(work);
    },
  );

  it('「全員」の作品は、ほかの人も見て直せる。公開範囲の変更と削除はできない', async () => {
    const { a, b } = people();
    const work = await a.create();
    expect((await a.share(work)).status).toBe(200);
    expect(await listed(b)).toMatchObject([{ id: work.id, mine: false, visibility: 'shared' }]);
    const update = await b.send('PUT', `/${work.id}`, edit(work, { name: 'b が直した' }));
    expect(update.status).toBe(200);
    const denied = [403, 'forbidden'];
    const hide = await b.send('PUT', `/${work.id}/visibility`, { visibility: 'private' });
    expect(await outcome(hide)).toEqual(denied);
    expect(await outcome(await b.send('DELETE', `/${work.id}`))).toEqual(denied);
    expect(await get(a, work)).toMatchObject({
      name: 'b が直した',
      visibility: 'shared',
      mine: true,
    });
  });

  it('「自分だけ」に戻すと、ほかの人から見えなくなる', async () => {
    const { a, b } = people();
    const work = await a.create();
    await a.share(work);
    await a.send('PUT', `/${work.id}/visibility`, { visibility: 'private' });
    expect(await listed(b)).toEqual([]);
    const update = await b.send('PUT', `/${work.id}`, edit(work));
    expect(await outcome(update)).toEqual([404, 'not_found']);
  });

  it('応答に、作った人の ID とメールアドレスを出さない', async () => {
    const { a, b } = people();
    const work = await a.create();
    await a.share(work);
    const owner = await env.DB.prepare('SELECT id FROM users').first<string>('id');
    for (const path of ['', `/${work.id}`]) {
      const text = await (await b.send('GET', path)).text();
      expect(text).not.toContain('a@example.com');
      expect(text).not.toContain(owner);
    }
  });
});
