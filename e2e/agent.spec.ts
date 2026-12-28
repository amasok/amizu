// 設定で、エージェントのトークンを作って止めるまでと、別のタブや端末との間のログイン
import { expect, type Page, test } from '@playwright/test';
import { enterByCode, signIn } from './sign-in.ts';
import { workNames } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const title = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('トークンを作る → 1 回だけ見える → エージェントが使う → 止める', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signIn(page, 'agent-1@example.com');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole('link', { name: '設定' }).click();
  await page.getByRole('link', { name: 'エージェントをつなぐ' }).click();
  await expect(page.getByRole('radio', { name: '見るだけ' })).toBeChecked();
  const write = page.getByRole('radio', { name: '見る、編み図を書く' });
  await write.check();
  await button(page, 'トークンを作る').click();
  await expect(page.getByRole('alert')).toHaveText('名前を入れてください。');
  await page.getByLabel('名前', { exact: true }).fill('チャットのエージェント');
  await button(page, 'トークンを作る').click();

  await expect(title(page, 'つなぎ方')).toBeVisible();
  expect(await overflow(page)).toBe(0);
  const secret = await page.getByText(/^amizu_[\w-]{43}$/).innerText();
  await button(page, 'トークンをコピー').click();
  await expect(page.getByRole('status')).toHaveText('コピーしました。');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(secret);
  const url = await page.getByText(/\/mcp$/).innerText();
  await button(page, '貼り終えた').click();

  // もう見られない
  const row = page.getByRole('listitem').filter({ hasText: 'チャットのエージェント' });
  await expect(row).toContainText('見る、編み図を書く');
  await expect(row).toContainText('まだ使っていません、あと 90 日');
  expect(await page.content()).not.toContain(secret);
  await page.goForward();
  await expect(title(page, 'エージェントをつなぐ')).toBeVisible();
  await page.goBack();
  await expect(title(page, '設定')).toBeVisible();

  const status = async () =>
    (
      await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secret}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
    ).status;
  expect(await status()).toBe(200);
  await page.reload();
  await expect(row).toContainText('最後に使った日 今日');
  expect(await overflow(page)).toBe(0);
  await button(page, 'チャットのエージェントを止める').click();
  await button(page, '止める').last().click();
  await expect(row).toHaveCount(0);
  expect(await status()).toBe(401);
});

test('ログインから時間がたっていたら、し直した後にそのまま作る', async ({ page }) => {
  await signIn(page, 'agent-2@example.com');
  await page.goto('/settings/agent');
  await page.route(
    '**/api/tokens',
    (route) => route.fulfill({ status: 403, json: { error: 'login_again' } }),
    { times: 1 },
  );
  await page.getByLabel('名前', { exact: true }).fill('ためし用');
  await page.route('**/api/tokens', (route) => route.abort(), { times: 1 });
  await button(page, 'トークンを作る').click();
  await expect(page.getByRole('alert')).toContainText('同じ名前のものができていたら');
  await button(page, 'トークンを作る').click();
  await expect(page.getByRole('dialog')).toContainText('もう一度ログインしてください');
  await enterByCode(page, 'agent-2@example.com');
  await expect(title(page, 'つなぎ方')).toBeVisible();
});

test('ほかの端末をログアウトすると、いまの端末だけが残る', async ({ page, browser }) => {
  await signIn(page, 'agent-3@example.com');
  const other = await browser.newPage();
  await signIn(other, 'agent-3@example.com');
  await page.goto('/settings');
  await button(page, 'ほかの端末をログアウト').click();
  await button(page, 'ログアウトする').click();
  await expect(page.getByRole('status')).toHaveText('ほかの端末をログアウトしました。');
  await other.reload();
  await expect(title(other, 'amizu')).toBeVisible();
  await page.reload();
  await expect(title(page, '設定')).toBeVisible();
});

test('別のタブで人が替わったら、前の人の画面からは保存せず、入力を残して知らせる', async ({
  page,
  context,
}) => {
  await signIn(page, 'agent-4@example.com');
  await page.goto('/works/new');
  const name = page.getByLabel('名前', { exact: true });
  await name.fill('前の人の作品');

  const tab = await context.newPage();
  await tab.goto('/settings');
  await button(tab, 'ログアウト').click();
  await expect(title(tab, 'amizu')).toBeVisible();
  // ログアウトは、ほかのタブにもすぐに伝わる
  const over = page.getByRole('dialog', { name: 'ログイン' });
  await expect(over).toContainText('ログインが切れました');
  await button(page, 'ログインせずに戻る').click();
  await signIn(tab, 'agent-5@example.com');

  await button(page, '登録する').click();
  await expect(over).toContainText('ほかの人に替わっています');
  await button(page, 'ログインせずに戻る').click();
  await expect(name).toHaveValue('前の人の作品');
  await expect(page.getByRole('alert')).toContainText('ここからは保存していません');
  expect(await workNames(tab)).not.toContain('前の人の作品');

  // 元の人でログインし直すと、続きから使える
  await button(page, '登録する').click();
  await enterByCode(page, 'agent-4@example.com');
  await expect(title(page, '前の人の作品')).toBeVisible();
});
