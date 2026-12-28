import { inArray, lte, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { COUNTING } from '../db/daily-usage.ts';
import { emailCodes, loginCounts, sessions, usedChallenges } from '../db/schema.ts';
import { rowsCount, take } from './counts.ts';

/** 1 つの表から、一度に消す行 */
const AT_ONCE = 10;

/**
 * 期限が切れた番号・セッション・使用済みの challenge・数を、少しずつ消す。ログインのたびに、応答の後で呼ぶ。
 * 1 回のログインで増える行より多く消すので、溜まり続けない
 */
export async function discardExpired(env: Env, now: number): Promise<void> {
  const db = drizzle(env.DB);
  const tables = [emailCodes, sessions, usedChallenges, loginCounts] as const;
  const due = tables.map(
    (table) =>
      sql`(SELECT count(*) FROM (SELECT 1 FROM ${table} WHERE ${lte(table.expiresAt, now)} LIMIT ${AT_ONCE}))`,
  );
  const [found] = await db.all<{ rows: number }>(sql`SELECT ${sql.join(due, sql` + `)} AS rows`);
  if (!found || found.rows === 0) return;
  if (!(await take(env.DB, [rowsCount(env.LOGIN_ROW_LIMIT, now, COUNTING + found.rows)]))) return;

  const { name, period } = loginCounts;
  await db.batch([
    db
      .delete(emailCodes)
      .where(
        inArray(
          emailCodes.email,
          db
            .select({ email: emailCodes.email })
            .from(emailCodes)
            .where(lte(emailCodes.expiresAt, now))
            .limit(AT_ONCE),
        ),
      ),
    db
      .delete(sessions)
      .where(
        inArray(
          sessions.tokenHash,
          db
            .select({ tokenHash: sessions.tokenHash })
            .from(sessions)
            .where(lte(sessions.expiresAt, now))
            .limit(AT_ONCE),
        ),
      ),
    db
      .delete(usedChallenges)
      .where(
        inArray(
          usedChallenges.value,
          db
            .select({ value: usedChallenges.value })
            .from(usedChallenges)
            .where(lte(usedChallenges.expiresAt, now))
            .limit(AT_ONCE),
        ),
      ),
    db
      .delete(loginCounts)
      .where(
        sql`(${name}, ${period}) IN ${db
          .select({ name, period })
          .from(loginCounts)
          .where(lte(loginCounts.expiresAt, now))
          .limit(AT_ONCE)}`,
      ),
  ]);
}
