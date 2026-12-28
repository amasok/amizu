import { LOGIN } from '@amizu/contract';
import { and, eq, gt, lt, ne, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { emailCodes } from '../db/schema.ts';
import { isAllowed } from './allowed.ts';
import { periodsAt, rowsCount, take } from './counts.ts';
import { sign } from './secrets.ts';

const LIFETIME = LOGIN.codeMinutes * 60 * 1000;
const MAX_FAILURES = 5;
const MAILS_PER_ADDRESS = 5;
/**
 * 数える 4 行 (行・宛先・日・月) と、番号の 1 行。
 * 間違えた回数の 5 行と、使って消す 1 行も、ここで先に数える。
 * 番号を確かめるときに数えると、許可したアドレスかどうかで手順が変わるため
 */
const ROWS = 4 + 1 + MAX_FAILURES + 1;

/**
 * 許可したアドレスなら、番号を作って送る。応答を返した後に呼ぶ。
 * 許可していないアドレスと、上限に届いたときは、D1 に何も書かない
 */
export async function sendCode(
  env: Env,
  email: string,
  now: number,
  mail: (code: string) => Promise<void>,
): Promise<void> {
  if (!isAllowed(env.ALLOWED_EMAILS, email)) return;
  const { hour, day, month } = periodsAt(now);
  const taken = await take(env.DB, [
    rowsCount(env.LOGIN_ROW_LIMIT, now, ROWS),
    { name: `mail:${email}`, period: hour, amount: 1, limit: MAILS_PER_ADDRESS },
    { name: 'mail', period: day, amount: 1, limit: Number(env.MAIL_DAILY_LIMIT) },
    { name: 'mail', period: month, amount: 1, limit: Number(env.MAIL_MONTHLY_LIMIT) },
  ]);
  if (!taken) return;
  const code = randomCode();
  const row = {
    codeHmac: await sign(env.LOGIN_KEY, 'code', [email, code]),
    failures: 0,
    expiresAt: now + LIFETIME,
  };
  await drizzle(env.DB)
    .insert(emailCodes)
    .values({ email, ...row })
    .onConflictDoUpdate({ target: emailCodes.email, set: row });
  await mail(code);
}

/**
 * 番号が合っていれば、使い終えて true を返す。間違いは回数に数える。
 * 1 つのまとまりで行うので、同時に確かめても 1 回だけ通り、5 回を超えて試せない
 */
export async function consumeCode(
  env: Env,
  email: string,
  code: string,
  now: number,
): Promise<boolean> {
  const codeHmac = await sign(env.LOGIN_KEY, 'code', [email, code]);
  const db = drizzle(env.DB);
  const usable = and(
    eq(emailCodes.email, email),
    lt(emailCodes.failures, MAX_FAILURES),
    gt(emailCodes.expiresAt, now),
  );
  const [, used] = await db.batch([
    db
      .update(emailCodes)
      .set({ failures: sql`${emailCodes.failures} + 1` })
      .where(and(usable, ne(emailCodes.codeHmac, codeHmac))),
    db
      .delete(emailCodes)
      .where(and(usable, eq(emailCodes.codeHmac, codeHmac)))
      .returning({ email: emailCodes.email }),
  ]);
  return used.length > 0;
}

function randomCode(): string {
  const count = 10 ** LOGIN.codeDigits;
  // 余りで偏らないように、割り切れる範囲の外は引き直す
  const limit = Math.floor(2 ** 32 / count) * count;
  for (;;) {
    const [value = limit] = crypto.getRandomValues(new Uint32Array(1));
    if (value < limit) return String(value % count).padStart(LOGIN.codeDigits, '0');
  }
}
