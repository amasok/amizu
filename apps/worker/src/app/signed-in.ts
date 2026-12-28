import type { ActiveSession } from '../auth/sessions.ts';
import { takeRows } from '../db/daily-usage.ts';
import { type Author, patternStore } from '../patterns/store.ts';
import { photoStore } from '../photos/store.ts';
import { workStore } from '../works/store.ts';

/** その人から見た範囲だけを扱う、作品・写真・編み図 */
export interface Stores {
  works: ReturnType<typeof workStore>;
  photos: ReturnType<typeof photoStore>;
  patterns: ReturnType<typeof patternStore>;
}

/** @param author 版を書く人。トークンで来たエージェントは、確定できない */
export function storesFor(env: Env, author: Author, now: () => number): Stores {
  const { DB, DAILY_ROW_LIMIT, PHOTOS, PHOTO_STORAGE_LIMIT, PATTERN_STORAGE_LIMIT } = env;
  const { userId } = author;
  const time = now();
  const take = (rows: number) => takeRows(DB, Number(DAILY_ROW_LIMIT), time, rows);
  const storage = { d1: DB, bucket: PHOTOS, limit: Number(PHOTO_STORAGE_LIMIT) };
  const photos = photoStore(storage, userId, now, take);
  const patterns = patternStore(
    { d1: DB, limit: Number(PATTERN_STORAGE_LIMIT) },
    author,
    now,
    take,
  );
  return { photos, patterns, works: workStore(DB, userId, time, take, photos.discardDue) };
}

/** ログインを確かめた後の経路で使えるもの */
export interface SignedInEnv {
  Bindings: Env;
  Variables: Stores & { session: ActiveSession };
}
