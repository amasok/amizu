import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { unstable_readConfig as readConfig } from 'wrangler';
import { mailDestination } from '../apps/worker/src/auth/mailer.ts';
import { parseJsonc, type WranglerConfig } from './deploy/config.ts';

const config = fileURLToPath(new URL('../apps/worker/wrangler.jsonc', import.meta.url));
const local = readConfig({ config });
/** wrangler が既定の値を補う前の、書いてあるとおりの設定 */
const raw = parseJsonc(readFileSync(config, 'utf8')) as WranglerConfig;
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
    for (const name of read(env).secrets?.required ?? []) {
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

  it.each(environments)('%s は、送るメールと、ログインと /mcp を試せる回数に上限がある', (env) => {
    const mails = ['MAIL_DAILY_LIMIT', 'MAIL_MONTHLY_LIMIT'].map((name) => textOf(env, name));
    expect(mails).toEqual(MAILS[env as keyof typeof MAILS]);
    expect(read(env).ratelimits).toMatchObject([
      { name: 'LOGIN_LIMITER', simple: { limit: 10, period: 60 } },
      { name: 'MCP_CLIENT_LIMITER', simple: { limit: 120, period: 60 } },
      { name: 'MCP_TOKEN_LIMITER', simple: { limit: 60, period: 60 } },
      { name: 'MCP_LIST_LIMITER', simple: { limit: 10, period: 60 } },
    ]);
  });

  it.each([
    [undefined, undefined],
    ['development', [{ pattern: 'amizu-dev.kounoco.net', custom_domain: true }]],
    ['production', [{ pattern: 'amizu.kounoco.net', custom_domain: true }]],
  ])('決めたドメインのほかに、入口がない (%s)', (env, domains) => {
    const { workers_dev, preview_urls, routes } = read(env);
    expect([workers_dev, preview_urls, routes]).toEqual([false, false, domains]);
    // パスキーは、開くドメインだけで使える
    const origins = (domains ?? []).map(({ pattern }) => `https://${pattern}`);
    if (env !== undefined) expect([textOf(env, 'PASSKEY_ORIGINS')]).toEqual(origins);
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

  it('回数の上限を、ほかの環境やほかの上限と分けて数えている', () => {
    const ids = [undefined, ...environments].flatMap((env) =>
      read(env).ratelimits.map(({ namespace_id }) => namespace_id),
    );
    expect(new Set(ids).size).toBe(12);
  });

  // 名前のほかに何か付けたら (本物につなぐ remote、公開など)、ここで気づく
  it.each([
    ['amizu-local', undefined, 'amizu-local', 'amizu-photos-local'],
    ['amizu-dev', 'development', 'amizu-dev', 'amizu-photos-dev'],
    ['amizu', 'production', 'amizu', 'amizu-photos'],
  ])('%s の D1 と R2 は、その環境のものだけ', (name, env, database, bucket) => {
    const settings = env === undefined ? raw : raw.env?.[env];
    expect(settings).toMatchObject({
      name,
      d1_databases: [{ binding: 'DB', database_name: database, migrations_dir: 'migrations' }],
      r2_buckets: [{ binding: 'PHOTOS', bucket_name: bucket }],
    });
    expect(JSON.stringify([settings?.d1_databases, settings?.r2_buckets])).not.toMatch(
      /database_id|preview|remote|jurisdiction/,
    );
  });

  it('知らない設定を足していない', () => {
    // 足すときは、有料になりうるか (docs/design.md の「料金の守り」) を確かめてから、ここに足す
    const bindings = ['vars', 'd1_databases', 'r2_buckets', 'ratelimits'];
    const top = ['$schema', 'name', 'main', 'compatibility_date', 'workers_dev', 'preview_urls'];
    expect(Object.keys(raw).toSorted()).toEqual(
      [...top, ...bindings, 'assets', 'observability', 'env'].toSorted(),
    );
    for (const settings of Object.values(raw.env ?? {})) {
      expect(Object.keys(settings).toSorted()).toEqual(
        ['name', 'routes', 'secrets', ...bindings].toSorted(),
      );
    }
  });
});
