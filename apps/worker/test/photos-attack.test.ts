import { PHOTO_LIMITS, type Work, workListSchema, workSchema } from '@amizu/contract';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signPhotoUrl } from '../src/photos/signed-url.ts';
import { broken, replaced } from './support/bucket.ts';
import { count, jpeg, ORIGIN, outcome, type Person, Server, storage } from './support/server.ts';

const NOT_FOUND = [404, 'not_found'];
const FORBIDDEN = [403, 'forbidden'];
const KEY = 'example-key-for-tests-0123456789abcdef';
const EXPIRED = 10 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const path = (work: Work, id: string) => `/${work.id}/photos/${id}`;
const photosOf = async (person: Person, work: Work) =>
  workSchema.parse(await (await person.send('GET', `/${work.id}`)).json()).photos;
const put = (values: unknown[]) => env.PHOTOS.put(...(values as [string, ArrayBuffer]));

/** `query` で始まる文を実行する直前に、1 回だけほかの要求を割り込ませる D1 */
function interrupting(query: string, other: () => Promise<unknown>) {
  let pending = true;
  const wrap = (statement: D1PreparedStatement, matches: boolean): D1PreparedStatement => {
    const before = async () => {
      if (!matches || !pending) return;
      pending = false;
      await other();
    };
    return {
      bind: (...values: unknown[]) => wrap(statement.bind(...values), matches),
      all: async () => (await before(), statement.all()),
      run: async () => (await before(), statement.run()),
      raw: async () => (await before(), statement.raw()),
    } as unknown as D1PreparedStatement;
  };
  const DB = {
    prepare: (text: string) => wrap(env.DB.prepare(text), text.trim().startsWith(query)),
  } as unknown as D1Database;
  return { DB, done: () => !pending };
}

/** 「全員」の作品と、作った人 (a) とほかの人 (b)。`at` は同じ時刻で動く別の設定のサーバー */
async function shared(settings: Partial<Env> = {}) {
  const server = new Server(settings);
  const a = server.person('a@example.com');
  const b = server.person('b@example.com');
  const work = await a.create();
  await a.share(work);
  const at = (other: Partial<Env>, email = 'b@example.com') => {
    const made = new Server({ ...settings, ...other });
    made.time = server.time;
    return made.person(email);
  };
  return { server, a, b, work, at };
}

type Shared = Awaited<ReturnType<typeof shared>>;
const remove = ({ a, work }: Shared) => a.send('DELETE', `/${work.id}`);
const hide = ({ a, work }: Shared) =>
  a.send('PUT', `/${work.id}/visibility`, { visibility: 'private' });

describe('送っている間の割り込み', () => {
  it.each([
    ['行を作る直前に、作品が消えた', 'INSERT INTO photos', remove],
    ['行を作る直前に、「自分だけ」に戻った', 'INSERT INTO photos', hide],
    ['印を付ける直前に、作品が消えた', 'update "photos" set "discard_after"', remove],
    ['印を付ける直前に、「自分だけ」に戻った', 'update "photos" set "discard_after"', hide],
  ])('%sら、404 にして何も残さない', async (_name, query, act) => {
    const context = await shared();
    const d1 = interrupting(query, () => act(context));
    const response = await context.at({ DB: d1.DB }).upload(context.work);
    expect(d1.done()).toBe(true);
    expect(await outcome(response)).toEqual(NOT_FOUND);
    expect(await storage()).toEqual({ counted: 0, actual: 0 });
    expect(await count('photos')).toBe(0);
  });

  it('見えなくなって R2 からも消せなければ、数えたまま残し、時間が過ぎてから片付ける', async () => {
    const context = await shared();
    const { server, a, work, at } = context;
    const PHOTOS = replaced(
      broken(env.PHOTOS, 'delete'),
      'put',
      async (...values) => (await hide(context), put(values)),
    );
    expect((await at({ PHOTOS }).upload(work)).status).toBe(500);
    expect(await storage()).toEqual({ counted: 100, actual: 100 });
    expect(await photosOf(a, work)).toEqual([]);
    server.time += EXPIRED;
    await a.addPhoto(work, { content: jpeg(50) });
    expect(await storage()).toEqual({ counted: 50, actual: 50 });
  });

  it.each(['R2 に書く前', 'R2 に書いた後'])(
    '10 分を過ぎ、%sにほかの要求が片付けたら、足さずに R2 からも消す',
    async (timing) => {
      const { server, a, b, work, at } = await shared();
      const cleaner = () => {
        server.time += EXPIRED;
        return b.addPhoto(work, { content: jpeg(50) });
      };
      const PHOTOS = replaced(env.PHOTOS, 'put', async (...values) => {
        if (timing === 'R2 に書く前') await cleaner();
        const written = await put(values);
        if (timing === 'R2 に書いた後') await cleaner();
        return written;
      });
      expect(await outcome(await at({ PHOTOS }, 'a@example.com').upload(work))).toEqual(NOT_FOUND);
      expect(await photosOf(a, work)).toHaveLength(1);
      expect(await storage()).toEqual({ counted: 50, actual: 50 });
    },
  );

  it('同じ ID を同時に送っても、1 枚だけ足し、数も中身も 1 枚分', async () => {
    const { a, work } = await shared();
    const id = crypto.randomUUID();
    const responses = await Promise.all([1, 2, 3, 4, 5].map(() => a.upload(work, { id })));
    for (const response of responses) expect([200, 409]).toContain(response.status);
    expect(await photosOf(a, work)).toHaveLength(1);
    expect(await storage()).toEqual({ counted: 100, actual: 100 });
  });

  it('外す直前に作品が消えても、二重に数を戻さない', async () => {
    const context = await shared();
    const { a, work, at } = context;
    const { id } = await a.addPhoto(work);
    const other = await a.create();
    await a.addPhoto(other, { content: jpeg(70) });
    const d1 = interrupting('update "photos" set "discard_after"', () => remove(context));
    const response = await at({ DB: d1.DB }).send('DELETE', path(work, id));
    expect(d1.done()).toBe(true);
    expect(await outcome(response)).toEqual(NOT_FOUND);
    expect(await storage()).toEqual({ counted: 70, actual: 70 });
  });
});

it('片付けの途中で同じ ID が作り直されて外されても、新しい行を消さない', async () => {
  const { server, a, work, at } = await shared();
  const { id } = await a.addPhoto(work);
  const down = { PHOTOS: broken(env.PHOTOS, 'delete') };
  await at(down).send('DELETE', path(work, id));
  const d1 = interrupting('delete from "photos"', async () => {
    server.time += 1;
    // ほかの要求が片付けてから、同じ ID で足し直し、R2 からは消せずに外す
    expect((await a.upload(work)).status).toBe(200);
    expect((await a.upload(work, { id })).status).toBe(200);
    await at(down).send('DELETE', path(work, id));
  });
  await at({ DB: d1.DB }).upload(work);
  expect(d1.done()).toBe(true);
  expect(await storage()).toEqual({ counted: 300, actual: 300 });
});

/** 消してよくなった写真を `n` 枚作る */
async function dueRows(a: Person, n: number) {
  const works: Work[] = [];
  for (let i = 0; i < n; i++) {
    if (i % PHOTO_LIMITS.perWork === 0) works.push(await a.create());
    await a.addPhoto(works.at(-1) as Work);
  }
  await env.DB.prepare('UPDATE photos SET discard_after = 0').run();
}

describe('片付け', () => {
  it('1 回で 20 枚まで。残りは次の回に消える', async () => {
    const a = new Server().person('a@example.com');
    await dueRows(a, 25);
    const work = await a.create();
    await a.addPhoto(work);
    expect(await count('photos')).toBe(6);
    expect(await storage()).toEqual({ counted: 600, actual: 600 });
    await a.addPhoto(work);
    expect(await count('photos')).toBe(2);
    expect(await storage()).toEqual({ counted: 200, actual: 200 });
  });

  it('2 つ同時に走っても、数を二重に戻さない', async () => {
    const a = new Server().person('a@example.com');
    await dueRows(a, 25);
    const work = await a.create();
    await Promise.all([a.addPhoto(work), a.addPhoto(work)]);
    await a.addPhoto(work);
    expect(await count('photos')).toBe(3);
    expect(await storage()).toEqual({ counted: 300, actual: 300 });
  });

  it('1 日の上限で片付けられなければ、行と数を残し、次の日に片付ける', async () => {
    const server = new Server();
    const a = server.person('a@example.com');
    const work = await a.create();
    const { id } = await a.addPhoto(work);
    const used = await env.DB.prepare('SELECT rows_written FROM daily_usage').first<number>(
      'rows_written',
    );
    // 印を付ける 3 行だけが入る
    Object.assign(server.env, { DAILY_ROW_LIMIT: String((used ?? 0) + 3) });
    expect((await a.send('DELETE', path(work, id))).status).toBe(204);
    expect(await photosOf(a, work)).toEqual([]);
    expect(await count('photos')).toBe(1);
    expect(await storage()).toEqual({ counted: 100, actual: 100 });
    server.time += DAY;
    Object.assign(server.env, { DAILY_ROW_LIMIT: '2400' });
    await a.addPhoto(work, { content: jpeg(50) });
    expect(await storage()).toEqual({ counted: 50, actual: 50 });
  });
});

describe('署名付き URL の細工', () => {
  async function signed() {
    const server = new Server({ PHOTO_URL_KEY: KEY });
    const a = server.person('a@example.com');
    const work = await a.create();
    const { id } = await a.addPhoto(work, { content: jpeg(200, 5) });
    const url = new URL(
      (await signPhotoUrl({ key: KEY, origin: ORIGIN }, work.id, id, server.time)) ?? '',
    );
    const open = (target: string, method = 'GET') => server.fetch(target, { method });
    return { server, a, work, id, url, open };
  }

  it('大文字の ID・署名と、符号化した区切りを断る', async () => {
    const { work, id, url, open } = await signed();
    const signature = url.searchParams.get('signature') ?? '';
    const expires = url.searchParams.get('expires') ?? '';
    for (const target of [
      `/photos/${work.id.toUpperCase()}/${id}${url.search}`,
      `/photos/${work.id}/${id.toUpperCase()}${url.search}`,
      `${url.pathname}?expires=${expires}&signature=${signature.toUpperCase()}`,
      `/photos/${work.id}/${id}%0A${url.search}`,
      `/photos/${work.id}/${id}%00${url.search}`,
      `/photos/${work.id}%2F${id}/${id}${url.search}`,
      `${url.pathname}?expires=%20${expires}&signature=${signature}`,
      `${url.pathname}?expires=0${expires}&signature=${signature}`,
    ]) {
      expect(await outcome(await open(target)), target).toEqual(FORBIDDEN);
    }
  });

  it('余分なパスは 404', async () => {
    const { work, id, url, open } = await signed();
    for (const target of [
      `${url.pathname}/${url.search}`,
      `${url.pathname}/x${url.search}`,
      `/photos/x/${work.id}/${id}${url.search}`,
      `/photos//${work.id}/${id}${url.search}`,
      `/Photos/${work.id}/${id}${url.search}`,
    ]) {
      expect((await open(target)).status, target).toBe(404);
    }
  });

  it('同じ名前の引数が 2 つあれば初めの値だけを見るので、後ろに正しい値を足しても通らない', async () => {
    const { url, open } = await signed();
    const signature = url.searchParams.get('signature') ?? '';
    const expires = url.searchParams.get('expires') ?? '';
    for (const query of [
      `expires=${expires}&signature=${'0'.repeat(64)}&signature=${signature}`,
      `expires=1&expires=${expires}&signature=${signature}`,
    ]) {
      expect(await outcome(await open(`${url.pathname}?${query}`))).toEqual(FORBIDDEN);
    }
  });

  it('HEAD も署名を確かめ、中身は返さない', async () => {
    const { server, url, open } = await signed();
    const good = await open(`${url.pathname}${url.search}`, 'HEAD');
    expect([good.status, await good.text()]).toEqual([200, '']);
    expect((await open(url.pathname, 'HEAD')).status).toBe(403);
    server.time += 15 * 60 * 1000;
    expect((await open(`${url.pathname}${url.search}`, 'HEAD')).status).toBe(403);
  });
});

describe('本文のガードを、パスの書き方でくぐる', () => {
  const big = jpeg(PHOTO_LIMITS.bytes + 1);

  it.each([
    ['末尾の /', (w: string, p: string) => `${w}/photos/${p}/`],
    ['余分な段', (w: string, p: string) => `${w}/photos/${p}/x`],
    ['重ねた /', (w: string, p: string) => `${w}//photos/${p}`],
    ['符号化した /', (w: string, p: string) => `${w}/photos%2F${p}`],
    ['大文字', (w: string, p: string) => `${w}/PHOTOS/${p}`],
    ['作品の本文の経路', (w: string) => w],
  ])('%s では、2 MB を超える JPEG を受け取らない', async (_name, make) => {
    const a = new Server().person('a@example.com');
    const work = await a.create();
    const target = `/${make(work.id, crypto.randomUUID())}?view=front`;
    const response = await a.send('PUT', target, big, { 'Content-Type': 'image/jpeg' });
    expect([413, 415]).toContain(response.status);
    expect(await count('photos')).toBe(0);
  });

  it.each([
    ['%70hotos', (w: string, p: string) => `${w}/%70hotos/${p}`],
    ['ID の中の符号化', (w: string, p: string) => `${w}/photos/${p.replaceAll('-', '%2D')}`],
  ])('%s で写真の経路に届いても、大きさの上限は同じ', async (_name, make) => {
    const a = new Server().person('a@example.com');
    const work = await a.create();
    const target = `/${make(work.id, crypto.randomUUID())}?view=front`;
    const response = await a.send('PUT', target, big, { 'Content-Type': 'image/jpeg' });
    expect(await outcome(response)).toEqual([413, 'payload_too_large']);
  });

  it('写真の経路でも、PUT のほかは JSON の決まりを使う', async () => {
    const a = new Server().person('a@example.com');
    const work = await a.create();
    const { id } = await a.addPhoto(work);
    const type = { 'Content-Type': 'image/jpeg' };
    for (const method of ['PATCH', 'POST']) {
      const response = await a.send(method, path(work, id), jpeg(), type);
      expect(await outcome(response), method).toEqual([415, 'unsupported_media_type']);
    }
    const long = JSON.stringify({ view: 'front', note: 'a'.repeat(32 * 1024) });
    const response = await a.send('PATCH', path(work, id), long);
    expect(await outcome(response)).toEqual([413, 'payload_too_large']);
  });
});

describe('消した作品と同じ ID で作り直す', () => {
  it.each(['a@example.com', 'b@example.com'])(
    'R2 から消し残した写真は、%s が作り直しても見えず、枚数にも入らない',
    async (email) => {
      const settings = { PHOTO_URL_KEY: KEY, PHOTOS: broken(env.PHOTOS, 'delete') };
      const server = new Server(settings);
      const a = server.person('a@example.com');
      const work = await a.create();
      const { id } = await a.addPhoto(work);
      expect((await a.send('DELETE', `/${work.id}`)).status).toBe(204);

      const next = server.person(email);
      const again = await next.create({ id: work.id });
      expect(again.photos).toEqual([]);
      expect(await outcome(await next.send('GET', path(work, id)))).toEqual(NOT_FOUND);
      const url = new URL(
        (await signPhotoUrl({ key: KEY, origin: ORIGIN }, work.id, id, server.time)) ?? '',
      );
      expect(await outcome(await server.fetch(`${url.pathname}${url.search}`))).toEqual(NOT_FOUND);
      const list = workListSchema.parse(await (await next.send('GET')).json());
      expect(list.works.map(({ cover }) => cover)).toEqual([null]);
      expect(await outcome(await next.upload(work, { id }))).toEqual([409, 'conflict']);
      for (let i = 0; i < PHOTO_LIMITS.perWork; i++) await next.addPhoto(work);
      expect(await storage()).toEqual({ counted: 1300, actual: 1300 });
    },
  );
});
