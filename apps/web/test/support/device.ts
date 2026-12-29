import type { PatternVersion, Session, Version, Work, WorkSummary } from '@amizu/contract';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { vi } from 'vitest';
import { createStore, type Hold, type StoreOptions } from '../../src/offline/store.ts';

/** まっさらな端末。`indexedDB` と `localStorage` を差し替える */
export function newDevice(): void {
  const marks = new Map<string, string>();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => marks.get(key) ?? null,
    setItem: (key: string, value: string) => marks.set(key, value),
    removeItem: (key: string) => marks.delete(key),
  });
}

export const HANA: Session = { userId: 'hana', email: 'hana@example.com', hasPasskey: false };
export const TARO: Session = { userId: 'taro', email: 'taro@example.com', hasPasskey: false };

export const photo = (id: string) => ({ id, view: 'front' as const, note: '', marks: {} });
export const version = (number: number, confirmedAt: number | null = null): Version => ({
  number,
  reason: '直した',
  by: 'agent',
  agentName: '見本',
  createdAt: number,
  confirmedAt,
});
export const patternVersion = (number: number): PatternVersion => ({
  ...version(number),
  pattern: { text: `版 ${String(number)}` },
});
export const work = (id: string, changed: Partial<Work> = {}): Work => ({
  id,
  name: `作品 ${id}`,
  memo: '',
  sourceKind: 'crochet',
  size: { heightMm: null, widthMm: null, depthMm: null },
  yarns: [],
  hookSize: '',
  gauge: { stitchMm: null, roundMm: null },
  target: null,
  status: 'waiting',
  visibility: 'private',
  mine: true,
  updatedAt: 1,
  version: 1,
  photos: [],
  latestVersion: null,
  ...changed,
});
export const summary = (one: Work): WorkSummary => ({
  id: one.id,
  name: one.name,
  sourceKind: one.sourceKind,
  heightMm: null,
  targetHeightMm: null,
  cover: one.photos[0]?.id ?? null,
  status: one.status,
  visibility: one.visibility,
  mine: one.mine,
  updatedAt: one.updatedAt,
});

/** 控えの置き場所を開き、`session` の人を持ち主にする */
export async function enter(
  session: Session,
  options: StoreOptions = {},
): Promise<{ store: ReturnType<typeof createStore>; hold: Hold }> {
  const store = createStore(options);
  const hold = await store.enter(session, (await store.epoch()) ?? '');
  if (!hold) throw new Error('控えを使えない');
  return { store, hold };
}
/** 置き場所に入っているものを、そのまま全部読む */
export async function everything(): Promise<string> {
  const database = await opened(indexedDB.open('amizu'));
  const names = [...database.objectStoreNames];
  const transaction = database.transaction(names, 'readonly');
  const found = await Promise.all(
    names.map(async (name) => {
      const items = transaction.objectStore(name);
      return [name, await opened(items.getAllKeys()), await opened(items.getAll())];
    }),
  );
  database.close();
  return JSON.stringify(found);
}
const opened = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('開けない'));
    };
  });
/** 控えを通さずに、中身を書き換える */
export async function tamper(key: string, value: unknown): Promise<void> {
  const database = await opened(indexedDB.open('amizu'));
  await opened(database.transaction('items', 'readwrite').objectStore('items').put(value, key));
  database.close();
}
