import {
  type CreateWork,
  LIMITS,
  type UpdateWork,
  type Visibility,
  type Work,
  type WorkFields,
  type WorkSummary,
} from '@amizu/contract';
import { and, count, desc, eq, ne, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { works } from '../db/schema.ts';

type Row = typeof works.$inferSelect;

/** 断った理由。見えない作品は、ない作品と同じ `not_found` にする */
export type Refusal = 'not_found' | 'forbidden' | 'conflict' | 'too_many_works' | 'daily_limit';
export type Result<T> = { ok: true; value: T } | { ok: false; reason: Refusal };

const done = <T>(value: T): Result<T> => ({ ok: true, value });
const refuse = (reason: Refusal): Result<never> => ({ ok: false, reason });

/**
 * 1 人の利用者から見た作品。権限は、ここの SQL の条件だけで決める。
 * @param takeWrite 1 日に書ける回数を 1 つ使う。使い切っていれば false
 */
export function workStore(
  d1: D1Database,
  userId: string,
  now: number,
  takeWrite: () => Promise<boolean>,
) {
  const db = drizzle(d1);
  const own = eq(works.ownerId, userId);
  const visible = or(own, eq(works.visibility, 'shared'));

  async function find(id: string): Promise<Row | undefined> {
    const rows = await db
      .select()
      .from(works)
      .where(and(eq(works.id, id), visible));
    return rows[0];
  }

  /** 作った人だけができる書き込み。確かめてから書くまでに変わっていても、`write` の条件で守る */
  async function asOwner<T>(id: string, write: () => Promise<T | undefined>): Promise<Result<T>> {
    const row = await find(id);
    if (!row) return refuse('not_found');
    if (row.ownerId !== userId) return refuse('forbidden');
    if (!(await takeWrite())) return refuse('daily_limit');
    const written = await write();
    return written === undefined ? refuse('not_found') : done(written);
  }

  return {
    async list(): Promise<WorkSummary[]> {
      const rows = await db
        .select({
          id: works.id,
          name: works.name,
          sourceKind: works.sourceKind,
          status: works.status,
          visibility: works.visibility,
          ownerId: works.ownerId,
          updatedAt: works.updatedAt,
        })
        .from(works)
        .where(visible)
        .orderBy(desc(works.updatedAt), works.id);
      return rows.map(({ ownerId, ...row }) => ({ ...row, mine: ownerId === userId }));
    },

    async get(id: string): Promise<Result<Work>> {
      const row = await find(id);
      return row ? done(toWork(row, userId)) : refuse('not_found');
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
      if (!(await takeWrite())) return refuse('daily_limit');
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
      return written ? done(toWork(written, userId)) : refuse('conflict');
    },

    async update(id: string, { version, ...fields }: UpdateWork): Promise<Result<Work>> {
      const before = await find(id);
      if (!before) return refuse('not_found');
      if (before.version !== version) return refuse('conflict');
      if (!(await takeWrite())) return refuse('daily_limit');
      const [row] = await db
        .update(works)
        .set({ ...toColumns(fields), version: sql`${works.version} + 1`, updatedAt: now })
        .where(and(eq(works.id, id), visible, eq(works.version, version)))
        .returning();
      if (row) return done(toWork(row, userId));
      // 確かめてから書くまでの間に、ほかの人が直したか、消したか、見えなくした
      return refuse((await find(id)) ? 'conflict' : 'not_found');
    },

    changeVisibility: (id: string, visibility: Visibility): Promise<Result<Work>> =>
      asOwner(id, async () => {
        const [row] = await db
          .update(works)
          .set({ visibility })
          .where(and(eq(works.id, id), own))
          .returning();
        return row && toWork(row, userId);
      }),

    remove: (id: string): Promise<Result<string>> =>
      asOwner(id, async () => {
        const [row] = await db
          .delete(works)
          .where(and(eq(works.id, id), own))
          .returning({ id: works.id });
        return row?.id;
      }),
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

function toWork(row: Row, userId: string): Work {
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
