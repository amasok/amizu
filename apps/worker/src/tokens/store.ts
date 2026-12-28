import {
  type CreateToken,
  type CreatedToken,
  type Scope,
  TOKEN,
  type Token,
} from '@amizu/contract';
import { and, asc, eq, gt, type SQL, sql } from 'drizzle-orm';
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import { isAllowed } from '../auth/allowed.ts';
import { periodsAt, rowsCount, take } from '../auth/counts.ts';
import { hashToken, randomToken } from '../auth/secrets.ts';
import { COUNTING } from '../db/daily-usage.ts';
import { tokens, users } from '../db/schema.ts';

const LIFETIME = TOKEN.days * 24 * 60 * 60 * 1000;
/** 漏れたときに、何の秘密かを見分けて探せるように、決まった文字から始める */
const PREFIX = 'amizu_';
const SHAPE = /^amizu_[\w-]{43}$/;

const FIELDS = {
  id: tokens.id,
  name: tokens.name,
  scope: tokens.scope,
  expiresAt: tokens.expiresAt,
  lastUsedAt: tokens.lastUsedAt,
};

/** 期限が切れたものも、止まったわけが分かるように、しばらく返す */
export const tokensOf = (d1: D1Database, userId: string): Promise<Token[]> =>
  drizzle(d1)
    .select(FIELDS)
    .from(tokens)
    .where(eq(tokens.userId, userId))
    .orderBy(asc(tokens.createdAt), tokens.id);

/** 数の上限を 1 文の中で確かめて足す。上限に届いていれば null。`secret` は、ここでしか返さない */
export async function createToken(
  d1: D1Database,
  userId: string,
  { name, scope }: CreateToken,
  now: number,
): Promise<CreatedToken | null> {
  const secret = PREFIX + randomToken();
  const id = crypto.randomUUID();
  const expiresAt = now + LIFETIME;
  const added = await drizzle(d1).all(sql`
    INSERT INTO tokens (token_hash, id, user_id, name, scope, created_at, expires_at)
    SELECT ${await hashToken(secret)}, ${id}, ${userId}, ${name}, ${scope}, ${now}, ${expiresAt}
    WHERE (SELECT count(*) FROM tokens WHERE user_id = ${userId} AND expires_at > ${now})
      < ${TOKEN.perPerson}
    RETURNING id`);
  return added.length > 0 ? { id, name, scope, expiresAt, lastUsedAt: null, secret } : null;
}

/**
 * 自分のトークンを止める。なければ false。
 * 枠を使い切っていても必ず行う。消すのは、数えて足した行だけなので、増え続けない
 */
export async function revokeToken(
  env: Env,
  userId: string,
  id: string,
  now: number,
): Promise<boolean> {
  const db = drizzle(env.DB);
  const own = and(eq(tokens.id, id), eq(tokens.userId, userId));
  const found = await db.select({ id: tokens.id }).from(tokens).where(own);
  if (found.length === 0) return false;
  await take(env.DB, [rowsCount(env.LOGIN_ROW_LIMIT, now, COUNTING + 1)]);
  await db.delete(tokens).where(own);
  return true;
}

export interface TokenOwner {
  tokenId: string;
  tokenName: string;
  scope: Scope;
  userId: string;
}

const ownerOf = (db: DrizzleD1Database, same: SQL, now: number) =>
  db
    .select({
      tokenId: tokens.id,
      tokenName: tokens.name,
      scope: tokens.scope,
      userId: tokens.userId,
      email: users.email,
      lastUsedAt: tokens.lastUsedAt,
    })
    .from(tokens)
    .innerJoin(users, eq(users.id, tokens.userId))
    .where(and(same, gt(tokens.expiresAt, now)));

/** トークンを確かめる文を 1 回組み立てて、起動した直後の要求のために、コードを読み込ませておく。D1 には送らない */
export function warmUpTokens(): void {
  ownerOf(drizzle(null as unknown as D1Database), eq(tokens.tokenHash, ''), 0).toSQL();
  periodsAt(0);
}

/**
 * 使えるトークンの持ち主。許可の一覧から外れた人のものは、期限の中でも使えない。
 * 間違ったトークンでは、D1 に書かない
 */
export async function findTokenOwner(
  env: Env,
  secret: string,
  now: number,
): Promise<TokenOwner | null> {
  if (!SHAPE.test(secret)) return null;
  const same = eq(tokens.tokenHash, await hashToken(secret));
  const db = drizzle(env.DB);
  const [found] = await ownerOf(db, same, now);
  if (!found || !isAllowed(env.ALLOWED_EMAILS, found.email)) return null;

  // 使った日を残すのは 1 日 1 回まで。枠を使い切っていれば残さず、そのまま使わせる
  const today = periodsAt(now).day.name;
  const { tokenId, tokenName, scope, userId, lastUsedAt } = found;
  if (
    (lastUsedAt === null || periodsAt(lastUsedAt).day.name < today) &&
    (await take(env.DB, [rowsCount(env.LOGIN_ROW_LIMIT, now, COUNTING + 1)]))
  ) {
    await db
      .update(tokens)
      .set({ lastUsedAt: now })
      .where(and(same, sql`${tokens.lastUsedAt} IS ${lastUsedAt}`));
  }
  return { tokenId, tokenName, scope, userId };
}
