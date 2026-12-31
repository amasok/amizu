import {
  type SaveVersion,
  saveVersionSchema,
  type Status,
  type Version,
  VERSION_LIMITS,
  type Work,
} from '@amizu/contract';
import type { Pattern } from '@amizu/pattern';
import { and, count, desc, eq, exists, isNull, sql } from 'drizzle-orm';
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import { COUNTING, type TakeRows } from '../db/daily-usage.ts';
import { patternStorage, patternVersions as versions, works } from '../db/schema.ts';
import { done, type Refusal, refuse, type Result } from '../works/result.ts';
import { visibleTo } from '../works/visible.ts';

/** D1 (SQLite) が場所を取る単位。小さい版でも、おおよそこの単位で場所を使う */
const PAGE = 4096;
const HOUR = 60 * 60 * 1000;

/** D1 に書く行の数。apps/worker/test/daily-limit.test.ts で測る */
const ROWS = {
  /** 版・合計・作品の状態 */
  save: 3,
  /** 版の印・作品の状態 */
  confirm: 2,
} as const;

const FIELDS = {
  number: versions.number,
  reason: versions.reason,
  tokenId: versions.tokenId,
  tokenName: versions.tokenName,
  createdAt: versions.createdAt,
  confirmedAt: versions.confirmedAt,
};
const toVersion = ({
  tokenId,
  tokenName,
  ...row
}: Pick<typeof versions.$inferSelect, keyof typeof FIELDS>): Version => ({
  ...row,
  by: tokenId === null ? 'person' : 'agent',
  agentName: tokenName,
});
const at = (workId: string, number: number) =>
  and(eq(versions.workId, workId), eq(versions.number, number));

/** いちばん新しい版。作品が見えるかは、呼ぶ側が確かめる */
export async function latestOf(
  db: DrizzleD1Database,
  workId: string,
): Promise<Work['latestVersion']> {
  const [latest] = await db
    .select({ number: versions.number, createdAt: versions.createdAt })
    .from(versions)
    .where(eq(versions.workId, workId))
    .orderBy(desc(versions.number))
    .limit(1);
  return latest ?? null;
}

/**
 * 署名付き URL の絵のもとになる版。だれかは確かめず、作品と版が残っているかだけを見る。
 * 返すのは、保存した JSON の文字列のまま
 */
export async function patternText(
  d1: D1Database,
  workId: string,
  number: number,
): Promise<string | null> {
  const [row] = await drizzle(d1)
    .select({ pattern: versions.pattern })
    .from(versions)
    .innerJoin(works, eq(works.id, versions.workId))
    .where(at(workId, number));
  return row?.pattern ?? null;
}

/** 作品と一緒に版を消すときに書く行 (版ごとに 1 行と、合計) */
export async function rowsToRemove(db: DrizzleD1Database, workId: string): Promise<number> {
  const [saved] = await db
    .select({ versions: count() })
    .from(versions)
    .where(eq(versions.workId, workId));
  return saved && saved.versions > 0 ? saved.versions + 1 : 0;
}

export interface PatternStorage {
  d1: D1Database;
  /** 編み図の合計の上限 (バイト)。アプリ全体で数える */
  limit: number;
}

export interface Author {
  userId: string;
  /** エージェントが使っているトークンの ID。ログインした人なら null */
  tokenId: string | null;
  /** そのトークンの名前。版に写して、トークンを消した後も残す */
  tokenName: string | null;
}

export type SaveResult = Result<Version> | { ok: false; reason: 'invalid_request' };

/** 作品と、選んだ版 */
export interface Found {
  status: Status;
  /** いまの版の番号。版がなければ 0 */
  latest: number;
  /** 登録してある高さ (mm) */
  heights: { target: number | null; size: number | null };
  /** `pattern` は、保存した JSON の文字列のまま。`parsePattern` を通ったものだけが入っている */
  saved: { version: Version; pattern: string } | null;
}

/** `author` から見た編み図の版。見える作品なら、だれが作ったものでも書ける */
export function patternStore(
  { d1, limit }: PatternStorage,
  author: Author,
  now: () => number,
  takeRows: TakeRows,
) {
  const db = drizzle(d1);
  const visible = visibleTo(author.userId);
  const latestNumber = (workId: string) =>
    sql`(SELECT coalesce(max(${versions.number}), 0) FROM ${versions} WHERE ${versions.workId} = ${workId})`;

  /** 見える作品の、いまの版の番号。版がなければ 0、見えなければ null */
  async function currentNumber(workId: string): Promise<number | null> {
    const [work] = await db
      .select({ number: sql<number>`${latestNumber(workId)}` })
      .from(works)
      .where(and(eq(works.id, workId), visible));
    return work?.number ?? null;
  }

  /** 足せない理由。足せるなら null。版は続けてしか足せないので、足す文の中では数を確かめ直さない */
  async function refusalToSave(workId: string, base: number): Promise<Refusal | null> {
    const current = await currentNumber(workId);
    if (current === null) return 'not_found';
    if (current !== base) return 'conflict';
    if (base >= VERSION_LIMITS.perWork) return 'too_many_versions';
    // 番号は続いているので、上限の数だけ前の 1 行を見れば足りる
    const [earlier] = await db
      .select({ createdAt: versions.createdAt })
      .from(versions)
      .where(at(workId, base + 1 - VERSION_LIMITS.perHour));
    return earlier && earlier.createdAt > now() - HOUR ? 'too_many_requests' : null;
  }

  /** 確定できない理由。できるなら null */
  async function refusalToConfirm(workId: string, number: number): Promise<Refusal | null> {
    const current = await currentNumber(workId);
    if (current === null || number > current) return 'not_found';
    return number < current ? 'newer_version' : null;
  }

  /** 見える作品と、その `number` の版。省けば、いちばん新しい版 */
  async function find(workId: string, number?: number): Promise<Result<Found>> {
    const latest = latestNumber(workId);
    const [row] = await db
      .select({
        status: works.status,
        heightMm: works.heightMm,
        target: works.target,
        latest: sql<number>`${latest}`,
        version: FIELDS,
        pattern: versions.pattern,
      })
      .from(works)
      .leftJoin(versions, and(eq(versions.workId, works.id), eq(versions.number, number ?? latest)))
      .where(and(eq(works.id, workId), visible));
    if (!row) return refuse('not_found');
    const { status, version, pattern, heightMm, target } = row;
    const saved = version && pattern !== null ? { version: toVersion(version), pattern } : null;
    const heights = { target: target?.size.heightMm ?? null, size: heightMm };
    return done({ status, latest: row.latest, heights, saved });
  }

  return {
    find,

    /** 新しい順 */
    async list(workId: string): Promise<Result<Version[]>> {
      if ((await currentNumber(workId)) === null) return refuse('not_found');
      const rows = await db
        .select(FIELDS)
        .from(versions)
        .where(eq(versions.workId, workId))
        .orderBy(desc(versions.number));
      return done(rows.map(toVersion));
    },

    /** `pattern` は、保存した JSON の文字列のまま返す。サーバーでは読み直さない */
    async get(
      workId: string,
      number: number,
    ): Promise<Result<{ version: Version; pattern: string }>> {
      const found = await find(workId, number);
      return found.ok && found.value.saved ? done(found.value.saved) : refuse('not_found');
    },

    /**
     * 確かめた編み図を、`base` の次の版として足す。作品は「確認中」になる (DB のトリガー)。
     * 元の版と合計の上限は、足す文の中でも確かめるので、同時に来ても片方だけが通る
     */
    async save(
      workId: string,
      { pattern: checked, ...input }: SaveVersion & { pattern: Pattern },
    ): Promise<SaveResult> {
      const parsed = saveVersionSchema.safeParse(input);
      if (!parsed.success) return { ok: false, reason: 'invalid_request' };
      const { base, reason } = parsed.data;
      const refusal = await refusalToSave(workId, base);
      if (refusal) return refuse(refusal);

      const { userId, tokenId, tokenName } = author;
      const pattern = JSON.stringify(checked);
      const size = new TextEncoder().encode(reason + (tokenName ?? '') + pattern).byteLength;
      const bytes = Math.ceil(size / PAGE) * PAGE;
      const [storage] = await db.select({ bytes: patternStorage.bytes }).from(patternStorage);
      if (!storage || !(storage.bytes + bytes <= limit)) return refuse('pattern_storage_full');
      if (!(await takeRows(COUNTING + ROWS.save))) return refuse('daily_limit');
      const number = base + 1;
      const createdAt = now();
      const written = await db.all(sql`
        INSERT INTO pattern_versions
          (work_id, number, reason, author_id, token_id, token_name, created_at, bytes, pattern)
        SELECT ${works.id}, ${number}, ${reason}, ${userId}, ${tokenId}, ${tokenName},
          ${createdAt}, ${bytes}, ${pattern}
        FROM ${works}
        WHERE ${works.id} = ${workId} AND ${visible} AND ${latestNumber(workId)} = ${base}
          AND (SELECT bytes FROM pattern_storage) + ${bytes} <= ${limit}
        ON CONFLICT DO NOTHING
        RETURNING number`);
      if (written.length === 0) {
        return refuse((await refusalToSave(workId, base)) ?? 'pattern_storage_full');
      }
      return done(toVersion({ number, reason, tokenId, tokenName, createdAt, confirmedAt: null }));
    },

    /** いちばん新しい版を確定する。人だけができる。もう確定した版なら、そのまま返す */
    async confirm(workId: string, number: number): Promise<Result<Version>> {
      if (author.tokenId !== null) return refuse('forbidden');
      const refusal = await refusalToConfirm(workId, number);
      if (refusal) return refuse(refusal);
      const [before] = await db.select(FIELDS).from(versions).where(at(workId, number));
      if (before && before.confirmedAt !== null) return done(toVersion(before));
      if (!(await takeRows(COUNTING + ROWS.confirm))) return refuse('daily_limit');
      const inVisibleWork = exists(
        db
          .select({ one: sql`1` })
          .from(works)
          .where(and(eq(works.id, workId), visible)),
      );
      const [confirmed] = await db
        .update(versions)
        .set({ confirmedAt: now() })
        .where(
          and(
            at(workId, number),
            isNull(versions.confirmedAt),
            eq(versions.number, latestNumber(workId)),
            inVisibleWork,
          ),
        )
        .returning(FIELDS);
      if (confirmed) return done(toVersion(confirmed));
      // 確かめてから書くまでの間に、新しい版ができたか、見えなくなったか、ほかの人が確定した
      const [after] = await db.select(FIELDS).from(versions).where(at(workId, number));
      const late = await refusalToConfirm(workId, number);
      return late || !after ? refuse(late ?? 'not_found') : done(toVersion(after));
    },
  };
}
