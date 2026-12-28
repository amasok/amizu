// 立体を開いて、見せ方を替え、部品を選び、写真と見比べて確定するまで
import { expect, type Page, test } from '@playwright/test';
import { signIn } from './sign-in.ts';
import { picture } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const openSolid = async (page: Page, name = '見本のくま') => {
  await page.getByRole('link', { name }).click();
  await link(page, '3D').click();
};
const canvas = (page: Page) => page.locator('.solid-frame canvas');
const fits = async (page: Page) => {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
};
/** 立体の所の絵が変わるまで待つ */
const changesPicture = async (page: Page, act: () => Promise<void>) => {
  const before = await canvas(page).screenshot();
  await act();
  await expect.poll(async () => (await canvas(page).screenshot()).equals(before)).toBe(false);
};

// 裏で控えを残す読み込みが、終わるときに途中でも、テストの失敗にしない
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test('3D を開く → 見せ方を替える → 部品を選ぶ → 写真と見比べる → 確定', async ({ page }) => {
  const problems: string[] = [];
  const loaded: string[] = [];
  page.on('request', (request) => loaded.push(request.url()));
  await signIn(page, 'solid-1@example.com');
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.getByRole('link', { name: '見本のくま' }).click();
  await link(page, '写真を足す').click();
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles([await picture(page, 'a.jpg'), await picture(page, 'b.jpg')]);
  await page.getByRole('button', { name: '保存' }).click();
  await expect(link(page, '写真と見比べる')).toBeVisible();
  // Three.js は、開くまで読み込まない
  expect(loaded.filter((url) => /assets\/solid/.test(url))).toEqual([]);

  await link(page, '3D').click();
  await expect(canvas(page)).toBeVisible();
  expect(loaded.filter((url) => /assets\/solid/.test(url))).toHaveLength(1);
  const main = page.getByRole('main');
  await expect(main).toContainText(/計算した大きさ高さ\s約\s\d+/);
  await fits(page);

  await changesPicture(page, () => button(page, '部品の色').click());
  await expect(page.locator('.solid-frame')).toContainText('耳 5 段目、40 度');
  await button(page, '耳').click();
  const chosen = page.getByRole('region', { name: '選んだ部品' });
  await expect(chosen).toContainText('2 個、4 段');
  await expect(page.locator('.solid-frame i')).toHaveCount(2);
  await fits(page);

  // キーボードで回して、元の向きに戻す
  const frame = page.getByRole('group', { name: /見本のくまの立体。矢印で回し/ });
  await frame.focus();
  await changesPicture(page, () => page.keyboard.press('ArrowRight'));
  await changesPicture(page, () => page.keyboard.press('+'));
  await changesPicture(page, () => button(page, '向きを正面に戻す').click());
  await changesPicture(page, () => button(page, '横').click());
  await button(page, '向きを正面に戻す').click();

  // 記号では、押した目が分かる
  await button(page, '部品を選ぶのをやめる').click();
  await changesPicture(page, () => button(page, '記号').click());
  await expect(page.getByRole('list', { name: '記号' })).toContainText('減らし目');
  const box = await frame.boundingBox();
  if (!box) throw new Error('立体がない');
  await expect(async () => {
    await frame.click({ position: { x: box.width / 2, y: box.height / 2 } });
    await expect(chosen).toContainText(/胴 \d+ 段目、\d+ 目め、/, { timeout: 1_000 });
  }).toPass();
  await button(page, '平らな記号図で見る').click();
  await expect(button(page, '胴')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('status')).toContainText('1 段目、6 目');

  // 部品 1 つの、立体の記号図
  await button(page, '立体').click();
  await expect(page.getByRole('img', { name: '編み図から描いた胴' })).toBeVisible();
  await button(page, '耳 ×2').click();
  await expect(page.getByRole('img', { name: '編み図から描いた耳' })).toBeVisible();
  await expect(canvas(page)).toHaveCount(1);

  await link(page, '3D').click();
  await link(page, '写真と見比べる').click();
  await expect(page.getByRole('heading', { level: 1, name: '見比べる' })).toBeVisible();
  await expect(page.getByRole('img', { name: /見本のくまの正面.*の写真/ })).toBeVisible();
  await expect(canvas(page)).toBeVisible();
  await fits(page);
  const views = page.getByRole('group', { name: '写真の方向' }).getByRole('button');
  await expect(views).toHaveCount(2);
  await views.nth(1).click();
  await expect(views.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'これで確定').click();
  await button(page, 'まだ見比べる').click();
  await button(page, 'これで確定').click();
  await expect(page.locator('.confirm-title img.portrait')).toBeVisible();
  await button(page, '確定する').click();
  await expect(page.getByRole('status').filter({ hasText: '版 2 を確定しました' })).toBeVisible();
  await expect(page).toHaveURL(/\/pattern$/);
  // 確定した後に戻っても、もう一度は確定させない
  await page.goto(page.url().replace(/pattern$/, 'compare'));
  await expect(link(page, '編み図を見る')).toBeVisible();
  await expect(button(page, 'これで確定')).toBeHidden();
  expect(problems).toEqual([]);
});

test('WebGL が使えなければ、案内を出して、表に戻れる。印刷もできる', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await signIn(page, 'solid-2@example.com');
  await openSolid(page);
  await expect(page.getByRole('alert')).toContainText('3D を表示できませんでした');
  await button(page, '編み図の表を見る').click();
  await expect(page.getByRole('table')).toBeVisible();
  await link(page, '印刷').click();
  await expect(page.getByRole('alert')).toContainText('3D を描けなかった');
  await expect(button(page, '印刷する')).toBeEnabled();
  await expect(page.getByRole('checkbox')).toHaveCount(4);
});

test('途中で WebGL が失われたら知らせて、描き直せる', async ({ page }) => {
  await signIn(page, 'solid-3@example.com');
  await openSolid(page);
  await expect(canvas(page)).toBeVisible();
  await canvas(page).evaluate((element) => {
    const context = (element as HTMLCanvasElement).getContext('webgl2');
    context?.getExtension('WEBGL_lose_context')?.loseContext();
  });
  await expect(page.getByRole('alert')).toContainText('3D を表示できませんでした');
  await button(page, 'もう一度描く').click();
  await expect(canvas(page)).toBeVisible();
  await expect(page.getByRole('alert')).toBeHidden();
});

test('立体の画面を読み込めなくても、ほかの画面は使える', async ({ page }) => {
  await signIn(page, 'solid-4@example.com');
  await page.route('**/assets/solid-*.js', (route) => route.abort());
  await openSolid(page);
  await expect(page.getByRole('alert')).toContainText('画面を読み込めませんでした');
  await link(page, '編み図').click();
  await expect(page.getByRole('table')).toBeVisible();
});

test('広い画面では、立体と編み図を並べ、選んだ部品の表に替える', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, 'solid-5@example.com');
  await page.getByRole('link', { name: '見本のくま' }).click();
  await expect(canvas(page)).toBeVisible();
  await expect(page.getByRole('table')).toBeVisible();
  await fits(page);
  await button(page, '部品の色').click();
  await button(page, '足').click();
  await button(page, '足の表').click();
  await expect(button(page, '足 ×2')).toHaveAttribute('aria-pressed', 'true');
  // 前の版でも、その版の立体を出す
  await link(page, '版の履歴').click();
  await link(page, '版 1 を見る').click();
  await expect(page.getByRole('main')).toContainText('前の版を見ています');
  await expect(canvas(page)).toBeVisible();
});

test('上限を超える編み図は、輪郭だけにして知らせる', async ({ page }) => {
  await signIn(page, 'solid-6@example.com');
  const rounds = Array.from({ length: 200 }, () => ({ yarn: 'A', ops: [{ st: 'sc', n: 400 }] }));
  await page.route('**/versions/2', async (route) => {
    const response = await route.fetch();
    const version = (await response.json()) as { pattern: { parts: object[] } };
    const parts = version.pattern.parts.map((part) => ({ ...part, rounds }));
    await route.fulfill({ json: { ...version, pattern: { ...version.pattern, parts } } });
  });
  await openSolid(page);
  await expect(canvas(page)).toBeVisible();
  await expect(page.getByRole('main')).toContainText('輪郭だけを出しています');
  await button(page, '記号').click();
  await expect(page.getByRole('main')).not.toContainText('目を押すと');
  await button(page, '部品の色').click();
  await button(page, '耳').click();
  await expect(page.getByRole('region', { name: '選んだ部品' })).toContainText('2 個、200 段');
});
