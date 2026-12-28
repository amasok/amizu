// 書きかけの入力がある間に、別のタブで圏外のログアウトをしても、入力が残り、ログインし直せば保存できるか
import { expect, type Page, test } from '@playwright/test';
import { enterByCode, signIn } from './sign-in.ts';

test.use({ serviceWorkers: 'allow' });

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const title = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });

test('別のタブで圏外のログアウトをしても、書きかけは残る。つながると先にログアウトし、入り直して登録できる', async ({
  page,
  context,
}) => {
  const email = 'offline-9@example.com';
  await signIn(page, email);
  // 圏外で設定の画面へ移るので、画面の部品が残るまで待つ
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
  await page.goto('/settings');
  await expect(button(page, 'ログアウト')).toBeVisible();
  const writing = await context.newPage();
  await writing.goto('/');
  await writing.getByRole('link', { name: '作品を登録', exact: true }).click();
  const name = writing.getByLabel('名前', { exact: true });
  await name.fill('書きかけのくま');

  await context.setOffline(true);
  await button(page, 'ログアウト').click();

  const dialog = writing.getByRole('dialog', { name: 'ログイン' });
  await expect(dialog).toBeVisible();
  await expect(name).toHaveValue('書きかけのくま');

  const sent: string[] = [];
  context.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/')) sent.push(pathname);
  });
  const ended = context.waitForEvent('requestfinished', (request) =>
    request.url().endsWith('/api/logout'),
  );
  await context.setOffline(false);
  await ended;
  expect(sent[0]).toBe('/api/logout');

  await enterByCode(writing, email);
  await expect(dialog).toBeHidden();
  await expect(name).toHaveValue('書きかけのくま');
  await button(writing, '登録する').click();
  await expect(title(writing, '書きかけのくま')).toBeVisible();
});
