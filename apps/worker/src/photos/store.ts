import {
  type ChangeMarks,
  type Photo,
  type PhotoDetails,
  PHOTO_LIMITS,
  type PhotoView,
} from '@amizu/contract';
import { and, asc, count, eq, exists, isNull, lte, or, sql } from 'drizzle-orm';
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import { COUNTING, type TakeRows } from '../db/daily-usage.ts';
import { photos, photoStorage, works } from '../db/schema.ts';
import { done, type Refusal, refuse, type Result } from '../works/result.ts';
import { visibleTo } from '../works/visible.ts';
import { jpegSize } from './clean-jpeg.ts';

/** 送り始めてから、この時間 (ミリ秒) が過ぎても終わらなければ、途中で止まったとみなす */
const UPLOAD_TIME = 10 * 60 * 1000;
/** 一度に片付ける写真。D1 の 1 文の変数は 100 個まで */
const DISCARD_AT_ONCE = 20;
/** 写真の大きさを読むのに要る、JPEG の頭 (バイト)。大きさは、色の情報 (ICC プロファイル) の後ろにある。1 つの区切りは 64 KB まで */
const JPEG_HEAD = 128 * 1024;

/** D1 に書く行の数。apps/worker/test/daily-limit.test.ts で測る */
const ROWS = {
  /** 行を作る (行・索引・合計) */
  reserve: 3,
  /** 行を消す (行・合計)。索引から外す分は数えられない */
  discard: 2,
  /** 方向とメモか、印を直す */
  describe: 1,
} as const;
/** 外した印を付ける (行・索引)。作品を消すときも、写真 1 枚ごとに書く */
export const ROWS_TO_MARK = 2;

type Row = typeof photos.$inferSelect;

const FIELDS = { id: photos.id, view: photos.view, note: photos.note, marks: photos.marks };
const KEY = { workId: photos.workId, id: photos.id, createdAt: photos.createdAt };
const stored = isNull(photos.discardAfter);
/** 時刻も入れる。同じ ID で作り直された写真を、前の写真の片付けが消さないようにするため */
const keyOf = ({ workId, id, createdAt }: Pick<Row, 'workId' | 'id' | 'createdAt'>) =>
  `${workId}/${id}/${String(createdAt)}`;
const at = (workId: string, id: string) => and(eq(photos.workId, workId), eq(photos.id, id));

export interface PhotoStorage {
  d1: D1Database;
  bucket: R2Bucket;
  /** 写真の合計の上限 (バイト)。アプリ全体で数える */
  limit: number;
}

/** 作品の写真を、足した順に返す。作品が見えるかは、呼ぶ側が確かめる */
export const photosOf = (db: DrizzleD1Database, workId: string): Promise<Photo[]> =>
  db
    .select(FIELDS)
    .from(photos)
    .where(and(eq(photos.workId, workId), stored))
    .orderBy(asc(photos.createdAt), photos.id);

/** 数えている写真の合計 (バイト) */
export async function usedBytes(d1: D1Database): Promise<number> {
  const [storage] = await drizzle(d1).select({ bytes: photoStorage.bytes }).from(photoStorage);
  return storage?.bytes ?? 0;
}

/** 署名付き URL の写真。だれかは確かめず、作品と写真が残っているかだけを見る */
export async function photoBody(
  d1: D1Database,
  bucket: R2Bucket,
  workId: string,
  id: string,
): Promise<R2ObjectBody | null> {
  const [row] = await drizzle(d1)
    .select(KEY)
    .from(photos)
    .innerJoin(works, eq(works.id, photos.workId))
    .where(and(at(workId, id), stored));
  return row ? bucket.get(keyOf(row)) : null;
}

/** 1 人の利用者から見た写真。見える作品の写真は、だれが足したものでも直せて外せる */
export function photoStore(
  { d1, bucket, limit }: PhotoStorage,
  userId: string,
  now: () => number,
  takeRows: TakeRows,
) {
  const db = drizzle(d1);
  const inVisibleWork = exists(
    db
      .select({ one: sql`1` })
      .from(works)
      .where(and(eq(works.id, photos.workId), visibleTo(userId))),
  );
  /** 枚数に入れる写真。送っている途中のものも入れ、外したものは入れない */
  const counted = () => sql`(${photos.discardAfter} IS NULL OR ${photos.discardAfter} > ${now()})`;

  async function find(workId: string, id: string): Promise<Photo | undefined> {
    const rows = await db
      .select(FIELDS)
      .from(photos)
      .where(and(at(workId, id), stored, inVisibleWork));
    return rows[0];
  }

  async function findKey(workId: string, id: string) {
    const rows = await db
      .select(KEY)
      .from(photos)
      .where(and(at(workId, id), stored, inVisibleWork));
    return rows[0];
  }

  /** 足せない理由。足せるなら null */
  async function refusalToAdd(workId: string, id: string, bytes: number): Promise<Refusal | null> {
    const [work] = await db
      .select({ id: works.id })
      .from(works)
      .where(and(eq(works.id, workId), visibleTo(userId)));
    if (!work) return 'not_found';
    const [same] = await db.select({ id: photos.id }).from(photos).where(at(workId, id));
    if (same) return 'conflict';
    const [taken] = await db
      .select({ photos: count() })
      .from(photos)
      .where(and(eq(photos.workId, workId), counted()));
    if (!taken || taken.photos >= PHOTO_LIMITS.perWork) return 'too_many_photos';
    const [storage] = await db.select({ bytes: photoStorage.bytes }).from(photoStorage);
    return storage && storage.bytes + bytes <= limit ? null : 'storage_full';
  }

  /** 枚数と合計を 1 文の中で確かめて、行を作る。同時に来ても上限を超えない */
  async function reserve(row: Omit<Row, 'marks'>): Promise<boolean> {
    const written = await db.all(sql`
      INSERT INTO photos (work_id, id, view, note, bytes, created_at, discard_after)
      SELECT ${works.id}, ${row.id}, ${row.view}, ${row.note}, ${row.bytes}, ${row.createdAt},
        ${row.discardAfter}
      FROM ${works}
      WHERE ${works.id} = ${row.workId} AND ${visibleTo(userId)}
        AND (SELECT count(*) FROM ${photos} WHERE ${photos.workId} = ${row.workId} AND ${counted()})
          < ${PHOTO_LIMITS.perWork}
        AND (SELECT bytes FROM photo_storage) + ${row.bytes} <= ${limit}
      ON CONFLICT DO NOTHING
      RETURNING id`);
    return written.length > 0;
  }

  /**
   * 消してよい時刻を過ぎた写真を、R2 と D1 から消す。外した写真も、途中で止まった残りも、ここで片付ける。
   * 失敗しても行が残るので、次に写真を足すか外すとき、作品を消すときに、また試す
   */
  async function discardDue(): Promise<void> {
    try {
      const due = lte(photos.discardAfter, now());
      const rows = await db
        .select(KEY)
        .from(photos)
        .where(due)
        .orderBy(photos.discardAfter)
        .limit(DISCARD_AT_ONCE);
      if (rows.length === 0) return;
      if (!(await takeRows(COUNTING + ROWS.discard * rows.length))) return;
      await bucket.delete(rows.map(keyOf));
      // 待つ間に同じ ID で作り直された行は消さない
      const same = rows.map((row) =>
        and(at(row.workId, row.id), eq(photos.createdAt, row.createdAt)),
      );
      await db.delete(photos).where(and(due, or(...same)));
    } catch {
      // eslint-disable-next-line no-console -- 決まった文だけを出す
      console.error('photo_discard_failed');
    }
  }

  return {
    discardDue,

    async body(workId: string, id: string): Promise<R2ObjectBody | null> {
      const row = await findKey(workId, id);
      return row ? bucket.get(keyOf(row)) : null;
    },

    find,

    /**
     * 行を作って合計を増やしてから、R2 に書く。途中で止まると、行は `discardAfter` を過ぎるまで残る。
     * 同じ ID を送り直すと、もう足してある写真をそのまま返す
     */
    async add(
      workId: string,
      id: string,
      view: PhotoView,
      jpeg: Uint8Array<ArrayBuffer>,
    ): Promise<Result<Photo>> {
      const added = await find(workId, id);
      if (added) return done(added);
      await discardDue();
      const bytes = jpeg.byteLength;
      const refusal = await refusalToAdd(workId, id, bytes);
      if (refusal) return refuse(refusal);
      // 途中でやめて行を消す分も、先に使っておく
      if (!(await takeRows(COUNTING + ROWS.reserve + ROWS.discard))) return refuse('daily_limit');
      const createdAt = now();
      const discardAfter = createdAt + UPLOAD_TIME;
      const row = { workId, id, view, note: '', bytes, createdAt, discardAfter };
      if (!(await reserve(row))) {
        return refuse((await refusalToAdd(workId, id, bytes)) ?? 'conflict');
      }

      const sending = and(at(workId, id), eq(photos.discardAfter, discardAfter));
      /** R2 から消せたら、合計を戻す。消せなければ行を残し、後で片付ける */
      const giveUp = async () => {
        await bucket.delete(keyOf(row));
        await db.delete(photos).where(sending);
      };
      try {
        await bucket.put(keyOf(row), jpeg);
      } catch (error) {
        // 失敗と返っても、書けていることがある
        await giveUp().catch(() => undefined);
        throw error;
      }
      const [photo] = await db
        .update(photos)
        .set({ discardAfter: null })
        .where(and(sending, inVisibleWork))
        .returning(FIELDS);
      if (photo) return done(photo);
      // 送っている間に、作品が消えたか見えなくなった
      await giveUp();
      return refuse('not_found');
    },

    async describe(workId: string, id: string, details: PhotoDetails): Promise<Result<Photo>> {
      if (!(await find(workId, id))) return refuse('not_found');
      if (!(await takeRows(COUNTING + ROWS.describe))) return refuse('daily_limit');
      const [photo] = await db
        .update(photos)
        .set(details)
        .where(and(at(workId, id), stored, inVisibleWork))
        .returning(FIELDS);
      return photo ? done(photo) : refuse('not_found');
    },

    /** 書いた種類の印だけを、1 文の中で差し替える。同時に別の種類を直しても、互いに消さない */
    async mark(workId: string, id: string, changes: ChangeMarks): Promise<Result<Photo>> {
      const row = await findKey(workId, id);
      if (!row) return refuse('not_found');
      const jpeg = await bucket.get(keyOf(row), { range: { offset: 0, length: JPEG_HEAD } });
      const size = jpeg && jpegSize(await jpeg.bytes());
      if (!(await takeRows(COUNTING + ROWS.describe))) return refuse('daily_limit');
      const patch = JSON.stringify({ ...changes, ...(size && { size }) });
      const [photo] = await db
        .update(photos)
        .set({ marks: sql`json_patch(${photos.marks}, ${patch})` })
        .where(and(at(workId, id), stored, inVisibleWork))
        .returning(FIELDS);
      return photo ? done(photo) : refuse('not_found');
    },

    async remove(workId: string, id: string): Promise<Result<string>> {
      if (!(await find(workId, id))) return refuse('not_found');
      if (!(await takeRows(COUNTING + ROWS_TO_MARK))) return refuse('daily_limit');
      const [photo] = await db
        .update(photos)
        .set({ discardAfter: 0 })
        .where(and(at(workId, id), stored, inVisibleWork))
        .returning({ id: photos.id });
      if (!photo) return refuse('not_found');
      await discardDue();
      return done(photo.id);
    },
  };
}
