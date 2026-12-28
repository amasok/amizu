import {
  type CreateWork,
  LIMITS,
  type Status,
  type UpdateWork,
  type Visibility,
  type Work,
  type WorkFields,
  type WorkSummary,
} from '@amizu/contract';
import { and, count, desc, eq, ne, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { COUNTING, type TakeRows } from '../db/daily-usage.ts';
import { works } from '../db/schema.ts';
import { latestOf, rowsToRemove } from '../patterns/store.ts';
import { photosOf, ROWS_TO_MARK } from '../photos/store.ts';
import { done, refuse, type Result } from './result.ts';
import { visibleTo } from './visible.ts';

type Row = typeof works.$inferSelect;

/** 作品を 1 つ書くときに使う行 */
const ROWS = COUNTING + 1;
/** 見本の写真。初めに足したもの。索引 (photos_in_order) の 1 行だけを読む。`page` は、一覧に出す作品 */
const COVER = sql<string | null>`(
  SELECT p.id FROM photos p WHERE p.work_id = page.id AND p.discard_after IS NULL
  ORDER BY p.created_at, p.id LIMIT 1
)`;

export interface ListOptions {
  status?: Status | undefined;
  /** 名前の一部 */
  name?: string | undefined;
  offset?: number;
  limit?: number;
}

/**
 * 1 人の利用者から見た作品。権限は、ここの SQL の条件だけで決める。
 * @param discardPhotos 消した作品の写真を片付ける
 */
export function workStore(
  d1: D1Database,
  userId: string,
  now: number,
  takeRows: TakeRows,
  discardPhotos: () => Promise<void>,
) {
  const db = drizzle(d1);
  const own = eq(works.ownerId, userId);
  const visible = visibleTo(userId);

  async function find(id: string): Promise<Row | undefined> {
    const rows = await db
      .select()
      .from(works)
      .where(and(eq(works.id, id), visible));
    return rows[0];
  }

  /** 作った人だけができる書き込み。確かめてから書くまでに変わっていても、`write` の条件で守る */
  async function asOwner<T>(
    id: string,
    rows: () => Promise<number> | number,
    write: () => Promise<T | undefined>,
  ): Promise<Result<T>> {
    const row = await find(id);
    if (!row) return refuse('not_found');
    if (row.ownerId !== userId) return refuse('forbidden');
    if (!(await takeRows(await rows()))) return refuse('daily_limit');
    const written = await write();
    return written === undefined ? refuse('not_found') : done(written);
  }

  const withParts = async (row: Row): Promise<Work> => ({
    ...toFields(row, userId),
    photos: await photosOf(db, row.id),
    latestVersion: await latestOf(db, row.id),
  });

  return {
    /** 新しい順。`offset` 番目から `limit` 個まで。渡さなければ全部 */
    async list({ status, name, offset, limit }: ListOptions = {}): Promise<WorkSummary[]> {
      // 先に作品を決めてから、その分だけ見本を探す
      const page = db
        .select({
          id: works.id,
          name: works.name,
          sourceKind: works.sourceKind,
          status: works.status,
          visibility: works.visibility,
          ownerId: works.ownerId,
          heightMm: works.heightMm,
          target: works.target,
          updatedAt: works.updatedAt,
        })
        .from(works)
        .where(
          and(
            visible,
            status && eq(works.status, status),
            name ? sql`instr(lower(${works.name}), lower(${name})) > 0` : undefined,
          ),
        )
        .orderBy(desc(works.updatedAt), works.id)
        // -1 は、上限なし
        .limit(limit ?? -1)
        .offset(offset ?? 0)
        .as('page');
      const rows = await db
        .select({ ...page._.selectedFields, cover: COVER })
        .from(page)
        .orderBy(desc(page.updatedAt), page.id);
      return rows.map(({ ownerId, target, ...row }) => ({
        ...row,
        targetHeightMm: target?.size.heightMm ?? null,
        mine: ownerId === userId,
      }));
    },

    async get(id: string): Promise<Result<Work>> {
      const row = await find(id);
      return row ? done(await withParts(row)) : refuse('not_found');
    },

    /**
     * 同じ ID の送り直しは、まだ直していない自分の作品なら、同じ行に書き直す。
     * 作品の数は先に数えるので、同時に登録すると少し超えることがある
     */
    async create({ id, ...fields }: CreateWork): Promise<Result<Work>> {
      const [owned] = await db
        .select({ works: count() })
        .from(works)
        .where(and(own, ne(works.id, id)));
      if (!owned || owned.works >= LIMITS.worksPerPerson) return refuse('too_many_works');
      if (!(await takeRows(ROWS))) return refuse('daily_limit');
      const columns = toColumns(fields);
      const row: Row = {
        ...columns,
        id,
        ownerId: userId,
        visibility: 'private',
        status: 'waiting',
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      const [written] = await db
        .insert(works)
        .values(row)
        .onConflictDoUpdate({
          target: works.id,
          set: { ...columns, updatedAt: now },
          setWhere: sql`${own} AND ${works.version} = 1`,
        })
        .returning();
      return written ? done(await withParts(written)) : refuse('conflict');
    },

    async update(id: string, { version, ...fields }: UpdateWork): Promise<Result<Work>> {
      const before = await find(id);
      if (!before) return refuse('not_found');
      if (before.version !== version) return refuse('conflict');
      if (!(await takeRows(ROWS))) return refuse('daily_limit');
      const [row] = await db
        .update(works)
        .set({ ...toColumns(fields), version: sql`${works.version} + 1`, updatedAt: now })
        .where(and(eq(works.id, id), visible, eq(works.version, version)))
        .returning();
      if (row) return done(await withParts(row));
      // 確かめてから書くまでの間に、ほかの人が直したか、消したか、見えなくした
      return refuse((await find(id)) ? 'conflict' : 'not_found');
    },

    changeVisibility: (id: string, visibility: Visibility): Promise<Result<Work>> =>
      asOwner(
        id,
        () => ROWS,
        async () => {
          const [row] = await db
            .update(works)
            .set({ visibility })
            .where(and(eq(works.id, id), own))
            .returning();
          return row && withParts(row);
        },
      ),

    /** 版と写真は、DB のトリガーが同じ文の中で、消すか「外した写真」にする。R2 の写真は、その後に消す */
    async remove(id: string): Promise<Result<string>> {
      const removed = await asOwner(
        id,
        async () =>
          ROWS + ROWS_TO_MARK * (await photosOf(db, id)).length + (await rowsToRemove(db, id)),
        async () => {
          const [row] = await db
            .delete(works)
            .where(and(eq(works.id, id), own))
            .returning({ id: works.id });
          return row?.id;
        },
      );
      if (removed.ok) await discardPhotos();
      return removed;
    },
  };
}

function toColumns({ size, gauge, ...fields }: WorkFields) {
  return {
    name: fields.name,
    memo: fields.memo,
    sourceKind: fields.sourceKind,
    heightMm: size.heightMm,
    widthMm: size.widthMm,
    depthMm: size.depthMm,
    yarns: fields.yarns,
    hookSize: fields.hookSize,
    gaugeStitchMm: gauge.stitchMm,
    gaugeRoundMm: gauge.roundMm,
    target: fields.target,
  };
}

function toFields(row: Row, userId: string): Omit<Work, 'photos' | 'latestVersion'> {
  return {
    id: row.id,
    name: row.name,
    memo: row.memo,
    sourceKind: row.sourceKind,
    size: { heightMm: row.heightMm, widthMm: row.widthMm, depthMm: row.depthMm },
    yarns: row.yarns,
    hookSize: row.hookSize,
    gauge: { stitchMm: row.gaugeStitchMm, roundMm: row.gaugeRoundMm },
    target: row.target,
    status: row.status,
    visibility: row.visibility,
    mine: row.ownerId === userId,
    version: row.version,
    updatedAt: row.updatedAt,
  };
}
