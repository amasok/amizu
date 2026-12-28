import { and, eq, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { loginCounts } from '../db/schema.ts';

interface Period {
  name: string;
  endsAt: number;
}

/** 数える期間。Resend と D1 の枠に合わせて、UTC で区切る */
export function periodsAt(now: number): Record<'hour' | 'day' | 'month', Period> {
  const date = new Date(now);
  const iso = date.toISOString();
  const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()];
  return {
    hour: { name: iso.slice(0, 13), endsAt: Date.UTC(year, month, day, date.getUTCHours() + 1) },
    day: { name: iso.slice(0, 10), endsAt: Date.UTC(year, month, day + 1) },
    month: { name: iso.slice(0, 7), endsAt: Date.UTC(year, month + 1) },
  };
}

export interface Count {
  name: string;
  period: Period;
  amount: number;
  limit: number;
}

/**
 * すべての数を、まとめて増やす。1 つでも上限を超えるなら、何も書かずに false を返す。
 * 上限が読めないときも断る。1 つの文なので、同時に来ても上限を超えない
 */
export async function take(d1: D1Database, counts: Count[]): Promise<boolean> {
  if (!counts.every(({ amount, limit }) => amount <= limit)) return false;
  const rows = counts.map(
    ({ name, period, amount }) =>
      sql`SELECT ${name} AS name, ${period.name} AS period, ${amount} AS amount, ${period.endsAt} AS expires_at`,
  );
  const full = counts.map(({ name, period, amount, limit }) =>
    and(
      eq(loginCounts.name, name),
      eq(loginCounts.period, period.name),
      sql`${loginCounts.amount} > ${limit - amount}`,
    ),
  );
  const taken = await drizzle(d1)
    .insert(loginCounts)
    .select(
      sql`SELECT * FROM (${sql.join(rows, sql` UNION ALL `)})
        WHERE NOT EXISTS (SELECT 1 FROM ${loginCounts} WHERE ${or(...full)})`,
    )
    .onConflictDoUpdate({
      target: [loginCounts.name, loginCounts.period],
      set: { amount: sql`${loginCounts.amount} + excluded.amount` },
    })
    .returning({ name: loginCounts.name });
  return taken.length > 0;
}

/** ログインのために書く行。作品の行とは別の枠で、アプリ全体の 1 日 (UTC) ごとに数える */
export const rowsCount = (limit: string | undefined, now: number, amount: number): Count => ({
  name: 'rows',
  period: periodsAt(now).day,
  amount,
  limit: Number(limit || NaN),
});
