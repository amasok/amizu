import type { Work } from '@amizu/contract';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { signPhotoUrl } from '../src/photos/signed-url.ts';
import { jpeg, ORIGIN, outcome, type Person, Server } from './support/server.ts';

const PHOTO_URL_KEY = 'example-key-for-tests-0123456789abcdef';
const MINUTE = 60 * 1000;
const FORBIDDEN = [403, 'forbidden'];

let server: Server;
let a: Person;
let work: Work;
let photoId: string;

beforeEach(async () => {
  server = new Server({ PHOTO_URL_KEY });
  a = server.person('a@example.com');
  work = await a.create();
  photoId = (await a.addPhoto(work, { content: jpeg(200, 5) })).id;
});

const sign = async (key = PHOTO_URL_KEY, now = server.time) =>
  new URL((await signPhotoUrl({ key, origin: ORIGIN }, work.id, photoId, now)) ?? '');
/** ログインの印を何も付けずに読む */
const open = (url: URL, method = 'GET') => server.fetch(`${url.pathname}${url.search}`, { method });

describe('署名付き URL', () => {
  it('ログインしていなくても、15 分だけ読める', async () => {
    const url = await sign();
    expect(url.origin).toBe(ORIGIN);
    server.time += 15 * MINUTE - 1;
    const response = await open(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(jpeg(200, 5));
    server.time += 1;
    expect(await outcome(await open(url))).toEqual(FORBIDDEN);
  });

  it('署名・期限を書き換えると断る', async () => {
    const url = await sign();
    const signature = url.searchParams.get('signature') ?? '';
    const flipped = (signature.startsWith('0') ? '1' : '0') + signature.slice(1);
    const changes: [string, string | null][] = [
      ['signature', flipped],
      ['signature', signature.slice(0, -2)],
      ['signature', `${signature}00`],
      ['signature', ''],
      ['signature', null],
      ['expires', String(Number(url.searchParams.get('expires')) + 1)],
      ['expires', 'Infinity'],
      ['expires', null],
    ];
    for (const [name, value] of changes) {
      const changed = new URL(url);
      if (value === null) changed.searchParams.delete(name);
      else changed.searchParams.set(name, value);
      expect(await outcome(await open(changed))).toEqual(FORBIDDEN);
    }
  });

  it('ほかの写真とほかの作品に使い回せない', async () => {
    const url = await sign();
    const other = await a.create();
    const [second, theirs] = [await a.addPhoto(work), await a.addPhoto(other)];
    for (const path of [`${work.id}/${second.id}`, `${other.id}/${theirs.id}`]) {
      const response = await server.fetch(`/photos/${path}${url.search}`);
      expect(await outcome(response)).toEqual(FORBIDDEN);
    }
  });

  it('ほかの鍵の署名と、15 分より先の期限を断る', async () => {
    expect(await outcome(await open(await sign('x'.repeat(40))))).toEqual(FORBIDDEN);
    const future = await sign(PHOTO_URL_KEY, server.time + MINUTE);
    expect(await outcome(await open(future))).toEqual(FORBIDDEN);
  });

  it.each(['', 'short', undefined])('鍵が %j なら、URL を作らず、必ず断る', async (key) => {
    expect(await signPhotoUrl({ key, origin: ORIGIN }, work.id, photoId, server.time)).toBeNull();
    const url = await sign();
    Object.assign(server.env, { PHOTO_URL_KEY: key });
    expect(await outcome(await open(url))).toEqual(FORBIDDEN);
  });

  it('写真か作品が消えていれば 404', async () => {
    const url = await sign();
    const missing = [404, 'not_found'];
    // R2 にだけ残っていても、返さない
    await env.DB.prepare('UPDATE photos SET discard_after = 0').run();
    expect(await outcome(await open(url))).toEqual(missing);
    await env.DB.prepare('UPDATE photos SET discard_after = NULL').run();
    expect((await open(url)).status).toBe(200);
    await a.send('DELETE', `/${work.id}`);
    expect(await outcome(await open(url))).toEqual(missing);
  });

  it('読むことしかできない', async () => {
    const url = await sign();
    for (const method of ['PUT', 'POST', 'DELETE', 'PATCH']) {
      expect((await open(url, method)).status).toBe(404);
    }
    expect((await open(url)).status).toBe(200);
  });

  it('署名では、/api の写真を読めない', async () => {
    const { search } = await sign();
    const response = await server.fetch(`/api/works/${work.id}/photos/${photoId}${search}`);
    expect(await outcome(response)).toEqual([401, 'unauthorized']);
  });
});
