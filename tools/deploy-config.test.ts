import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { unstable_readConfig as readConfig } from 'wrangler';
import { localUser } from '../apps/worker/src/auth/local-user.ts';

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
/** すべての環境の上限の合計 */
const total = (name: string) =>
  environments.reduce((sum, env) => sum + Number(textOf(env, name)), 0);

describe('デプロイ用の設定', () => {
  it('開発環境と本番がある', () => {
    expect(environments).toEqual(['development', 'production']);
  });

  it.each(environments)('%s では、架空の利用者が有効にならない', (env) => {
    const { vars } = read(env);
    expect(textOf(env, 'APP_ENV')).toBe(env);
    expect(vars).not.toHaveProperty('LOCAL_USER_EMAIL');
    // 秘密の値などで後から足されても、環境の名前で断る
    const forced = { APP_ENV: textOf(env, 'APP_ENV'), LOCAL_USER_EMAIL: 'x@example.com' };
    expect(localUser(forced, new URL('http://localhost/'))).toBeNull();
  });

  it.each(environments)('%s は、Access の設定と URL の署名の鍵がないとデプロイできない', (env) => {
    expect(read(env).secrets?.required).toEqual([
      'ACCESS_TEAM_DOMAIN',
      'ACCESS_AUD',
      'PHOTO_URL_KEY',
    ]);
  });

  it.each([undefined, ...environments])('Access を通らない入口がない (%s)', (env) => {
    const { workers_dev, preview_urls, routes } = read(env);
    expect([workers_dev, preview_urls, routes]).toEqual([false, false, undefined]);
  });

  it('全部の環境を合わせても、1 日に書く行と、写真の合計が枠に収まる', () => {
    for (const [name, max] of [
      ['DAILY_ROW_LIMIT', ROWS_PER_DAY],
      ['PHOTO_STORAGE_LIMIT', PHOTO_BYTES],
    ] as const) {
      expect(total(name)).toBeGreaterThan(0);
      expect(total(name)).toBeLessThanOrEqual(max);
    }
  });

  it('写真の置き場所を、環境の間で分けている', () => {
    const buckets = [undefined, ...environments].map((env) => read(env).r2_buckets[0]?.bucket_name);
    expect(new Set(buckets).size).toBe(3);
  });
});
