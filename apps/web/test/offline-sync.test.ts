import type { Version, Work } from '@amizu/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIST_AGE, RECHECKS, REQUESTS, syncCopies, WORK_AGE } from '../src/offline/sync.ts';
import {
  enter,
  HANA,
  newDevice,
  patternVersion,
  photo,
  summary,
  version,
  work,
} from './support/device.ts';

beforeEach(newDevice);
afterEach(() => {
  vi.unstubAllGlobals();
});

const gone = () => Promise.reject(Object.assign(new Error('ない'), { code: 'not_found' }));

/** 中身を差し替えられるサーバーと、そこから控えを残す端末 */
async function setUp(options: { limit?: number; photoBytes?: number } = {}) {
  let now = 1_000;
  const { store, hold } = await enter(HANA, { ...options, now: () => now });
  const works = new Map<string, Work>();
  const versions = new Map<string, Version[]>();
  const calls: string[] = [];
  const call = <T>(name: string, value: T | undefined): Promise<T> => {
    calls.push(name);
    return value === undefined ? gone() : Promise.resolve(value);
  };
  const list = () => [...works.values()].toSorted((a, b) => b.updatedAt - a.updatedAt).map(summary);
  const source = {
    works: () => call('list', list()),
    work: (id: string) => call(`work ${id}`, works.get(id)),
    versions: (id: string) => call(`versions ${id}`, versions.get(id)),
    version: (id: string, number: number) =>
      call(`version ${id} ${String(number)}`, patternVersion(number)),
    photo: async (workId: string, id: string) => {
      const content = await call(
        `photo ${workId} ${id}`,
        new Blob([new Uint8Array(options.photoBytes ?? 10)]),
      );
      return store.savePhoto(hold, workId, id, content);
    },
  };
  /** 1 回分を流して、送った要求を返す */
  const sync = async (known = false) => {
    calls.length = 0;
    const listed = known ? list() : undefined;
    if (listed) await store.saveList(hold, listed);
    const count = await syncCopies(store, hold, source, { known: listed, now });
    expect(count).toBe(calls.length);
    return [...calls];
  };
  return {
    store,
    hold,
    works,
    versions,
    source,
    sync,
    pass: (time: number) => {
      now += time;
    },
  };
}

const bear = work('bear', {
  updatedAt: 5,
  status: 'reviewing',
  photos: [photo('p1'), photo('p2')],
  latestVersion: { number: 3, createdAt: 3 },
});

describe('変わったものだけを読む', () => {
  it('初めは全部を読み、次は何も読まない。一覧も、時間がたつまで読み直さない', async () => {
    const { works, versions, sync, pass } = await setUp();
    works.set('bear', bear);
    versions.set('bear', [version(3), version(2), version(1, 9)]);
    expect(await sync()).toEqual([
      'list',
      'work bear',
      'versions bear',
      'version bear 3',
      'version bear 1',
      'photo bear p1',
      'photo bear p2',
    ]);
    expect(await sync()).toEqual([]);
    pass(LIST_AGE);
    expect(await sync()).toEqual(['list']);
    // 画面が読んだ一覧があれば、読み直さない
    expect(await sync(true)).toEqual([]);
  });

  it('新しい版ができたら、足りない版だけを読む。写真は読み直さない', async () => {
    const { works, versions, sync } = await setUp();
    works.set('bear', bear);
    versions.set('bear', [version(3)]);
    await sync();
    works.set('bear', { ...bear, updatedAt: 6, latestVersion: { number: 4, createdAt: 6 } });
    versions.set('bear', [version(4), version(3)]);
    expect(await sync(true)).toEqual(['work bear', 'versions bear', 'version bear 4']);
  });

  it('確定されたら、版の一覧だけを読み直す', async () => {
    const { store, hold, works, versions, sync } = await setUp();
    works.set('bear', { ...bear, photos: [] });
    versions.set('bear', [version(3)]);
    await sync();
    const confirmed = { ...bear, photos: [], updatedAt: 6, status: 'confirmed' as const };
    works.set('bear', confirmed);
    versions.set('bear', [version(3, 6)]);
    // 画面が先に作品を読んでいても、版の一覧は古いままなので読む
    await store.saveWork(hold, confirmed, true);
    expect(await sync(true)).toEqual(['versions bear']);
    expect((await store.pattern(hold, 'bear', 3))?.confirmedAt).toBe(6);
  });

  it('一覧では分からない写真の足し引きは、1 日たったら確かめる。1 回の数には上限がある', async () => {
    const { works, sync, pass } = await setUp();
    const many = RECHECKS + 5;
    for (let i = 0; i < many; i += 1) works.set(`w${String(i)}`, work(`w${String(i)}`));
    await sync();
    pass(WORK_AGE + 1);
    expect(await sync(true)).toHaveLength(RECHECKS);
    expect(await sync(true)).toHaveLength(many - RECHECKS);
    expect(await sync(true)).toEqual([]);
  });
});

describe('途中で止まっても、壊れない', () => {
  it('1 回に送る要求の数で止め、次に続きから読む', async () => {
    const { works, sync } = await setUp();
    const many = REQUESTS + 50;
    for (let i = 0; i < many; i += 1) works.set(`w${String(i)}`, work(`w${String(i)}`));
    expect(await sync()).toHaveLength(REQUESTS);
    expect(await sync()).toHaveLength(many + 1 - REQUESTS);
    expect(await sync()).toEqual([]);
  });

  it('圏外になったら投げて、残せた分は残る', async () => {
    const { store, hold, works, versions, source, sync } = await setUp();
    works.set('bear', bear);
    versions.set('bear', [version(3)]);
    const lost = { ...source, photo: () => Promise.reject(new Error('圏外')) };
    await expect(syncCopies(store, hold, lost)).rejects.toThrow('圏外');
    expect(await sync()).toEqual(['photo bear p1', 'photo bear p2']);
  });

  it('読む間に消された作品は飛ばして、続ける', async () => {
    const { store, hold, works, source } = await setUp();
    works.set('cat', work('cat'));
    const listed = [summary(work('gone', { updatedAt: 9 })), summary(work('cat'))];
    await syncCopies(store, hold, source, { known: listed });
    expect(await store.work(hold, 'gone')).toBeNull();
    expect(await store.work(hold, 'cat')).not.toBeNull();
  });

  it('ログアウトした後は、何も読まない', async () => {
    const { store, works, sync } = await setUp();
    works.set('bear', bear);
    await store.clear();
    expect(await sync()).toEqual(['list']);
  });

  it('入り切らなければ、新しい作品を残し、同じ写真を何度も読まない', async () => {
    const photoBytes = 1_500_000;
    const { store, hold, works, sync } = await setUp({ limit: 5_000_000, photoBytes });
    for (const [id, updatedAt] of [
      ['a', 1],
      ['b', 2],
      ['c', 3],
      ['d', 4],
    ] as const) {
      works.set(id, work(id, { updatedAt, photos: [photo('p')] }));
    }
    await sync();
    const held = await store.held(hold);
    expect(held?.keys).toContain('photo/d/p');
    expect(held?.keys).not.toContain('photo/a/p');
    expect(held?.bytes).toBeLessThanOrEqual(5_000_000);
    expect(await sync()).toEqual([]);
  });
});
