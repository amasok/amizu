import { lte, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { dailyUsage } from './schema.ts';

/** これから D1 に書く行を使う。上限を超えるなら、何も書かずに false を返す */
export type TakeRows = (rows: number) => Promise<boolean>;

/** 使った行を数えるために書く 1 行 */
export const COUNTING = 1;

/**
 * 書く前に、アプリ全体の 1 日 (UTC) の行から `rows` を使う。上限が読めないときも断る。
 * @param rows `COUNTING` も含める
 */
export async function takeRows(
  d1: D1Database,
  limit: number,
  now: number,
  rows: number,
): Promise<boolean> {
  if (!(rows <= limit)) return false;
  const total = sql`${dailyUsage.rowsWritten} + ${rows}`;
  const taken = await drizzle(d1)
    .insert(dailyUsage)
    .values({ day: new Date(now).toISOString().slice(0, 10), rowsWritten: rows })
    .onConflictDoUpdate({
      target: dailyUsage.day,
      set: { rowsWritten: total },
      setWhere: lte(total, limit),
    })
    .returning({ rows: dailyUsage.rowsWritten });
  return taken.length > 0;
}
