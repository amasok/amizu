import { LOGIN } from '@amizu/contract';
import { and, count, eq, gt, lt, ne, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { emailCodes } from '../db/schema.ts';
import { isAllowed } from './allowed.ts';
import { periodsAt, rowsCount, take } from './counts.ts';
import { sign } from './secrets.ts';

const LIFETIME = LOGIN.codeMinutes * 60 * 1000;
const MAX_FAILURES = 5;
/** 1 つのアドレスに、1 時間に送る数 */
const MAILS_PER_HOUR = 5;
/** 1 つのアドレスで、同時に使える番号。申し込んだブラウザごとに 1 つ */
const CODES_PER_ADDRESS = 5;
/**
 * 数える 6 行 (行、宛先の時・日・月、全体の日・月) と、番号の 1 行。
 * 間違えた回数の 5 行と、使って消す 1 行も、ここで先に数える。
 * 番号を確かめるときに数えると、許可したアドレスかどうかで手順が変わるため
 */
const ROWS = 6 + 1 + MAX_FAILURES + 1;

/** 1 つのアドレスに送れる数。全体の半分までにして、1 人の分が尽きても、ほかの人に届くようにする */
const shareOf = (limit: string) => Math.max(1, Math.floor(Number(limit) / 2));

/** 番号を申し込んだ人。`browser` は、そのブラウザの Cookie に入れた乱数 */
export interface Applicant {
  email: string;
  browser: string;
}

/** 番号の行。ほかのブラウザの申し込みと確かめは、別の行になる */
const rowId = (env: Env, { email, browser }: Applicant) =>
  sign(env.LOGIN_KEY, 'code-row', [browser, email]);
const hmacOf = (env: Env, { email, browser }: Applicant, code: string) =>
  sign(env.LOGIN_KEY, 'code', [browser, email, code]);

const alive = (now: number) =>
  and(lt(emailCodes.failures, MAX_FAILURES), gt(emailCodes.expiresAt, now));

/**
 * 許可したアドレスなら、番号を作って送る。応答を返した後に呼ぶ。
 * 許可していないアドレスと、上限に届いたときは、D1 に何も書かない
 */
export async function sendCode(
  env: Env,
  applicant: Applicant,
  now: number,
  mail: (code: string) => Promise<void>,
): Promise<void> {
  const { email } = applicant;
  if (!isAllowed(env.ALLOWED_EMAILS, email)) return;
  const db = drizzle(env.DB);
  const id = await rowId(env, applicant);
  const others = db
    .select({ codes: count() })
    .from(emailCodes)
    .where(and(eq(emailCodes.email, email), ne(emailCodes.id, id), alive(now)));
  // 古い番号を消して空けると、ほかの人の申し込みで本人の番号が消えるので、新しいほうを断る
  const [other] = await others;
  if (!other || other.codes >= CODES_PER_ADDRESS) return;
  const { hour, day, month } = periodsAt(now);
  const mails = { name: 'mail', amount: 1 };
  const toOne = { name: `mail:${email}`, amount: 1 };
  const { MAIL_DAILY_LIMIT, MAIL_MONTHLY_LIMIT } = env;
  const taken = await take(env.DB, [
    rowsCount(env.LOGIN_ROW_LIMIT, now, ROWS),
    { ...toOne, period: hour, limit: MAILS_PER_HOUR },
    { ...toOne, period: day, limit: shareOf(MAIL_DAILY_LIMIT) },
    { ...toOne, period: month, limit: shareOf(MAIL_MONTHLY_LIMIT) },
    { ...mails, period: day, limit: Number(MAIL_DAILY_LIMIT) },
    { ...mails, period: month, limit: Number(MAIL_MONTHLY_LIMIT) },
  ]);
  if (!taken) return;
  const code = randomCode();
  const written = await db.all(sql`
    INSERT INTO email_codes (id, email, code_hmac, failures, expires_at)
    SELECT ${id}, ${email}, ${await hmacOf(env, applicant, code)}, 0, ${now + LIFETIME}
    WHERE ${others} < ${CODES_PER_ADDRESS}
    ON CONFLICT (id) DO UPDATE
      SET code_hmac = excluded.code_hmac, failures = 0, expires_at = excluded.expires_at
    RETURNING id`);
  if (written.length > 0) await mail(code);
}

/** 合っていた番号 */
export interface MatchedCode {
  id: string;
  codeHmac: string;
}

const usable = (id: string, now: number) => and(eq(emailCodes.id, id), alive(now));

/**
 * 番号が合っているか。合っていても、まだ使い終えない (`spendCode`)。間違いは、申し込んだブラウザごとに数える。
 * 1 つのまとまりで行うので、同時に確かめても 5 回を超えて試せない
 */
export async function matchCode(
  env: Env,
  applicant: Applicant,
  code: string,
  now: number,
): Promise<MatchedCode | null> {
  const id = await rowId(env, applicant);
  const codeHmac = await hmacOf(env, applicant, code);
  const db = drizzle(env.DB);
  const [, matched] = await db.batch([
    db
      .update(emailCodes)
      .set({ failures: sql`${emailCodes.failures} + 1` })
      .where(and(usable(id, now), ne(emailCodes.codeHmac, codeHmac))),
    db
      .select({ id: emailCodes.id })
      .from(emailCodes)
      .where(and(usable(id, now), eq(emailCodes.codeHmac, codeHmac))),
  ]);
  return matched.length > 0 ? { id, codeHmac } : null;
}

/** 合っていた番号を使い終える。同時に来ても、true を返すのは 1 回だけ */
export async function spendCode(
  d1: D1Database,
  { id, codeHmac }: MatchedCode,
  now: number,
): Promise<boolean> {
  const spent = await drizzle(d1)
    .delete(emailCodes)
    .where(and(usable(id, now), eq(emailCodes.codeHmac, codeHmac)))
    .returning({ id: emailCodes.id });
  return spent.length > 0;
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
