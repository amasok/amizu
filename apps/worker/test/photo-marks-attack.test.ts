// 写真の印を壊しにいく: 悪意のある本文、割り込み、極端な値、MCP の 2 つの答え方
import { MARK_KINDS, type Photo, photoMarksSchema, type Work, workSchema } from '@amizu/contract';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { storesFor } from '../src/app/signed-in.ts';
import { addUser } from '../src/auth/users.ts';
import { answerDirectly } from '../src/mcp/direct.ts';
import { describeMarks } from '../src/mcp/photo-marks.ts';
import type { ToolContext } from '../src/mcp/tool.ts';
import { createServer } from '../src/mcp/tools.ts';
import { replaced } from './support/bucket.ts';
import { gated } from './support/gated.ts';
import { jpeg, ORIGIN, outcome, type Person, Server, storage } from './support/server.ts';

const NOT_FOUND = [404, 'not_found'];
const INVALID = [400, 'invalid_request'];
const at = (x: number, y: number) => ({ x, y });
const pathOf = (work: Work, { id }: Pick<Photo, 'id'>) => `/${work.id}/photos/${id}`;
const mark = (person: Person, work: Work, photo: Pick<Photo, 'id'>, changes: unknown) =>
  person.send('PATCH', `${pathOf(work, photo)}/marks`, changes);
const photosOf = async (person: Person, work: Work) =>
  workSchema.parse(await (await person.send('GET', `/${work.id}`)).json()).photos;

let server: Server;
let a: Person;
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  server = new Server({ PHOTO_URL_KEY: 'example-key-for-tests-0123456789abcdef' });
  a = server.person('a@example.com');
});

describe('悪意のある本文', () => {
  it.each([
    ['無限大', '{"top":{"x":1e999,"y":0}}'],
    ['負の無限大', '{"top":{"x":0,"y":-1e999}}'],
    ['NaN', '{"top":{"x":NaN,"y":0}}'],
    ['文字の数', '{"top":{"x":"0.5","y":0.5}}'],
    ['真偽', '{"top":{"x":true,"y":0.5}}'],
    ['__proto__ だけ', '{"__proto__":{"x":0,"y":0}}'],
    ['constructor', '{"constructor":null}'],
    ['JSON のパスのような名前', '{"$.size":null}'],
    ['size を消す', '{"size":null}'],
    ['印に混ぜた、画素数を消す指示', '{"top":{"x":0,"y":0},"size":null}'],
    ['片方の位置だけ', '{"top":{"x":0.5}}'],
    ['壊れた JSON', '{"top":'],
    ['文字列', '"top"'],
  ])('%s は断り、何も書かない', async (_name, body) => {
    const work = await a.create();
    const photo = await a.addPhoto(work);
    expect(await outcome(await mark(a, work, photo, body))).toEqual(INVALID);
    expect((await photosOf(a, work))[0]?.marks).toEqual({});
  });

  it('__proto__ を混ぜても、保存する印と画素数は汚れない。-0 と極小の値は 0 になる', async () => {
    const work = await a.create();
    const photo = await a.addPhoto(work);
    await mark(a, work, photo, '{"__proto__":{"size":null},"top":{"x":-0,"y":5e-324}}');
    const row = await env.DB.prepare('SELECT marks FROM photos').first<string>('marks');
    expect([{ size: { width: 1, height: 1 }, top: at(0, 0) }, {}]).toContainEqual(
      JSON.parse(row ?? '') as object,
    );
  });

  it('ログインしていない要求と、別のサイトからの要求は書けない', async () => {
    const work = await a.create();
    const photo = await a.addPhoto(work);
    const changes = { top: at(0.5, 0.5) };
    const anonymous = await server.fetch(`/api/works${pathOf(work, photo)}/marks`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify(changes),
    });
    expect(anonymous.status).toBe(401);
    const foreign = await a.send('PATCH', `${pathOf(work, photo)}/marks`, changes, {
      Origin: 'https://evil.example.com',
    });
    expect(foreign.status).toBe(403);
    expect((await photosOf(a, work))[0]?.marks).toEqual({});
  });
});

describe('割り込みと同時の実行', () => {
  const changes = { top: at(0.5, 0.5) };

  it('送っている途中の写真には付けられず、送り終わると印なしで出る', async () => {
    const work = await a.create();
    const reached = Promise.withResolvers<undefined>();
    const opened = Promise.withResolvers<undefined>();
    const slow = new Server({
      PHOTOS: replaced(env.PHOTOS, 'put', async (...values) => {
        reached.resolve(undefined);
        await opened.promise;
        return env.PHOTOS.put(...values);
      }),
    }).person('a@example.com');
    const id = crypto.randomUUID();
    const upload = slow.upload(work, { id });
    await reached.promise;
    expect(await outcome(await mark(a, work, { id }, changes))).toEqual(NOT_FOUND);
    opened.resolve(undefined);
    expect((await upload).status).toBeLessThan(300);
    expect((await photosOf(a, work))[0]?.marks).toEqual({});
  });

  it.each<[string, (work: Work, photo: Photo) => Promise<Response>]>([
    ['写真を外す', (work, photo) => a.send('DELETE', pathOf(work, photo))],
    ['作品を消す', (work) => a.send('DELETE', `/${work.id}`)],
    ['公開をやめる', (work) => a.send('PUT', `/${work.id}/visibility`, { visibility: 'private' })],
  ])('書く直前に%s と、404 で何も書かない', async (_name, interrupt) => {
    const work = await a.create();
    await a.share(work);
    const photo = await a.addPhoto(work);
    const gate = gated(env.DB, /update "photos" set "marks"/i);
    const slow = new Server({ DB: gate.DB }).person('b@example.com');
    const marking = mark(slow, work, photo, changes);
    await gate.reached;
    expect((await interrupt(work, photo)).status).toBeLessThan(300);
    gate.open();
    expect(await outcome(await marking)).toEqual(NOT_FOUND);
    const row = await env.DB.prepare('SELECT marks FROM photos').first<string>('marks');
    expect(row ?? '{}').toBe('{}');
    const { counted, actual } = await storage();
    expect(counted).toBe(actual);
  });

  it('7 種類を同時に付けて、方向も直して、別の写真を足して外しても、どれも欠けない', async () => {
    const work = await a.create();
    const photo = await a.addPhoto(work);
    const other = await a.addPhoto(work);
    const added = crypto.randomUUID();
    const responses = await Promise.all([
      ...MARK_KINDS.map((kind, index) => mark(a, work, photo, { [kind]: at(index / 10, 0.5) })),
      a.send('PATCH', pathOf(work, photo), { view: 'side', note: 'よこ' }),
      a.upload(work, { id: added }),
      a.send('DELETE', pathOf(work, other)),
      mark(a, work, other, changes),
    ]);
    for (const response of responses.slice(0, -1)) expect(response.status).toBeLessThan(300);
    expect([200, 404]).toContain(responses.at(-1)?.status);
    const photos = await photosOf(a, work);
    expect(photos.map(({ id }) => id).toSorted()).toEqual([photo.id, added].toSorted());
    const found = photos.find(({ id }) => id === photo.id);
    expect(found).toMatchObject({ view: 'side', note: 'よこ' });
    for (const [index, kind] of MARK_KINDS.entries()) {
      expect(found?.marks[kind]).toEqual(at(index / 10, 0.5));
    }
  });
});

describe('比率の極端な値', () => {
  const none = { heightMm: null, widthMm: null, depthMm: null };
  const values = [0, 0.0001, 0.5, 0.9999, 1];
  const points = values.flatMap((x) => values.map((y) => at(x, y)));
  const sizes = [
    { width: 1, height: 1 },
    { width: 1, height: 2048 },
    { width: 2048, height: 1 },
    { width: 65_535, height: 65_535 },
  ];

  it('どの組み合わせでも、NaN や Infinity は出ない', () => {
    const work = { size: { ...none, heightMm: 3000 }, target: null };
    let shown = 0;
    for (const size of sizes) {
      for (const top of points) {
        for (const [index, bottom] of points.entries()) {
          const other = points[(index * 7 + 3) % points.length] ?? top;
          const marks = photoMarksSchema.parse({
            size,
            top,
            bottom,
            left: top,
            right: other,
            leftEye: bottom,
            rightEye: other,
            neck: other,
          });
          const found = describeMarks({ view: 'front', marks }, work);
          const numbers = [
            ...Object.values(found?.ratiosToHeight ?? {}),
            ...Object.values(found?.mm ?? {}).filter((value) => typeof value === 'number'),
            found?.eyeGapToWidth ?? 0,
          ];
          shown += numbers.length;
          expect(numbers.every((value) => Number.isFinite(value))).toBe(true);
        }
      }
    }
    expect(shown).toBeGreaterThan(0);
  });
});

describe('MCP の 2 つの答え方', () => {
  async function both(body: Record<string, unknown>, email = 'a@example.com') {
    const userId = await addUser(env.DB, email, server.time);
    const now = () => server.time;
    const context: ToolContext = {
      ...storesFor(server.env, { userId, tokenId: 't', tokenName: 'x' }, now),
      version: '1.2.3',
      scope: 'read',
      signing: { key: 'example-key-for-tests-0123456789abcdef', origin: ORIGIN },
      canList: () => Promise.resolve(true),
      now,
    };
    const request = new Request(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(body),
    });
    const direct = await answerDirectly(request.headers, body, context, () => context);
    const handler = createMcpHandler(() => createServer(context), { maxSubscriptions: 0 });
    const sdk = await handler.fetch(request, { parsedBody: body });
    return { sdk: await sdk.text(), direct: await direct?.text() };
  }
  const use = (name: string, args: object) => ({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });

  it('印のある写真でも同じ答え。公開していない作品の印は、ほかの人に出さない', async () => {
    const work = await a.create({ size: { heightMm: 80, widthMm: null, depthMm: null } });
    const content = jpeg();
    content.set([0, 200, 0, 100], 7);
    const photo = await a.addPhoto(work, { content });
    await mark(a, work, photo, {
      top: at(0.5, 0.1),
      bottom: at(0.5, 0.9),
      leftEye: at(0.3, 0.4),
      rightEye: at(0.7, 0.4),
    });
    const bodies = [
      use('get_work', { id: work.id }),
      use('get_photo', { workId: work.id, photoId: photo.id }),
    ];
    for (const body of bodies) {
      const { sdk, direct } = await both(body);
      expect(direct).toBe(sdk);
      expect(sdk).toContain('eyesFromBottom');
      const stranger = await both(body, 'b@example.com');
      expect(stranger.direct).toBe(stranger.sdk);
      expect(stranger.sdk).not.toContain('marks');
    }
  });
});
