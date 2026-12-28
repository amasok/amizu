import { defineConfig, devices } from '@playwright/test';

const PORT = 8890;
const WORKER = `http://localhost:${String(PORT)}`;

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  // CI の機械は、ときどき止まりかける。待つ時間だけを延ばし、流し直しはしない
  ...(process.env.CI && { timeout: 60_000, expect: { timeout: 20_000 } }),
  use: { ...devices['Pixel 7'], baseURL: WORKER, trace: 'retain-on-failure' },
  // 本番と同じ配り方 (静的ファイルと Worker) で確かめる。DB は毎回新しい場所に作る
  webServer: {
    command: [
      'npm run build',
      'cd apps/worker',
      'state=$(mktemp -d)',
      'npx wrangler d1 migrations apply DB --local --persist-to "$state"',
      `npx wrangler dev --port ${String(PORT)} --persist-to "$state"`,
    ].join(' && '),
    url: `${WORKER}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
