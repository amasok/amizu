import type { ActiveSession } from '../auth/sessions.ts';
import { takeRows } from '../db/daily-usage.ts';
import { photoStore } from '../photos/store.ts';
import { workStore } from '../works/store.ts';

/** その人から見た範囲だけを扱う、作品と写真 */
export interface Stores {
  works: ReturnType<typeof workStore>;
  photos: ReturnType<typeof photoStore>;
}

export function storesFor(env: Env, userId: string, now: () => number): Stores {
  const { DB, DAILY_ROW_LIMIT, PHOTOS, PHOTO_STORAGE_LIMIT } = env;
  const time = now();
  const take = (rows: number) => takeRows(DB, Number(DAILY_ROW_LIMIT), time, rows);
  const storage = { d1: DB, bucket: PHOTOS, limit: Number(PHOTO_STORAGE_LIMIT) };
  const photos = photoStore(storage, userId, now, take);
  return { photos, works: workStore(DB, userId, time, take, photos.discardDue) };
}

/** ログインを確かめた後の経路で使えるもの */
export interface SignedInEnv {
  Bindings: Env;
  Variables: Stores & { session: ActiveSession };
}
