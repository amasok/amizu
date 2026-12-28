// 本物の Worker と D1 (手元) で、作品を登録して消すまで。中身は架空のもの
import { expect, test } from '@playwright/test';

test('登録 → 一覧 → 編集 → 削除', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const title = (name: string) => page.getByRole('heading', { level: 1, name, exact: true });

  // 名前だけで登録できる
  await page.goto('/');
  await expect(page.getByText('まだ作品がありません')).toBeVisible();
  await page.getByRole('link', { name: '作品を登録' }).click();
  await button('登録する').click();
  await expect(page.getByRole('alert')).toHaveText('名前を入れてください。');
  await page.getByLabel('名前', { exact: true }).fill('くまのあみぐるみ');
  // 保存は済んだのに、応答が届かなかった
  await page.route(
    '**/api/works',
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await button('登録する').click();
  await expect(page.getByRole('alert')).toContainText('つながりませんでした');
  await button('登録する').click();
  await expect(title('くまのあみぐるみ')).toBeVisible();

  // 登録した画面から戻ると、登録の画面ではなく一覧に出る
  await button('戻る').click();
  const card = page.getByRole('listitem').filter({ hasText: 'くまのあみぐるみ' });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('編み図案待ち');
  await card.getByRole('link').click();

  // 編集
  await page.getByRole('link', { name: '編集' }).click();
  await page.getByRole('radio', { name: 'マスコット' }).check();
  await page.getByRole('group', { name: '実寸 (mm)' }).getByLabel('高さ').fill('１２０');
  await page.getByRole('group', { name: '糸 1', exact: true }).getByLabel('糸の名前').fill('並太');
  await page.getByRole('group', { name: '目標の寸法 (mm)' }).getByLabel('高さ').fill('150');
  await page.getByLabel('メモ').fill('耳は後から付ける');
  await button('保存する').click();
  await expect(title('くまのあみぐるみ')).toBeVisible();
  for (const text of ['高さ 120 mm', '並太', '高さ 150 mm', '耳は後から付ける']) {
    await expect(page.getByRole('main')).toContainText(text);
  }

  // 公開範囲は、読み込み直しても残る
  await page.getByRole('radio', { name: '全員' }).click();
  await expect(page.getByRole('radio', { name: '全員' })).toBeChecked();
  await page.reload();
  await expect(page.getByRole('radio', { name: '全員' })).toBeChecked();

  // 狭い画面でも、横にはみ出さない
  await page.setViewportSize({ width: 320, height: 640 });
  const overflow = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  expect(await overflow()).toBe(0);

  // 削除は、確かめてから
  await button('作品を削除').click();
  await button('削除する').click();
  await expect(page.getByText('まだ作品がありません')).toBeVisible();
  // 途中で切った通信の 1 件だけ
  expect(errors).toEqual([expect.stringContaining('ERR_FAILED')]);
});
