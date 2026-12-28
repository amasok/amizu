import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { unstable_readConfig as readConfig } from 'wrangler';
import { mailDestination } from '../apps/worker/src/auth/mailer.ts';
import { readArguments } from './sample/seed.ts';

const config = fileURLToPath(new URL('../apps/worker/wrangler.jsonc', import.meta.url));
const local = readConfig({ config });
const environments = local.definedEnvironments ?? [];
const read = (env?: string) => (env === undefined ? local : readConfig({ config, env }));
const textOf = (env: string, name: string) => {
  const value = read(env).vars[name];
  return typeof value === 'string' ? value : '';
};

/** アプリ全体で 1 日に書いてよい行 (docs/design.md の「料金の守り」) */
const ROWS_PER_DAY = 3_000;
/** 写真の合計 (バイト) */
const PHOTO_BYTES = 1_000_000_000;
/** 編み図の合計 (バイト)。D1 の Free プランは、1 つの DB で 500 MB まで。残りは、ほかの表と索引の分 */
const PATTERN_BYTES = 400_000_000;
/** 本番と開発環境で送ってよいメール。Resend の枠を、ほかのアプリと分け合う */
const MAILS = { development: ['5', '50'], production: ['10', '200'] };
/** すべての環境の上限の合計 */
const total = (name: string) =>
  environments.reduce((sum, env) => sum + Number(textOf(env, name)), 0);

describe('デプロイ用の設定', () => {
  it('開発環境と本番がある', () => {
    expect(environments).toEqual(['development', 'production']);
  });

  it.each(environments)('%s では、手元のメールの受け皿を使えない', (env) => {
    const { vars } = read(env);
    const settings = { APP_ENV: textOf(env, 'APP_ENV') };
    expect(settings.APP_ENV).toBe(env);
    const localhost = new URL('http://localhost/');
    const sent = { ...settings, RESEND_API_KEY: 'x', MAIL_FROM: 'x@example.com' };
    expect(mailDestination(sent, localhost).url).toBe('https://api.resend.com/emails');
    // 鍵がなくても、受け皿には向かわずに断る
    expect(() => mailDestination(settings, localhost)).toThrow();
    // 手元だけの架空の値を引き継がない
    for (const name of ['ALLOWED_EMAILS', 'LOGIN_KEY', 'RESEND_API_KEY', 'MAIL_FROM']) {
      expect(vars).not.toHaveProperty(name);
    }
  });

  it('手元の設定のまま公開されても、受け皿を使わない', () => {
    const settings = { APP_ENV: 'local', RESEND_API_KEY: '', MAIL_FROM: '' };
    expect(mailDestination(settings, new URL('http://localhost:8787/')).url).toContain('127.0.0.1');
    expect(() => mailDestination(settings, new URL('https://amizu.example.com/'))).toThrow();
  });

  it.each(environments)('%s は、秘密の値がそろわないとデプロイできない', (env) => {
    expect(read(env).secrets?.required).toEqual([
      'ALLOWED_EMAILS',
      'LOGIN_KEY',
      'RESEND_API_KEY',
      'MAIL_FROM',
      'PHOTO_URL_KEY',
    ]);
  });

  it('パスキーのドメインは、環境ごとに 1 つに決めてある', () => {
    const origins = environments.map((env) => textOf(env, 'PASSKEY_ORIGINS'));
    expect(origins).toEqual(['https://amizu-dev.kounoco.net', 'https://amizu.kounoco.net']);
  });

  it.each(environments)('%s は、送るメールと、ログインを試せる回数に上限がある', (env) => {
    const mails = ['MAIL_DAILY_LIMIT', 'MAIL_MONTHLY_LIMIT'].map((name) => textOf(env, name));
    expect(mails).toEqual(MAILS[env as keyof typeof MAILS]);
    expect(read(env).ratelimits).toMatchObject([
      { name: 'LOGIN_LIMITER', simple: { limit: 10, period: 60 } },
    ]);
  });

  it.each([undefined, ...environments])('決めていない入口がない (%s)', (env) => {
    const { workers_dev, preview_urls, routes } = read(env);
    expect([workers_dev, preview_urls, routes]).toEqual([false, false, undefined]);
  });

  it('全部の環境を合わせても、1 日に書く行と、写真の合計が枠に収まる', () => {
    const rows = [total('DAILY_ROW_LIMIT'), total('LOGIN_ROW_LIMIT')] as const;
    const bytes = total('PHOTO_STORAGE_LIMIT');
    for (const amount of [...rows, bytes]) expect(amount).toBeGreaterThan(0);
    // 100 行は、数えずに書く分の余裕
    expect(rows[0] + rows[1]).toBeLessThanOrEqual(ROWS_PER_DAY - 100);
    expect(bytes).toBeLessThanOrEqual(PHOTO_BYTES);
  });

  it.each(environments)('%s の編み図の合計が、D1 の 1 つの DB に収まる', (env) => {
    const bytes = Number(textOf(env, 'PATTERN_STORAGE_LIMIT'));
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThanOrEqual(PATTERN_BYTES);
  });

  it('見本を入れる道は、手元の DB にしか届かない', () => {
    const { wrangler, emails } = readArguments(['--persist-to', '/x --remote', 'a@example.com']);
    expect(emails).toEqual(['a@example.com']);
    expect(wrangler).toEqual([
      ...['wrangler', 'd1', 'execute', 'DB', '--local', '--yes'],
      '--persist-to=/x --remote',
    ]);
    for (const args of [
      ['--remote'],
      ['--env', 'production'],
      ['--env=development'],
      ['-e', 'x'],
    ]) {
      expect(() => readArguments(args)).toThrow();
    }
    // 後ろの引数で環境を足されても、アドレスとして扱うだけで、wrangler には渡さない
    expect(readArguments(['--', '--remote']).wrangler).not.toContain('--remote');
  });

  it('写真の置き場所を、環境の間で分けている', () => {
    const buckets = [undefined, ...environments].map((env) => read(env).r2_buckets[0]?.bucket_name);
    expect(new Set(buckets).size).toBe(3);
  });
});
