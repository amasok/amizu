import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COPY_LIFETIME, createStore } from '../src/offline/store.ts';
import {
  enter,
  everything,
  HANA,
  newDevice,
  patternVersion,
  photo,
  summary,
  tamper,
  TARO,
  version,
  work,
} from './support/device.ts';

beforeEach(newDevice);
afterEach(() => {
  vi.unstubAllGlobals();
});

const jpeg = (size: number) => new Blob([new Uint8Array(size)], { type: 'image/jpeg' });
const bear = work('bear', {
  photos: [photo('p1'), photo('p2')],
  status: 'reviewing',
  latestVersion: { number: 2, createdAt: 2 },
});

/** くまの作品・版・編み図・写真を残した端末 */
async function withBear(options = {}) {
  const { store, hold } = await enter(HANA, options);
  await store.saveList(hold, [summary(bear)]);
  await store.saveWork(hold, bear, false);
  await store.saveVersions(hold, 'bear', [version(2), version(1, 5)]);
  await store.savePattern(hold, 'bear', patternVersion(2));
  await store.savePhoto(hold, 'bear', 'p1', jpeg(10));
  return { store, hold };
}

describe('残して読む', () => {
  it('一覧・作品・版・編み図・写真が、開き直しても読める', async () => {
    await withBear({ now: () => 100 });
    const store = createStore({ now: () => 200 });
    const owner = await store.owner();
    expect(owner?.session).toEqual(HANA);
    if (!owner) return;
    const { hold } = owner;
    expect(await store.list(hold)).toEqual({ value: [summary(bear)], savedAt: 100 });
    expect(await store.work(hold, 'bear')).toEqual({ value: bear, savedAt: 100 });
    expect(await store.versions(hold, 'bear')).toHaveLength(2);
    expect(await store.pattern(hold, 'bear', 2)).toEqual(patternVersion(2));
    expect((await store.photo(hold, 'bear', 'p1'))?.size).toBe(10);
    expect(await store.photo(hold, 'bear', 'p2')).toBeNull();
    expect(await store.work(hold, 'cat')).toBeNull();
  });

  it('一覧で変わっていないと分かった作品は、一覧の時刻の控えになる', async () => {
    let now = 100;
    const { store, hold } = await withBear({ now: () => now });
    now = 300;
    await store.saveList(hold, [summary(bear)]);
    expect((await store.work(hold, 'bear'))?.savedAt).toBe(300);
    now = 400;
    await store.saveList(hold, [{ ...summary(bear), updatedAt: 9 }]);
    expect((await store.work(hold, 'bear'))?.savedAt).toBe(100);
  });

  it('作品を読んだら、一覧の控えの行も新しくし、登録したばかりの作品を足す', async () => {
    const { store, hold } = await withBear();
    await store.saveWork(hold, { ...bear, name: '改名', photos: [photo('p2')] }, false);
    await store.saveWork(hold, work('new', { updatedAt: 9 }), true);
    const list = (await store.list(hold))?.value ?? [];
    expect(list.map(({ id, name, cover }) => [id, name, cover])).toEqual([
      ['new', '作品 new', null],
      ['bear', '改名', 'p2'],
    ]);
  });

  it('後から付いた確定の印を、残してある編み図にも付ける', async () => {
    const { store, hold } = await withBear();
    await store.saveVersions(hold, 'bear', [version(2, 7), version(1, 5)]);
    expect((await store.pattern(hold, 'bear', 2))?.confirmedAt).toBe(7);
  });

  it('外した写真と、要らなくなった版を消す', async () => {
    const { store, hold } = await withBear();
    await store.saveWork(hold, { ...bear, photos: [photo('p2')] }, false);
    await store.saveVersions(hold, 'bear', [version(3), version(2)]);
    expect(await store.photo(hold, 'bear', 'p1')).toBeNull();
    expect(await store.pattern(hold, 'bear', 2)).toBeNull();
  });

  it('一覧の見本の写真は、作品より先に届いても残し、作品を残した後も使う', async () => {
    const { store, hold } = await enter(HANA, { limit: 10_000 });
    await store.saveList(hold, [summary(bear), summary(work('new', { updatedAt: 9 }))]);
    expect(await store.savePhoto(hold, 'bear', 'p1', jpeg(8_000))).toBe(true);
    expect(await store.savePhoto(hold, 'bear', 'p2', jpeg(10))).toBe(false);
    await store.saveWork(hold, bear, false);
    expect(await store.photo(hold, 'bear', 'p1')).not.toBeNull();
    // 作品の控えがない見本も、上限を超えたら消える
    await store.dropWork(hold, 'bear');
    await store.saveList(hold, [
      summary(bear),
      summary(work('new', { updatedAt: 9, photos: [photo('n')] })),
    ]);
    expect(await store.savePhoto(hold, 'bear', 'p1', jpeg(8_000))).toBe(true);
    expect(await store.savePhoto(hold, 'new', 'n', jpeg(8_000))).toBe(true);
    expect(await store.photo(hold, 'bear', 'p1')).toBeNull();
  });

  it('作品の控えに載っていない写真は残さない', async () => {
    const { store, hold } = await withBear();
    expect(await store.savePhoto(hold, 'bear', 'other', jpeg(1))).toBe(false);
    expect(await store.savePhoto(hold, 'cat', 'p1', jpeg(1))).toBe(false);
  });
});

describe('消える', () => {
  it('消すと、個人のデータが何も残らない', async () => {
    const { store, hold } = await withBear();
    await store.clear();
    expect(await everything()).toMatch(
      /^\[\["entries",\[\],\[\]\],\["items",\["epoch"\],\["[0-9a-f-]{36}"\]\]\]$/,
    );
    expect(await store.owner()).toBeNull();
    expect(await store.work(hold, 'bear')).toBeNull();
  });

  it('消した後は、別のタブの処理も、遅れて届いた応答も書けない', async () => {
    const { hold } = await withBear();
    const tab = createStore();
    await createStore().clear();
    expect(await tab.saveList(hold, [summary(bear)])).toBe(false);
    expect(await tab.saveWork(hold, bear, true)).toBe(false);
    expect(await tab.savePhoto(hold, 'bear', 'p1', jpeg(1))).toBe(false);
    expect(await everything()).not.toContain('bear');
  });

  it('ログインを確かめている間に消されたら、持ち主を作らない', async () => {
    const store = createStore();
    const before = (await store.epoch()) ?? '';
    await createStore().clear();
    expect(await store.enter(HANA, before)).toBeNull();
    expect(await store.owner()).toBeNull();
  });

  it('同じ人がログインし直しても、前の代の処理は書けない', async () => {
    const { hold } = await withBear();
    await createStore().clear();
    const next = await enter(HANA);
    expect(await next.store.saveWork(hold, bear, true)).toBe(false);
    expect(await next.store.saveWork(next.hold, bear, true)).toBe(true);
    // 前の代の 401 が遅れて届いても、いまの控えは消さない
    await next.store.clear(hold.epoch);
    expect(await next.store.work(next.hold, 'bear')).not.toBeNull();
  });

  it('同じ人なら控えを使い続け、別の人なら前の人の控えを消す', async () => {
    const { hold } = await withBear();
    const same = await enter(HANA);
    expect(await same.store.work(same.hold, 'bear')).not.toBeNull();
    const other = await enter(TARO);
    expect(await other.store.work(other.hold, 'bear')).toBeNull();
    expect(await other.store.work(hold, 'bear')).toBeNull();
    expect(await everything()).not.toMatch(/bear|hana/);
  });

  it('最後に確かめてから 30 日までは見せ、過ぎたら見せずに消す', async () => {
    let now = 1_000;
    const { hold } = await withBear({ now: () => now });
    const store = createStore({ now: () => now });
    now += COPY_LIFETIME;
    expect(await store.owner()).not.toBeNull();
    now += 1;
    expect(await store.owner()).toBeNull();
    expect(await everything()).not.toMatch(/bear|hana/);
    expect(await store.work(hold, 'bear')).toBeNull();
  });

  it('開いたままの画面でも、30 日を過ぎたら見せずに消す', async () => {
    let now = 1_000;
    const { store, hold } = await withBear({ now: () => now });
    now += COPY_LIFETIME + 1;
    expect(await store.photo(hold, 'bear', 'p1')).toBeNull();
    expect(await everything()).not.toMatch(/bear|hana/);
  });

  it('端末の時計を大きく戻しても、期限は延びない', async () => {
    let now = COPY_LIFETIME;
    const { store } = await withBear({ now: () => now });
    now -= 2 * 24 * 60 * 60 * 1000;
    expect(await store.owner()).toBeNull();
    expect(await everything()).not.toMatch(/bear|hana/);
  });

  it('一覧から消えた作品と、開いて 404 だった作品を消す', async () => {
    const { store, hold } = await withBear();
    await store.saveList(hold, []);
    expect(await everything()).not.toContain('bear');
    await store.saveList(hold, [summary(bear)]);
    await store.saveWork(hold, bear, true);
    await store.dropWork(hold, 'bear');
    expect(await everything()).not.toContain('bear');
  });

  it('消せなかった端末では、次に開いたとき、読む前に消す', async () => {
    const { store } = await withBear();
    const real = indexedDB;
    vi.stubGlobal('indexedDB', undefined);
    // 開いたままの接続は使えるので、開き直した画面で確かめる
    await createStore({ openWait: 1 }).clear();
    vi.stubGlobal('indexedDB', real);
    expect(await everything()).toContain('bear');
    expect(await createStore().owner()).toBeNull();
    expect(await everything()).not.toMatch(/bear|hana/);
    expect(await store.owner()).toBeNull();
  });
});

describe('上限', () => {
  const one = (id: string, updatedAt: number) => work(id, { updatedAt, photos: [photo('p')] });

  it('超えたら、古い作品から、写真ごと消す', async () => {
    const { store, hold } = await enter(HANA, { limit: 10_000 });
    for (const [id, at] of [
      ['old', 1],
      ['middle', 2],
      ['new', 3],
    ] as const) {
      await store.saveWork(hold, one(id, at), false);
      expect(await store.savePhoto(hold, id, 'p', jpeg(4_000))).toBe(true);
    }
    const held = await store.held(hold);
    expect([...(held?.works.keys() ?? [])].toSorted()).toEqual(['middle', 'new']);
    expect(held?.keys).not.toContain('photo/old/p');
    expect(held?.bytes).toBeLessThanOrEqual(10_000);
  });

  it('新しい作品を消してまで、古い作品を残さない', async () => {
    const { store, hold } = await enter(HANA, { limit: 6_000 });
    await store.saveWork(hold, one('old', 1), false);
    await store.saveWork(hold, one('new', 2), false);
    expect(await store.savePhoto(hold, 'new', 'p', jpeg(4_000))).toBe(true);
    expect(await store.savePhoto(hold, 'old', 'p', jpeg(4_000))).toBe(false);
    expect(await store.photo(hold, 'new', 'p')).not.toBeNull();
  });

  it('人が開いた作品は、古くても後まで残す', async () => {
    const { store, hold } = await enter(HANA, { limit: 6_000, now: () => 100 });
    await store.saveWork(hold, one('old', 1), true);
    await store.savePhoto(hold, 'old', 'p', jpeg(4_000));
    await store.saveWork(hold, one('new', 2), false);
    expect(await store.savePhoto(hold, 'new', 'p', jpeg(4_000))).toBe(false);
    expect(await store.photo(hold, 'old', 'p')).not.toBeNull();
  });

  it('同じ写真を書き直しても、二重に数えない', async () => {
    const { store, hold } = await withBear();
    const before = (await store.held(hold))?.bytes;
    await store.savePhoto(hold, 'bear', 'p1', jpeg(10));
    expect((await store.held(hold))?.bytes).toBe(before);
  });
});

describe('使えない端末と、壊れた控え', () => {
  it('IndexedDB がなくても、投げずに控えなしになる', async () => {
    vi.stubGlobal('indexedDB', undefined);
    vi.stubGlobal('localStorage', undefined);
    const store = createStore();
    const hold = { userId: 'hana', epoch: 'x' };
    expect(await store.epoch()).toBeNull();
    expect(await store.enter(HANA, 'x')).toBeNull();
    expect(await store.owner()).toBeUndefined();
    expect(await store.saveWork(hold, bear, true)).toBe(false);
    expect(await store.held(hold)).toBeNull();
    await expect(store.clear()).resolves.toBeUndefined();
  });

  it('開いたまま応えない端末でも、待ち続けない', async () => {
    vi.stubGlobal('indexedDB', { open: () => ({}) });
    expect(await createStore({ openWait: 1 }).owner()).toBeUndefined();
  });

  it('壊れた中身は、ないものとして扱う', async () => {
    const { store, hold } = await withBear();
    await tamper('list', { works: [{ id: 1 }] });
    await tamper('work/bear', { work: null });
    await tamper('pattern/bear/2', 'x');
    await tamper('photo/bear/p1', { size: 1 });
    expect(await store.list(hold)).toBeNull();
    expect(await store.work(hold, 'bear')).toBeNull();
    expect(await store.pattern(hold, 'bear', 2)).toBeNull();
    expect(await store.photo(hold, 'bear', 'p1')).toBeNull();
    expect((await store.held(hold))?.works.size).toBe(0);
    // 読み直せば、元に戻る
    expect(await store.saveWork(hold, bear, true)).toBe(true);
    expect(await store.work(hold, 'bear')).not.toBeNull();
  });

  it('持ち主が壊れていれば、だれの控えとしても見せない', async () => {
    const { store, hold } = await withBear();
    await tamper('owner', { session: { userId: 'hana' } });
    expect(await store.owner()).toBeNull();
    expect(await store.work(hold, 'bear')).toBeNull();
    await enter(HANA);
    expect(await everything()).not.toContain('bear');
  });

  it('控えの形が替わったら、前の形は読まずに消す。開いたままの古い画面は、控えなしで動く', async () => {
    const { store, hold } = await withBear({ format: 1 });
    const newer = await enter(HANA, { format: 2 });
    expect(await everything()).not.toContain('bear');
    expect(await newer.store.saveWork(newer.hold, bear, true)).toBe(true);
    expect(await store.work(hold, 'bear')).toBeNull();
    expect(await store.saveWork(hold, bear, true)).toBe(false);
    // 古い画面からのログアウトでも、新しい形の控えは残らない
    await store.clear();
    expect(await createStore({ format: 2 }).owner()).toBeNull();
    expect(await everything()).not.toMatch(/bear|hana/);
  });
});
