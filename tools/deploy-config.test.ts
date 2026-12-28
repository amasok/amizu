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

/** 1 回の書き込みで書く行。apps/worker/test/daily-limit.test.ts で測る */
const ROWS_PER_WRITE = 2;
/** アプリ全体で 1 日に書いてよい行 (docs/design.md の「料金の守り」) */
const ROWS_PER_DAY = 3_000;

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

  it.each(environments)('%s は、Access の設定がないとデプロイできない', (env) => {
    expect(read(env).secrets?.required).toEqual(['ACCESS_TEAM_DOMAIN', 'ACCESS_AUD']);
  });

  it.each([undefined, ...environments])('Access を通らない入口がない (%s)', (env) => {
    const { workers_dev, preview_urls, routes } = read(env);
    expect([workers_dev, preview_urls, routes]).toEqual([false, false, undefined]);
  });

  it('全部の環境を合わせても、1 日に書く行が枠に収まる', () => {
    const writes = environments.map((env) => Number(textOf(env, 'DAILY_WRITE_LIMIT')));
    const rows = writes.reduce((sum, limit) => sum + limit, 0) * ROWS_PER_WRITE;
    expect(rows).toBeGreaterThan(0);
    expect(rows).toBeLessThanOrEqual(ROWS_PER_DAY);
  });
});
