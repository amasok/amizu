import { type Photo, photoSchema, type Work, workSchema } from '@amizu/contract';
import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { describeMarks } from '../src/mcp/photo-marks.ts';
import { jpegSize } from '../src/photos/clean-jpeg.ts';
import { broken } from './support/bucket.ts';
import { call, connect, tokenOf } from './support/mcp.ts';
import { jpeg, outcome, type Person, Server } from './support/server.ts';

const NOT_FOUND = [404, 'not_found'];
const INVALID = [400, 'invalid_request'];

/** 幅と高さを書き換えた、形だけの JPEG */
function sized(width: number, height: number) {
  const content = jpeg();
  content.set([height >> 8, height & 255, width >> 8, width & 255], 7);
  return content;
}
const at = (x: number, y: number) => ({ x, y });
const mark = (person: Person, work: Work, { id }: Pick<Photo, 'id'>, changes: unknown) =>
  person.send('PATCH', `/${work.id}/photos/${id}/marks`, changes);
const photoOf = async (person: Person, work: Work) =>
  workSchema.parse(await (await person.send('GET', `/${work.id}`)).json()).photos[0];

let server: Server;
let a: Person;
let b: Person;
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  server = new Server({ PHOTO_URL_KEY: 'example-key-for-tests-0123456789abcdef' });
  a = server.person('a@example.com');
  b = server.person('b@example.com');
});

describe('印の保存', () => {
  it('書いた種類だけを直し、null で消す。送り直しても同じ', async () => {
    const work = await a.create();
    const photo = await a.addPhoto(work, { content: sized(300, 400) });
    expect(photo.marks).toEqual({});
    const size = { width: 300, height: 400 };
    const first = { top: at(0.5, 0.1), left: at(0, 1) };
    for (let times = 0; times < 2; times++) {
      const response = await mark(a, work, photo, first);
      expect(photoSchema.parse(await response.json()).marks).toEqual({ ...first, size });
    }
    await mark(a, work, photo, { top: null, neck: at(0.123456, 0.5) });
    expect(await photoOf(a, work)).toEqual({
      ...photo,
      marks: { left: at(0, 1), neck: at(0.1235, 0.5), size },
    });
  });

  it('同時に別の種類を付けても、互いに消さない', async () => {
    const work = await a.create();
    await a.share(work);
    const photo = await a.addPhoto(work);
    await Promise.all([
      mark(a, work, photo, { top: at(0.5, 0) }),
      mark(b, work, photo, { bottom: at(0.5, 1) }),
    ]);
    expect((await photoOf(a, work))?.marks).toMatchObject({
      top: at(0.5, 0),
      bottom: at(0.5, 1),
    });
  });

  it('いちばん長い色の情報が付いた写真でも、画素数が分かる', async () => {
    const [head, body] = [sized(300, 400).subarray(0, 2), sized(300, 400).subarray(2)];
    const profile = new Uint8Array(2 + 65_535);
    profile.set([0xff, 0xe2, 0xff, 0xff, ...new TextEncoder().encode('ICC_PROFILE\0')]);
    const work = await a.create();
    const photo = await a.addPhoto(work, {
      content: new Uint8Array([...head, ...profile, ...body]),
    });
    await mark(a, work, photo, { top: at(0.5, 0.1) });
    expect((await photoOf(a, work))?.marks.size).toEqual({ width: 300, height: 400 });
  });

  it('印を知らない前の画面が方向とメモを直しても、写真を送り直しても、印は残る', async () => {
    const work = await a.create();
    const photo = await a.addPhoto(work);
    await mark(a, work, photo, { top: at(0.5, 0.1) });
    const details = { view: 'back', note: 'うしろ' };
    const changed = await a.send('PATCH', `/${work.id}/photos/${photo.id}`, details);
    expect(await changed.json()).toMatchObject({ ...details, marks: { top: at(0.5, 0.1) } });
    const again = await a.upload(work, { id: photo.id });
    expect(await again.json()).toMatchObject({ marks: { top: at(0.5, 0.1) } });
  });

  it.each([
    ['空', {}],
    ['知らない種類', { top: at(0.5, 0.5), tail: at(0.5, 0.5) }],
    ['画素数', { top: at(0.5, 0.5), size: { width: 1, height: 1 } }],
    ['自由な文字', { top: 'てっぺん' }],
    ['余分な欄', { top: { ...at(0.5, 0.5), note: 'x' } }],
    ['0 より小さい', { top: at(-0.01, 0.5) }],
    ['1 より大きい', { top: at(0.5, 1.01) }],
    ['数でない', { top: { x: null, y: 0.5 } }],
    ['配列', [at(0.5, 0.5)]],
    ['null', null],
  ])('%s は断る', async (_name, changes) => {
    const work = await a.create();
    const photo = await a.addPhoto(work);
    expect(await outcome(await mark(a, work, photo, changes))).toEqual(INVALID);
    expect((await photoOf(a, work))?.marks).toEqual({});
  });

  it('見えない作品、ほかの作品に付け替えた ID、外した写真では 404。「全員」なら付けられる', async () => {
    const [work, own] = [await a.create(), await b.create()];
    const photo = await a.addPhoto(work);
    const changes = { top: at(0.5, 0.5) };
    expect(await outcome(await mark(b, work, photo, changes))).toEqual(NOT_FOUND);
    expect(await outcome(await mark(b, own, photo, changes))).toEqual(NOT_FOUND);
    expect((await photoOf(a, work))?.marks).toEqual({});
    await a.share(work);
    expect((await mark(b, work, photo, changes)).status).toBe(200);
    await a.send('DELETE', `/${work.id}/photos/${photo.id}`);
    expect(await outcome(await mark(a, work, photo, changes))).toEqual(NOT_FOUND);
  });

  it('写真の大きさを読めなければ、印を書かずに失敗を返す。上限を超えても書かない', async () => {
    const work = await a.create();
    const photo = await a.addPhoto(work);
    const changes = { top: at(0.5, 0.5) };
    const failing = new Server({ PHOTOS: broken(env.PHOTOS, 'get') }).person('a@example.com');
    expect(await outcome(await mark(failing, work, photo, changes))).toEqual([
      500,
      'internal_error',
    ]);
    server.env.DAILY_ROW_LIMIT = '1';
    expect(await outcome(await mark(a, work, photo, changes))).toEqual([429, 'daily_limit']);
    expect((await photoOf(a, work))?.marks).toEqual({});
  });

  it('列を足す前からある写真は、印なしになる。前の版のサーバーも、そのまま写真を足せる', async () => {
    await reset();
    const old = env.MIGRATIONS.filter(({ name }) => name < '0009');
    expect(old).toHaveLength(env.MIGRATIONS.length - 1);
    await applyD1Migrations(env.DB, old);
    const add = (id: string) =>
      env.DB.prepare(
        `INSERT INTO photos (work_id, id, view, note, bytes, created_at, discard_after)
         VALUES ('w', ?, 'front', 'メモ', 10, 1, NULL)`,
      )
        .bind(id)
        .run();
    await add('before');
    await applyD1Migrations(env.DB, env.MIGRATIONS);
    await add('after');
    const { results } = await env.DB.prepare('SELECT id, note, marks FROM photos').all();
    expect(results).toEqual([
      { id: 'after', note: 'メモ', marks: '{}' },
      { id: 'before', note: 'メモ', marks: '{}' },
    ]);
  });
});

describe('JPEG の大きさ', () => {
  it('前に置かれた区切りを飛ばして読む。見つからなければ null', () => {
    const frame = sized(2048, 1536);
    expect(jpegSize(frame)).toEqual({ width: 2048, height: 1536 });
    const table = Uint8Array.fromHex('ffdb0005000102');
    const shifted = new Uint8Array([...frame.subarray(0, 2), ...table, ...frame.subarray(2)]);
    expect(jpegSize(shifted)).toEqual({ width: 2048, height: 1536 });
    expect(jpegSize(shifted.subarray(0, 12))).toBeNull();
    expect(jpegSize(new Uint8Array())).toBeNull();
    // 高さを後から書く形式 (DNL)
    expect(jpegSize(sized(100, 0))).toBeNull();
  });
});

describe('比率', () => {
  const size = { width: 1000, height: 2000 };
  const body = { size, top: at(0.5, 0.1), bottom: at(0.5, 0.6) };
  const points = {
    top: body.top,
    bottom: body.bottom,
    left: at(0.1, 0.48),
    right: at(0.9, 0.52),
    leftEye: at(0.4, 0.2),
    rightEye: at(0.6, 0.2),
    neck: at(0.5, 0.35),
  };
  const all = { size, ...points };
  const none = { heightMm: null, widthMm: null, depthMm: null };

  it('縦横の画素数を入れて計算し、記録された高さで mm にする', () => {
    const work = { size: { ...none, heightMm: 120 }, target: null };
    expect(describeMarks({ view: 'front', marks: all }, work)).toEqual({
      points,
      ratiosToHeight: {
        width: 0.8,
        widestFromBottom: 0.2,
        eyesFromBottom: 0.8,
        eyeGap: 0.2,
        neckFromBottom: 0.5,
      },
      eyeGapToWidth: 0.25,
      mm: {
        heightFrom: 'size',
        height: 120,
        width: 96,
        widestFromBottom: 24,
        eyesFromBottom: 96,
        eyeGap: 24,
        neckFromBottom: 60,
      },
      note: expect.stringContaining('斜めから撮った写真') as string,
    });
  });

  it('目標の高さがあれば、そちらで mm にする。高さがなければ mm は出さない', () => {
    const target = { size: { ...none, heightMm: 60 }, yarns: [] };
    const photo = { view: 'side', marks: all } as const;
    const work = { size: { ...none, heightMm: 120 }, target };
    expect(describeMarks(photo, work)?.mm).toMatchObject({ heightFrom: 'target', width: 48 });
    expect(describeMarks(photo, { size: none, target: null })).not.toHaveProperty('mm');
    expect(describeMarks(photo)).not.toHaveProperty('mm');
  });

  it('本体の外にある印からは、高さの比率を出さない', () => {
    const marks = { ...all, neck: at(0.5, 0.7), leftEye: at(0.4, 0), rightEye: at(0.6, 0) };
    const found = describeMarks({ view: 'front', marks });
    expect(Object.keys(found?.ratiosToHeight ?? {})).toEqual([
      'width',
      'widestFromBottom',
      'eyeGap',
    ]);
  });

  it('足りない印の比率は出さない。目は、片方だけでも高さが分かる', () => {
    expect(describeMarks({ view: 'front', marks: { size } })).toBeNull();
    expect(
      describeMarks({ view: 'front', marks: { ...body, leftEye: at(0.4, 0.2), left: at(0, 0) } })
        ?.ratiosToHeight,
    ).toEqual({ eyesFromBottom: 0.8 });
    const found = describeMarks({ view: 'front', marks: { ...all, top: undefined } });
    expect(found).not.toHaveProperty('ratiosToHeight');
    expect(found?.eyeGapToWidth).toBe(0.25);
  });

  it.each<[string, Parameters<typeof describeMarks>[0]]>([
    ['上と下が逆', { view: 'front', marks: { ...body, top: at(0.5, 0.9), neck: at(0.5, 0.7) } }],
    [
      '同じ所',
      { view: 'front', marks: { size, top: at(0.5, 0.5), bottom: at(0.5, 0.5), neck: at(0, 0) } },
    ],
    [
      '横倒し',
      { view: 'front', marks: { size, top: at(0, 0.5), bottom: at(1, 0.6), neck: at(0.5, 0.5) } },
    ],
    ['上からの写真', { view: 'top', marks: all }],
    ['画素数が分からない', { view: 'front', marks: { ...all, size: undefined } }],
  ])('%s なら、比率は出さずに、位置とわけを返す', (_name, photo) => {
    const found = describeMarks(photo);
    expect(found?.points).not.toEqual({});
    expect(found).not.toHaveProperty('ratiosToHeight');
    expect(found).not.toHaveProperty('eyeGapToWidth');
    expect(found?.note).toContain('比率は、');
  });
});

it('MCP の get_work と get_photo に、印と比率が入る。印がなければ、足すのは写真の画素数だけ', async () => {
  const work = await a.create({ size: { heightMm: 100, widthMm: null, depthMm: null } });
  const photo = await a.addPhoto(work, { content: sized(100, 200) });
  const client = await connect(server, (await tokenOf(server, 'a@example.com', 'read')).secret);
  const read = async () =>
    ((await call(client, 'get_work', { id: work.id })) as { photos: object[] }).photos[0];
  expect(await read()).not.toHaveProperty('marks');
  const get = () =>
    client.callTool({ name: 'get_photo', arguments: { workId: work.id, photoId: photo.id } });
  const [, plain] = (await get()).content as { text?: string }[];
  expect(JSON.parse(plain?.text ?? '')).toEqual({ size: { width: 100, height: 200 } });

  await mark(a, work, photo, {
    top: at(0.5, 0),
    bottom: at(0.5, 0.5),
    left: at(0.2, 0.3),
    right: at(0.8, 0.3),
  });
  expect(await read()).toMatchObject({
    marks: { ratiosToHeight: { width: 0.6 }, mm: { width: 60 } },
  });
  const { content } = (await get()) as { content: { type: string; text?: string }[] };
  expect(content.map(({ type }) => type)).toEqual(['image', 'text']);
  const { marks } = JSON.parse(content[1]?.text ?? '') as { marks: object };
  expect(marks).toMatchObject({ ratiosToHeight: { width: 0.6 } });
  expect(marks).not.toHaveProperty('mm');
});
