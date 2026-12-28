// 見本の編み図 (tools/sample/seed.ts が手元の DB に入れる) を、表で見て、材料を確かめ、確定するまで
import { expect, type Page, test } from '@playwright/test';
import { signIn } from './sign-in.ts';
import { readApi } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const title = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });
const row = (page: Page, name: string) =>
  page.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) });
const fits = async (page: Page) => {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
};

// 裏で控えを残す読み込みが、終わるときに途中でも、テストの失敗にしない
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test('編み図表 → 材料 → 版の履歴 → 確定', async ({ page }) => {
  const errors: string[] = [];
  await signIn(page, 'patterns-1@example.com');
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await link(page, '見本のくま 編み物作品 確認中').click();
  await expect(page.getByRole('main')).toContainText('よければ確定できます');
  await fits(page);
  await link(page, '編み図').click();

  // 編み図表。続く段はまとめ、部品ごとに切り替える
  await expect(row(page, '1')).toContainText('わの中に細編み 6');
  await expect(row(page, '7〜12')).toContainText('細編み 36');
  await expect(page.getByRole('main')).toContainText('胴の 13 段目、正面');
  await fits(page);
  await button(page, '耳 ×2').click();
  await expect(page.getByRole('main')).toContainText('頭の 5 段目、左右 40 度');
  await expect(page.getByRole('main')).toContainText('2 個、4 段');
  await button(page, '胴').click();
  await expect(row(page, '6〜7')).toContainText('この段から「ベージュ」');

  // 材料。商品の候補は、行き先を見せて、別のタブで開く
  await link(page, '材料を見る').click();
  await expect(title(page, '材料')).toBeVisible();
  await expect(row(page, '茶')).toContainText('胴の 1〜5、8〜13 段');
  await expect(row(page, 'ベージュ')).toContainText('78 目');
  const shop = page.getByRole('link', { name: '商品の候補（shop.example）' });
  await expect(shop).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(shop).toHaveAttribute('target', '_blank');
  await expect(page.getByRole('main')).toContainText('かぎ針 5/0 号、とじ針、手芸綿');
  await expect(page.getByRole('main')).toContainText('小さな子が使うとき');
  await fits(page);
  await button(page, '戻る').click();

  // 前の版
  await link(page, '版 2').click();
  await expect(title(page, '版の履歴')).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('listitem').first()).toContainText('いまの版');
  await expect(page.getByRole('listitem').first()).toContainText('エージェント');
  await fits(page);
  await link(page, '版 1 を見る').click();
  await expect(page.getByRole('main')).toContainText('前の版を見ています');
  await link(page, '材料を見る').click();
  await expect(page.getByText('見本のくま、版 1')).toBeVisible();
  await expect(page.getByRole('heading', { name: '付属品' })).toBeHidden();
  await button(page, '戻る').click();
  await button(page, '戻る').click();

  // 確かめている間に、エージェントが新しい版を書いた
  await button(page, '版 2 を確定する').click();
  await page.route(
    '**/confirmation',
    (route) => route.fulfill({ status: 409, json: { error: 'newer_version' } }),
    { times: 1 },
  );
  await button(page, '確定する').click();
  await expect(page.getByRole('alert')).toContainText('新しい版ができています');
  await button(page, '新しい版を見る').click();

  await button(page, '版 2 を確定する').click();
  await button(page, 'まだ確定しない').click();
  await button(page, '版 2 を確定する').click();
  await button(page, '確定する').click();
  await expect(page.getByRole('status').filter({ hasText: '版 2 を確定しました' })).toBeVisible();
  await expect(title(page, '見本のくま')).toBeVisible();
  await link(page, '作品').click();
  await expect(page.getByRole('main')).toContainText('確定');
  await expect(button(page, 'これで確定')).toBeHidden();
  await page.goto('/');
  await expect(page.getByRole('listitem').filter({ hasText: '見本のくま' })).toContainText('確定');
  // わざと返した 409 だけ
  expect(errors).toEqual([expect.stringContaining('status of 409')]);
});

test('広い画面では、作品と編み図を並べ、その場で確定できる', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, 'patterns-2@example.com');
  await link(page, '見本の花のモチーフ 編み物作品 確認中').click();
  await expect(row(page, '1')).toContainText('鎖 8 目を輪にして、その中に細編み 16');
  await expect(page.getByRole('main')).toContainText('1 目 5 mm');
  await expect(link(page, '編み図')).toBeHidden();
  await fits(page);
  await button(page, 'これで確定').click();
  await button(page, '確定する').click();
  await expect(page.getByRole('status').filter({ hasText: '版 1 を確定しました' })).toBeVisible();
  await expect(page.getByRole('banner')).toContainText('確定');

  // 作品を消すと、版も読めなくなる
  const id = /works\/([^/]+)/.exec(page.url())?.[1] ?? '';
  expect((await readApi(page, `/api/works/${id}/versions/1`)).status()).toBe(200);
  await button(page, '作品のメニュー').click();
  await button(page, '作品を削除').click();
  await expect(page.getByRole('dialog')).toContainText('編み図の 1 つの版もすべて消えます');
  await button(page, '削除する').click();
  await expect(title(page, '作品')).toBeVisible();
  expect((await readApi(page, `/api/works/${id}/versions/1`)).status()).toBe(404);
});

test('この画面で読めない編み図は、壊れずに知らせる', async ({ page }) => {
  await signIn(page, 'patterns-3@example.com');
  await page.getByRole('link', { name: '見本のくま' }).click();
  await page.route('**/versions/2', async (route) => {
    const response = await route.fetch();
    const version = (await response.json()) as { pattern: object };
    await route.fulfill({
      json: { ...version, pattern: { ...version.pattern, schemaVersion: 2 } },
    });
  });
  await link(page, '編み図を見る').click();
  await expect(page.getByRole('alert')).toContainText('この編み図を表示できませんでした');
});

test('広い画面で前の版を見ている間は、確定のボタンを出さない', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, 'patterns-4@example.com');
  await page.getByRole('link', { name: '見本のくま' }).click();
  await expect(button(page, 'これで確定')).toBeVisible();
  await link(page, '版の履歴').click();
  await link(page, '版 1 を見る').click();
  await expect(page.getByRole('main')).toContainText('前の版を見ています');
  await expect(button(page, 'これで確定')).toBeHidden();
  await link(page, 'いまの版（版 2）を見る').click();
  await expect(button(page, 'これで確定')).toBeVisible();
});
