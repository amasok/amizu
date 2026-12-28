import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { users } from '../db/schema.ts';

/** 利用者を足すときに書く行 (行と、メールアドレスの索引) */
export const ROWS_TO_ADD_USER = 2;

export async function findUserId(d1: D1Database, email: string): Promise<string | undefined> {
  const found = await drizzle(d1)
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email));
  return found[0]?.id;
}

/** 初めての人の行を作り、ID を返す。同時に来ても、メールアドレスの一意の制約で 1 行になる */
export async function addUser(d1: D1Database, email: string, now: number): Promise<string> {
  await drizzle(d1)
    .insert(users)
    .values({ id: crypto.randomUUID(), email, createdAt: now })
    .onConflictDoNothing({ target: users.email });
  const id = await findUserId(d1, email);
  if (id === undefined) throw new Error('user_not_created');
  return id;
}
