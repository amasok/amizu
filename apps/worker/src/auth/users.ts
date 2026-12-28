import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { users } from '../db/schema.ts';

/** 利用者の ID を返す。初めての人なら行を作る。同時に来ても、メールアドレスの一意の制約で 1 行になる */
export async function userIdOf(d1: D1Database, email: string, now: number): Promise<string> {
  const db = drizzle(d1);
  const find = async () =>
    (await db.select({ id: users.id }).from(users).where(eq(users.email, email)))[0]?.id;
  const known = await find();
  if (known !== undefined) return known;
  await db
    .insert(users)
    .values({ id: crypto.randomUUID(), email, createdAt: now })
    .onConflictDoNothing({ target: users.email });
  const created = await find();
  if (created === undefined) throw new Error('user_not_created');
  return created;
}
