import { lt, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { dailyUsage } from './schema.ts';

/**
 * 書く前に、アプリ全体の 1 日 (UTC) の回数を 1 つ使う。使い切っていれば、何も書かずに false を返す。
 * 上限が読めないときも断る
 */
export async function takeWrite(d1: D1Database, limit: number, now: number): Promise<boolean> {
  if (!(limit >= 1)) return false;
  const taken = await drizzle(d1)
    .insert(dailyUsage)
    .values({ day: new Date(now).toISOString().slice(0, 10), writes: 1 })
    .onConflictDoUpdate({
      target: dailyUsage.day,
      set: { writes: sql`${dailyUsage.writes} + 1` },
      setWhere: lt(dailyUsage.writes, limit),
    })
    .returning({ writes: dailyUsage.writes });
  return taken.length > 0;
}
