import { defineConfig, devices } from '@playwright/test';

const PORT = 8890;
const WORKER = `http://localhost:${String(PORT)}`;
/** テストごとに別の人でログインする */
const EMAILS = ['login', 'works', 'agent', 'patterns', 'charts', 'solid', 'offline'].flatMap(
  (name) => Array.from({ length: 10 }, (_, index) => `${name}-${String(index + 1)}@example.com`),
);
/** 見本の編み図を入れておく人 */
const SAMPLES = EMAILS.filter((email) => /^(patterns|charts|solid|offline)-/.test(email));

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  // CI の機械は、ときどき止まりかける。待つ時間だけを延ばし、流し直しはしない
  ...(process.env.CI && { timeout: 60_000, expect: { timeout: 20_000 } }),
  use: {
    ...devices['Pixel 7'],
    baseURL: WORKER,
    trace: 'retain-on-failure',
    // Service Worker が返す部品は、page.route で止められない。圏外のテストだけで使う
    serviceWorkers: 'block',
  },
  // 本番と同じ配り方 (静的ファイルと Worker) で確かめる。DB は毎回新しい場所に作る
  webServer: [
    {
      command: [
        'npm run build',
        'cd apps/worker',
        'state=$(mktemp -d)',
        'npx wrangler d1 migrations apply DB --local --persist-to "$state"',
        `node ../../tools/sample/seed.ts --persist-to "$state" ${SAMPLES.join(' ')}`,
        `npx wrangler dev --port ${String(PORT)} --persist-to "$state" --var ALLOWED_EMAILS:${EMAILS.join()} --var MAIL_DAILY_LIMIT:1000 --var MAIL_MONTHLY_LIMIT:1000 --var LOGIN_ROW_LIMIT:10000`,
      ].join(' && '),
      url: `${WORKER}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'npm run dev:mail',
      url: 'http://127.0.0.1:8792/emails',
      reuseExistingServer: false,
    },
  ],
});
