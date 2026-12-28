import { type Work, PHOTO_LIMITS, workListSchema, workSchema } from '@amizu/contract';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { broken, replaced } from './support/bucket.ts';
import {
  count,
  edit,
  jpeg,
  ORIGIN,
  outcome,
  type Person,
  Server,
  storage,
} from './support/server.ts';

const NOT_FOUND = [404, 'not_found'];

function people(settings: Partial<Env> = {}) {
  const server = new Server(settings);
  return { server, a: server.person('a@example.com'), b: server.person('b@example.com') };
}
const photosOf = async (person: Person, work: Work) =>
  workSchema.parse(await (await person.send('GET', `/${work.id}`)).json()).photos;
const path = (work: Work, id: string) => `/${work.id}/photos/${id}`;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('写真', () => {
  it('同じ方向でも何枚でも足せて、足した順に並ぶ。中身はそのまま返る', async () => {
    const { server, a } = people();
    const work = await a.create();
    const first = await a.addPhoto(work, { view: 'front', content: jpeg(200, 7) });
    server.time += 1;
    const second = await a.addPhoto(work, { view: 'front' });
    server.time += 1;
    const third = await a.addPhoto(work, { view: 'other' });
    expect(await photosOf(a, work)).toEqual([first, second, third]);
    expect(first).toMatchObject({ view: 'front', note: '' });

    const response = await a.send('GET', path(work, first.id));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(jpeg(200, 7));
  });

  it('一覧に、初めの写真と高さが付く', async () => {
    const { server, a } = people();
    const size = (heightMm: number) => ({ heightMm, widthMm: null, depthMm: null });
    const work = await a.create({
      sourceKind: 'mascot',
      size: size(92),
      target: { size: size(80), yarns: [] },
    });
    const list = async () =>
      workListSchema
        .parse(await (await a.send('GET')).json())
        .works.find(({ id }) => id === work.id);
    await a.create();
    expect(await list()).toMatchObject({ cover: null, heightMm: 92, targetHeightMm: 80 });
    const first = await a.addPhoto(work);
    server.time += 1;
    const second = await a.addPhoto(work);
    expect(await list()).toMatchObject({ cover: first.id });
    await a.send('DELETE', path(work, first.id));
    expect(await list()).toMatchObject({ cover: second.id });
  });

  it('方向とメモを直せる', async () => {
    const { a } = people();
    const work = await a.create();
    const { id } = await a.addPhoto(work);
    const details = { view: 'top', note: '定規と一緒に' };
    const response = await a.send('PATCH', path(work, id), details);
    expect(await response.json()).toEqual({ id, ...details });
    expect(await photosOf(a, work)).toEqual([{ id, ...details }]);
    for (const wrong of [
      { view: 'top' },
      { ...details, view: 'x' },
      { ...details, note: 'a\nb' },
    ]) {
      const refused = await a.send('PATCH', path(work, id), wrong);
      expect(await outcome(refused)).toEqual([400, 'invalid_request']);
    }
  });

  it('外すと、一覧・配信・R2 から消えて、合計が戻る', async () => {
    const { a } = people();
    const work = await a.create();
    const { id } = await a.addPhoto(work, { content: jpeg(300) });
    const kept = await a.addPhoto(work, { content: jpeg(200) });
    expect((await a.send('DELETE', path(work, id))).status).toBe(204);
    expect(await photosOf(a, work)).toEqual([kept]);
    expect(await outcome(await a.send('GET', path(work, id)))).toEqual(NOT_FOUND);
    expect(await outcome(await a.send('DELETE', path(work, id)))).toEqual(NOT_FOUND);
    expect(await storage()).toEqual({ counted: 200, actual: 200 });
  });

  it('作品を消すと、写真も R2 から消える。ほかの作品の写真は残る', async () => {
    const { a } = people();
    const [work, other] = [await a.create(), await a.create()];
    for (let i = 0; i < PHOTO_LIMITS.perWork; i++) await a.addPhoto(work);
    await a.addPhoto(other, { content: jpeg(50) });
    expect((await a.send('DELETE', `/${work.id}`)).status).toBe(204);
    expect(await storage()).toEqual({ counted: 50, actual: 50 });
    expect(await count('photos')).toBe(1);
  });

  it('同じ写真を読み直すと、中身を送らない。見えなくなった後は 404', async () => {
    const { a, b } = people();
    const work = await a.create();
    await a.share(work);
    const { id } = await a.addPhoto(work);
    const first = await b.send('GET', path(work, id));
    expect(first.headers.get('cache-control')).toBe('private, no-cache');
    const again = { 'If-None-Match': first.headers.get('etag') ?? '' };
    const unchanged = await b.send('GET', path(work, id), undefined, again);
    expect([unchanged.status, await unchanged.text()]).toEqual([304, '']);
    await a.send('PUT', `/${work.id}/visibility`, { visibility: 'private' });
    const hidden = await b.send('GET', path(work, id), undefined, again);
    expect(await outcome(hidden)).toEqual(NOT_FOUND);
    expect(hidden.headers.get('cache-control')).toBe('no-store');
  });
});

describe('受け付ける中身', () => {
  it('先頭が JPEG でないものを断る', async () => {
    const { a } = people();
    const work = await a.create();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    for (const content of [new Uint8Array(), new Uint8Array([0xff, 0xd8]), png, svg]) {
      const response = await a.upload(work, { content });
      expect(await outcome(response)).toEqual([400, 'invalid_photo']);
    }
    expect(await storage()).toEqual({ counted: 0, actual: 0 });
  });

  it('2 MB ちょうどは通し、1 バイトでも超えると断る。長さを書かずに送っても同じ', async () => {
    const { server, a } = people();
    const work = await a.create();
    expect((await a.upload(work, { content: jpeg(PHOTO_LIMITS.bytes) })).status).toBe(200);
    const big = jpeg(PHOTO_LIMITS.bytes + 1);
    const tooLarge = [413, 'payload_too_large'];
    expect(await outcome(await a.upload(work, { content: big }))).toEqual(tooLarge);
    const streamed = await server.fetch(
      `/api/works/${work.id}/photos/${crypto.randomUUID()}?view=front`,
      {
        method: 'PUT',
        headers: {
          'Cf-Access-Jwt-Assertion': await server.token(),
          Origin: ORIGIN,
          'Content-Type': 'image/jpeg',
        },
        body: new Blob([big]).stream(),
      },
    );
    expect(await outcome(streamed)).toEqual(tooLarge);
    expect(await count('photos')).toBe(1);
  });

  it('ID・方向・種類・Origin が違えば断る', async () => {
    const { a } = people();
    const work = await a.create();
    const send = (id: string, view: string, headers = {}) =>
      a.send('PUT', `${path(work, id)}?view=${view}`, jpeg(), {
        'Content-Type': 'image/jpeg',
        ...headers,
      });
    const id = crypto.randomUUID();
    expect(await outcome(await send('x', 'front'))).toEqual([400, 'invalid_request']);
    expect(await outcome(await send(id, 'x'))).toEqual([400, 'invalid_request']);
    expect(await outcome(await send(id, 'front', { 'Content-Type': 'image/png' }))).toEqual([
      415,
      'unsupported_media_type',
    ]);
    const evil = await send(id, 'front', { Origin: 'https://evil.example.com' });
    expect(await outcome(evil)).toEqual([403, 'forbidden']);
    // 写真のほかの API は、JPEG も大きな本文も受け付けない
    const json = await a.send('PUT', `/${work.id}`, jpeg(), { 'Content-Type': 'image/jpeg' });
    expect(await outcome(json)).toEqual([415, 'unsupported_media_type']);
    expect(await count('photos')).toBe(0);
  });
});

describe('権限', () => {
  const actions: [string, (person: Person, work: Work, id: string) => Promise<Response>][] = [
    ['見る', (person, work, id) => person.send('GET', path(work, id))],
    ['足す', (person, work) => person.upload(work)],
    ['同じ ID で送る', (person, work, id) => person.upload(work, { id })],
    ['直す', (person, work, id) => person.send('PATCH', path(work, id), { view: 'top', note: '' })],
    ['外す', (person, work, id) => person.send('DELETE', path(work, id))],
  ];

  it.each(actions)('見えない作品の写真を%sと、404', async (_name, act) => {
    const { a, b } = people();
    const work = await a.create();
    const photo = await a.addPhoto(work);
    expect(await outcome(await act(b, work, photo.id))).toEqual(NOT_FOUND);
    expect(await photosOf(a, work)).toEqual([photo]);
    // 自分の作品の下に付け替えても、読めない
    const own = await b.create();
    expect(await outcome(await b.send('GET', path(own, photo.id)))).toEqual(NOT_FOUND);
    expect(await storage()).toEqual({ counted: 100, actual: 100 });
  });

  it('「全員」の作品の写真は、ほかの人も見て、足して、直して、外せる', async () => {
    const { a, b } = people();
    const work = await a.create();
    await a.share(work);
    const { id } = await a.addPhoto(work);
    expect((await b.send('GET', path(work, id))).status).toBe(200);
    const added = await b.addPhoto(work, { view: 'side' });
    const details = { view: 'back', note: '' };
    expect((await b.send('PATCH', path(work, id), details)).status).toBe(200);
    expect((await b.send('DELETE', path(work, id))).status).toBe(204);
    expect(await photosOf(a, work)).toEqual([added]);
  });

  it('作品を直しても、写真は残る', async () => {
    const { a } = people();
    const work = await a.create();
    const photo = await a.addPhoto(work);
    const response = await a.send('PUT', `/${work.id}`, edit(work, { name: 'x' }));
    expect(await response.json()).toMatchObject({ name: 'x', photos: [photo] });
  });
});

describe('上限', () => {
  it('1 作品 12 枚まで。同時に送っても超えない。1 枚外せば、また足せる', async () => {
    const { a } = people();
    const [work, other] = [await a.create(), await a.create()];
    const responses = await Promise.all(
      Array.from({ length: PHOTO_LIMITS.perWork + 4 }, () => a.upload(work)),
    );
    const refused = responses.filter(({ status }) => status !== 200);
    expect(await Promise.all(refused.map(outcome))).toEqual(
      Array.from({ length: 4 }, () => [409, 'too_many_photos']),
    );
    const photos = await photosOf(a, work);
    expect(photos).toHaveLength(PHOTO_LIMITS.perWork);
    expect(await storage()).toEqual({ counted: 1200, actual: 1200 });
    expect((await a.upload(other)).status).toBe(200);
    await a.send('DELETE', path(work, photos[0]?.id ?? ''));
    expect((await a.upload(work)).status).toBe(200);
  });

  it('アプリ全体の合計を、作品をまたいで同時に送っても超えない', async () => {
    const { a, b } = people({ PHOTO_STORAGE_LIMIT: '1000' });
    const works = await Promise.all([a.create(), a.create()]);
    const theirs = await b.create();
    const responses = await Promise.all([
      ...works.flatMap((work) => [1, 2, 3].map(() => a.upload(work, { content: jpeg(300) }))),
      b.upload(theirs, { content: jpeg(300) }),
    ]);
    const stored = responses.filter(({ status }) => status === 200);
    expect(stored).toHaveLength(3);
    for (const response of responses.filter((one) => !stored.includes(one))) {
      expect(await outcome(response)).toEqual([409, 'storage_full']);
    }
    expect(await storage()).toEqual({ counted: 900, actual: 900 });
    // ちょうどまでは入る
    expect((await b.upload(theirs, { content: jpeg(100) })).status).toBe(200);
    expect(await outcome(await b.upload(theirs, { content: jpeg(4) }))).toEqual([
      409,
      'storage_full',
    ]);
  });

  it.each(['', 'x', '0'])('合計の上限が %j なら、何も書かせない', async (PHOTO_STORAGE_LIMIT) => {
    const { a } = people({ PHOTO_STORAGE_LIMIT });
    const response = await a.upload(await a.create());
    expect(await outcome(response)).toEqual([409, 'storage_full']);
    expect(await storage()).toEqual({ counted: 0, actual: 0 });
  });
});

describe('失敗と送り直し', () => {
  it('同じ ID を送り直しても 1 枚のまま。中身も置き換わらない', async () => {
    const { a } = people();
    const work = await a.create();
    const photo = await a.addPhoto(work);
    const again = await a.upload(work, { id: photo.id, view: 'side', content: jpeg(900) });
    expect(await again.json()).toEqual(photo);
    expect(await photosOf(a, work)).toEqual([photo]);
    expect(await storage()).toEqual({ counted: 100, actual: 100 });
  });

  it('R2 に書けなければ、写真を残さず合計を戻す。書けていたのに失敗と返ったときも同じ', async () => {
    const { a } = people();
    const work = await a.create();
    const lost = replaced(env.PHOTOS, 'put', async (...values) => {
      await env.PHOTOS.put(...(values as [string, ArrayBuffer]));
      throw new Error('lost');
    });
    for (const PHOTOS of [broken(env.PHOTOS, 'put'), lost]) {
      const failing = people({ PHOTOS }).a;
      expect(await outcome(await failing.upload(work))).toEqual([500, 'internal_error']);
      expect(await storage()).toEqual({ counted: 0, actual: 0 });
      expect(await count('photos')).toBe(0);
    }
  });

  it('途中で止まった写真は、見せずに合計に入れておき、時間が過ぎてから片付ける', async () => {
    const { server, a } = people();
    const work = await a.create();
    // R2 に書いた後、書き終えた印を付ける前に止まる
    const id = crypto.randomUUID();
    let written = () => {};
    const reached = new Promise<void>((resolve) => (written = resolve));
    const PHOTOS = replaced(env.PHOTOS, 'put', async (...values) => {
      await env.PHOTOS.put(...(values as [string, ArrayBuffer]));
      written();
      return new Promise(() => {});
    });
    void people({ PHOTOS }).a.upload(work, { id });
    await reached;
    expect(await photosOf(a, work)).toEqual([]);
    expect(await outcome(await a.send('GET', path(work, id)))).toEqual(NOT_FOUND);
    expect(await outcome(await a.upload(work, { id }))).toEqual([409, 'conflict']);
    await a.addPhoto(work, { content: jpeg(50) });
    expect(await storage()).toEqual({ counted: 150, actual: 150 });

    server.time += 10 * 60 * 1000;
    await a.addPhoto(work, { content: jpeg(50) });
    expect(await storage()).toEqual({ counted: 100, actual: 100 });
  });

  it('R2 から消せなくても写真は見えなくなり、合計は減らさず、後で片付ける', async () => {
    const { a } = people();
    const [work, other] = [await a.create(), await a.create()];
    const { id } = await a.addPhoto(work);
    await a.addPhoto(other);
    const failing = people({ PHOTOS: broken(env.PHOTOS, 'delete') }).a;
    expect((await failing.send('DELETE', path(work, id))).status).toBe(204);
    expect((await failing.send('DELETE', `/${other.id}`)).status).toBe(204);
    expect(await photosOf(a, work)).toEqual([]);
    expect(await storage()).toEqual({ counted: 200, actual: 200 });
    // 次に写真を足すときに、残りも消える
    await a.addPhoto(work, { content: jpeg(50) });
    expect(await storage()).toEqual({ counted: 50, actual: 50 });
  });

  it('送っている間に作品が消えたら、写真も残さない', async () => {
    const { a } = people();
    const work = await a.create();
    const PHOTOS = replaced(env.PHOTOS, 'put', async (...values) => {
      await a.send('DELETE', `/${work.id}`);
      return env.PHOTOS.put(...(values as [string, ArrayBuffer]));
    });
    expect(await outcome(await people({ PHOTOS }).a.upload(work))).toEqual(NOT_FOUND);
    expect(await storage()).toEqual({ counted: 0, actual: 0 });
    expect(await count('photos')).toBe(0);
  });
});
