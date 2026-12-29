// 写真と違う所を選んで、エージェントに頼む文を作って写すまで
import { expect, type Page, test } from '@playwright/test';
import { signIn } from './sign-in.ts';
import { picture } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const box = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });
const quote = (page: Page) => page.locator('.quote');
const fits = async (page: Page) => {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
};
/** 見本のくまの、作品の画面のパス */
const openBear = async (page: Page) => {
  await page.getByRole('link', { name: '見本のくま' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '見本のくま' })).toBeVisible();
  return new URL(page.url()).pathname;
};
/** 版 2 の編み図を差し替える */
const changePattern = (page: Page, change: (pattern: { parts: object[] }) => unknown) =>
  page.route('**/versions/2', async (route) => {
    const response = await route.fetch();
    const version = (await response.json()) as { pattern: { parts: object[] } };
    await route.fulfill({ json: { ...version, pattern: change(version.pattern) } });
  });
/** 文の終わり。`work` は作品の画面のパス */
const endOf = (work: string) =>
  `直したら 3D の絵を写真と見比べて、違えば直して。（作品の ID: ${work.replace('/works/', '')}）`;

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test('見比べる → 違う所を選ぶ → 文をコピー。圏外でも使え、閉じると残らない', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 360, height: 800 });
  await signIn(page, 'solid-7@example.com');
  const end = endOf(await openBear(page));
  await link(page, '写真を足す').click();
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles([await picture(page, 'a.jpg')]);
  await page.getByRole('button', { name: '保存' }).click();
  await link(page, '写真と見比べる').click();
  await expect(button(page, 'これで確定')).toBeVisible();
  await fits(page);
  await link(page, '直してほしい').click();
  await expect(page.getByRole('heading', { level: 1, name: '直してほしい所' })).toBeVisible();
  await expect(quote(page)).toHaveText(`amizu の「見本のくま」の版 2 を直して。${end}`);

  // ここからは通信しない
  await context.setOffline(true);
  await page.getByRole('group', { name: 'どの部品' }).getByText('耳', { exact: true }).click();
  await box(page, 'もっと大きく').focus();
  await page.keyboard.press('Space');
  await page.getByLabel('ことばで足す').fill('耳が少し\n外側に開いている');
  const one = `amizu の「見本のくま」の版 2 を直して。「耳」をもっと大きく。耳が少し 外側に開いている。${end}`;
  await expect(quote(page)).toHaveText(one);
  await button(page, '頼む文をコピー').click();
  const status = page.locator('.band [role=status]');
  await expect(status).toHaveText('コピーしました。');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(one);

  // 部品ごとに違う直しを足す。選び直したら「コピーしました」は消える
  await button(page, '別の直しも足す').click();
  await expect(page.getByRole('group', { name: '直してほしい所' })).toBeFocused();
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await box(page, '胴').check();
  await expect(status).not.toHaveText('コピーしました。');
  await box(page, '色が違う').check();
  await expect(quote(page)).toContainText(
    '「耳」をもっと大きく。「胴」の色が違うので直して。耳が少し',
  );
  await fits(page);
  await button(page, '外す: 「耳」をもっと大きく。').click();
  await expect(quote(page)).not.toContainText('「耳」');
  await expect(quote(page)).toContainText('「胴」の色が違うので直して。');

  // 閉じると、選んだものも文も残らない
  await button(page, '戻る').click();
  await expect(page.getByRole('heading', { level: 1, name: '見比べる' })).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    '外側',
  );
  await link(page, '直してほしい').click();
  await expect(quote(page)).toHaveText(`amizu の「見本のくま」の版 2 を直して。${end}`);
  await expect(page.getByLabel('ことばで足す')).toHaveValue('');
});

test('前の版では、その版の番号が入る。確定した後でも頼める', async ({ page }) => {
  await signIn(page, 'solid-8@example.com');
  const work = await openBear(page);
  await page.goto(`${work}/versions/1/compare`);
  await expect(link(page, '編み図を見る')).toBeVisible();
  await link(page, '直してほしい').click();
  await expect(quote(page)).toContainText('「見本のくま」の版 1 をもとに直して。');
  await expect(page.getByRole('main')).toContainText('前の版 1 をもとに直すように頼みます');

  await page.goto(`${work}/compare`);
  await button(page, 'これで確定').click();
  await button(page, '確定する').click();
  await expect(page).toHaveURL(/\/pattern$/);
  await page.goto(`${work}/compare`);
  await expect(button(page, 'これで確定')).toBeHidden();
  await link(page, '直してほしい').click();
  await expect(quote(page)).toContainText('「見本のくま」の版 2 を直して。');
  await expect(page.getByRole('main')).toContainText('「確認中」に戻ります');
});

test('編み図を読めない版でも、部品なしで頼める。コピーできなければ、そう知らせる', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new Error('使えない')) },
    });
  });
  await signIn(page, 'solid-9@example.com');
  await changePattern(page, () => ({ schemaVersion: 99 }));
  const work = await openBear(page);
  await page.goto(`${work}/compare`);
  await expect(page.getByRole('alert')).toContainText('この編み図を表示できませんでした');
  await link(page, '直してほしい').click();
  await expect(page.getByRole('group', { name: 'どの部品' })).toHaveCount(0);
  await box(page, '足りない部品がある').check();
  await expect(quote(page)).toContainText('版 2 を直して。足りない部品があるので足して。');
  await button(page, '頼む文をコピー').click();
  await expect(page.locator('.band [role=status]')).toContainText('上の文を選んでコピー');
  await expect(quote(page)).toHaveCSS('user-select', 'auto');
});

test('部品が 40 個あって名前が長くても、はみ出さずに選べる', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await signIn(page, 'solid-10@example.com');
  await changePattern(page, (pattern) => ({
    ...pattern,
    accessories: [],
    parts: Array.from({ length: 40 }, (_, index) => ({
      ...pattern.parts.at(-1),
      id: `part-${String(index)}`,
      name: index === 0 ? 'あ'.repeat(60) : index < 3 ? '花びら' : `部品 ${String(index)}`,
      placements: [],
    })),
  }));
  const work = await openBear(page);
  await page.goto(`${work}/versions/2/fix`);
  const parts = page.getByRole('group', { name: 'どの部品' });
  await expect(parts.getByRole('checkbox')).toHaveCount(41);
  await fits(page);
  const heights = await parts
    .locator('label')
    .evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().height));
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  await box(page, '花びら 部品の ID: part-2').check();
  await box(page, '部品 39').check();
  await expect(quote(page)).toContainText('「花びら」（部品の ID: part-2）と「部品 39」を直して。');
});
