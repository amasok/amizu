import { LOGIN } from '@amizu/contract';
import { and, count, eq, gt, ne } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { COUNTING } from '../db/daily-usage.ts';
import { sessions, users } from '../db/schema.ts';
import { isAllowed } from './allowed.ts';
import { periodsAt, rowsCount, take } from './counts.ts';
import { hashToken, randomToken } from './secrets.ts';

const DAY = 24 * 60 * 60 * 1000;
/** 最後に使ってから切れるまで */
const IDLE = 30 * DAY;
/** ログインしてから切れるまで */
export const LONGEST = 180 * DAY;

/** セッションを始めるときに書く行 (足す・前のものを消す) */
export const ROWS_TO_START = 2;

export interface ActiveSession {
  tokenHash: string;
  userId: string;
  email: string;
  startedAt: number;
}

/** ログインしたばかりか。置き忘れた端末から、パスキーやトークンを足されないようにするため */
export const isFresh = ({ startedAt }: ActiveSession, now: number) =>
  now < startedAt + LOGIN.freshMinutes * 60 * 1000;

const expiryOf = (startedAt: number, usedAt: number) =>
  Math.min(startedAt + LONGEST, usedAt + IDLE);

/** 新しいセッションを始め、Cookie に入れる乱数を返す。同じブラウザの前のセッションは消す */
export async function startSession(
  d1: D1Database,
  userId: string,
  previousToken: string | undefined,
  now: number,
): Promise<string> {
  const token = randomToken();
  const db = drizzle(d1);
  const insert = db.insert(sessions).values({
    tokenHash: await hashToken(token),
    userId,
    startedAt: now,
    usedAt: now,
    expiresAt: expiryOf(now, now),
  });
  if (previousToken === undefined) await insert;
  else await db.batch([insert, removal(d1, await hashToken(previousToken))]);
  return token;
}

/** 使えるセッションを探す。許可の一覧から外れた人のものは、期限の中でも使えない */
export async function findSession(
  env: Env,
  token: string | undefined,
  now: number,
): Promise<ActiveSession | null> {
  if (token === undefined) return null;
  const tokenHash = await hashToken(token);
  const db = drizzle(env.DB);
  const [found] = await db
    .select({
      userId: users.id,
      email: users.email,
      startedAt: sessions.startedAt,
      usedAt: sessions.usedAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)));
  if (!found || !isAllowed(env.ALLOWED_EMAILS, found.email)) return null;
  const { usedAt, ...session } = found;

  // 使った日を延ばすのは 1 日 1 回まで。枠を使い切っていれば延ばさず、そのまま使わせる
  const today = periodsAt(now).day.name;
  if (
    periodsAt(usedAt).day.name < today &&
    (await take(env.DB, [rowsCount(env.LOGIN_ROW_LIMIT, now, COUNTING + 1)]))
  ) {
    await db
      .update(sessions)
      .set({ usedAt: now, expiresAt: expiryOf(session.startedAt, now) })
      .where(and(eq(sessions.tokenHash, tokenHash), eq(sessions.usedAt, usedAt)));
  }
  return { ...session, tokenHash };
}

/** ログアウトは、枠を使い切っていても必ず行う。消すのは、数えて足した行だけなので、増え続けない */
export async function endSession(env: Env, token: string, now: number): Promise<void> {
  const tokenHash = await hashToken(token);
  const [found] = await drizzle(env.DB)
    .select({ tokenHash: sessions.tokenHash })
    .from(sessions)
    .where(eq(sessions.tokenHash, tokenHash));
  if (!found) return;
  await take(env.DB, [rowsCount(env.LOGIN_ROW_LIMIT, now, COUNTING + 1)]);
  await removal(env.DB, tokenHash);
}

/**
 * 同じ人の、ほかの端末のセッションを全部消す。ログアウトと同じく、枠を使い切っていても必ず行う。
 * 数えた後にログインしたものも消す。その 1 行は、ログインのときに数えてある (ROWS_TO_START)
 */
export async function endOtherSessions(
  env: Env,
  { userId, tokenHash }: ActiveSession,
  now: number,
): Promise<void> {
  const db = drizzle(env.DB);
  const others = and(eq(sessions.userId, userId), ne(sessions.tokenHash, tokenHash));
  const [found] = await db.select({ rows: count() }).from(sessions).where(others);
  if (!found || found.rows === 0) return;
  await take(env.DB, [rowsCount(env.LOGIN_ROW_LIMIT, now, COUNTING + found.rows)]);
  await db.delete(sessions).where(others);
}

const removal = (d1: D1Database, tokenHash: string) =>
  drizzle(d1).delete(sessions).where(eq(sessions.tokenHash, tokenHash));
