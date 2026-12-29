// 写真に印を付けて、直して、エージェントに渡る形で残るまで。写真は、その場で描いた図形
import type { PhotoMarks, Work } from '@amizu/contract';
import { type CDPSession, expect, type Page, test } from '@playwright/test';
import { signIn } from './sign-in.ts';
import { picture, readApi } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const stage = (page: Page) => page.getByRole('application');
const kind = (page: Page, name: string) =>
  page.getByRole('radio', { name: new RegExp(`^${name}、`) });
const suggestion = (page: Page) => page.getByRole('link', { name: '正面の写真に印を付ける' });

/** 高さの分かっている作品と、正面の写真 1 枚を登録して、作品の画面まで進む */
async function register(page: Page, email: string, size: { width: number; height: number }) {
  await signIn(page, email);
  await page.goto('/works/new');
  await page.getByLabel('名前', { exact: true }).fill('いちご');
  await page.getByLabel('写真を足す').setInputFiles(await picture(page, 'front.jpg', size));
  await page.getByLabel('高さ').first().fill('80');
  await button(page, '登録する').click();
  await expect(page.getByRole('heading', { level: 1, name: 'いちご' })).toBeVisible();
}

/** 画面に出ている写真の、`x`・`y` (0〜1) の所 */
async function pointOf(page: Page, x: number, y: number) {
  const box = await page.getByRole('img', { name: '正面の写真' }).boundingBox();
  if (!box) throw new Error('写真がない');
  return { x: box.x + x * box.width, y: box.y + y * box.height };
}
async function press(page: Page, x: number, y: number) {
  const point = await pointOf(page, x, y);
  await page.mouse.click(point.x, point.y);
}
async function drag(page: Page, from: [number, number], to: [number, number]) {
  const [start, end] = [await pointOf(page, ...from), await pointOf(page, ...to)];
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.mouse.up();
}
/** 保存されている印。`page` は、作品の下の画面 */
async function saved(page: Page): Promise<PhotoMarks> {
  const [, id] = /\/works\/([^/]+)/.exec(page.url()) ?? [];
  const response = await readApi(page, `/api/works/${id ?? ''}`);
  return ((await response.json()) as Work).photos[0]?.marks ?? {};
}
const near = (x: number, y: number) => ({
  x: expect.closeTo(x, 2) as unknown,
  y: expect.closeTo(y, 2) as unknown,
});

test('印を順に付ける → 直す → 保存 → 写真の画面と圏外で見る', async ({ page, context }) => {
  // 縦長の写真。左右に余白ができる
  await register(page, 'works-3@example.com', { width: 300, height: 900 });
  await suggestion(page).click();
  await expect(kind(page, 'てっぺん')).toBeChecked();
  await expect(page.getByRole('img', { name: '正面の写真' })).toHaveJSProperty('complete', true);

  // 余白を押しても、付かない
  await press(page, -0.3, 0.5);
  await expect(kind(page, 'てっぺん')).toBeChecked();
  await expect(button(page, 'この印を消す')).toBeDisabled();

  // 押すと、次の種類に進む
  await press(page, 0.5, 0.39);
  await expect(kind(page, 'いちばん下')).toBeChecked();
  await expect(page.getByRole('status')).toContainText('てっぺんに付けました。次は、いちばん下。');
  await press(page, 0.5, 0.61);
  await press(page, 0.17, 0.5);
  await press(page, 0.83, 0.5);
  await expect(kind(page, '左の目')).toBeChecked();

  // 付いた印をつかむと、その印が動く。次に付ける種類は変わらないので、続けて押せる
  await drag(page, [0.83, 0.5], [0.7, 0.45]);
  await expect(kind(page, '左の目')).toBeChecked();
  // ほかの印のすぐ近くでも、まだ付けていない印は、押した所に付く
  await press(page, 0.68, 0.45);
  await expect(kind(page, '右の目')).toBeChecked();
  await expect(kind(page, '左の目')).toHaveAccessibleName(/左から 6[789]%/);
  await expect(kind(page, '右の端')).toHaveAccessibleName(/左から (69|70|71)%/);
  // 付けてある種類を選んでいる間は、ほかの印を押すと、選ぶだけ
  await kind(page, '左の目').check();
  await press(page, 0.17, 0.5);
  await expect(kind(page, '左の端')).toBeChecked();
  await expect(kind(page, '左の端')).toHaveAccessibleName(/左から 17%/);
  // 選んだまま、すぐ近くを押し直しても、離れた所を押しても、そこへ動く
  await press(page, 0.21, 0.5);
  await expect(kind(page, '左の端')).toHaveAccessibleName(/左から 2[012]%/);
  await press(page, 0.3, 0.42);
  await expect(kind(page, '左の端')).toBeChecked();
  // 消して、付け直す
  await button(page, 'この印を消す').click();
  await expect(page.getByRole('radio', { name: '左の端、まだ' })).toBeChecked();
  await press(page, 0.2, 0.55);

  // 写真の外まで動かすと、端で止まる
  await kind(page, '首・くびれ').check();
  await drag(page, [0.5, 0.8], [1.5, 0.8]);

  // 拡大した先でも、押した所に付く
  await button(page, '写真を大きく').click();
  await button(page, '写真を大きく').click();
  await kind(page, '左の目').check();
  await press(page, 0.6, 0.7);

  await button(page, '保存する').click();
  await expect(page.getByRole('heading', { level: 1, name: 'いちご' })).toBeVisible();
  const marks = await saved(page);
  expect(marks).toEqual({
    size: { width: 300, height: 900 },
    top: near(0.5, 0.39),
    bottom: near(0.5, 0.61),
    left: near(0.2, 0.55),
    right: near(0.7, 0.45),
    leftEye: near(0.6, 0.7),
    neck: { x: 1, y: near(0, 0.8).y },
  });
  await expect(suggestion(page)).toHaveCount(0);

  // 写真を大きく見る画面。方向を直しても、印は残る
  await page.locator('main a[href*="/photos/"]').first().click();
  const shown = page.getByRole('img', { name: /^付けてある印/ });
  await expect(shown).toHaveAccessibleName(
    '付けてある印: てっぺん、いちばん下、左の端、右の端、左の目、首・くびれ',
  );
  await button(page, '方向を変える').click();
  await page.getByLabel('写真のメモ').fill('正面から');
  await button(page, '保存する').click();
  await expect(page.getByText('正面から')).toBeVisible();
  expect(await saved(page)).toEqual(marks);

  // 圏外では、見るだけ
  await context.setOffline(true);
  await page.getByRole('link', { name: '1 枚目、正面' }).click();
  await button(page, '閉じる').click();
  await page.locator('main a[href*="/photos/"]').first().click();
  await expect(shown).toBeVisible();
  await expect(page.getByRole('link', { name: '印を直す（6 か所）' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
});

/** 指で触る */
async function touch(cdp: CDPSession, type: string, points: { x: number; y: number }[]) {
  await cdp.send('Input.dispatchTouchEvent', {
    type: type as 'touchStart',
    touchPoints: points.map((point, id) => ({ ...point, id })),
  });
}

test('キーボードと指で付ける。保存に失敗しても、印は残る', async ({ page, context }) => {
  // 横長の写真。上下に余白ができる
  await register(page, 'works-4@example.com', { width: 900, height: 300 });
  await suggestion(page).click();
  await expect(page.getByRole('img', { name: '正面の写真' })).toHaveJSProperty('complete', true);
  await press(page, 0.5, -0.3);
  await expect(kind(page, 'てっぺん')).toBeChecked();

  // Enter で真ん中に付け、矢印で動かし、Enter で次へ
  await stage(page).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('radio', { name: 'てっぺん、左から 50%、上から 50%' })).toBeChecked();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(page.getByRole('status')).toContainText('てっぺん、左から 50%、上から 4');
  await page.keyboard.press('Enter');
  await expect(kind(page, 'いちばん下')).toBeChecked();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Delete');
  await expect(page.getByRole('radio', { name: 'いちばん下、まだ' })).toBeChecked();

  // 指で触れている間は、虫めがねが出る。2 本目の指が触れたら、付けずに大きさを変える
  const cdp = await context.newCDPSession(page);
  const [at, other] = [await pointOf(page, 0.4, 0.6), await pointOf(page, 0.6, 0.6)];
  const loupe = page.locator('.mark-loupe');
  await touch(cdp, 'touchStart', [at]);
  await expect(loupe).toBeVisible();
  await touch(cdp, 'touchStart', [at, other]);
  await expect(loupe).toBeHidden();
  const width = async () =>
    (await page.getByRole('img', { name: '正面の写真' }).boundingBox())?.width ?? 0;
  const before = await width();
  await touch(cdp, 'touchMove', [
    { ...at, x: at.x - 40 },
    { ...other, x: other.x + 40 },
  ]);
  await expect.poll(width).toBeGreaterThan(before * 1.3);
  await touch(cdp, 'touchEnd', []);
  await expect(page.getByRole('radio', { name: 'いちばん下、まだ' })).toBeChecked();

  // 指を滑らせて離した所に付く
  const [from, to] = [await pointOf(page, 0.45, 0.6), await pointOf(page, 0.5, 0.8)];
  await touch(cdp, 'touchStart', [from]);
  await touch(cdp, 'touchMove', [to]);
  await touch(cdp, 'touchEnd', []);
  await expect(kind(page, '左の端')).toBeChecked();

  // 保存は済んだのに、応答が届かなかった
  await page.route(
    '**/marks',
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await button(page, '保存する').click();
  await expect(page.getByRole('alert')).toContainText('つながりませんでした');
  await expect(kind(page, 'いちばん下')).toHaveAccessibleName(/左から 50%、上から 80%/);
  await expect(button(page, '保存する')).toBeEnabled();
  await button(page, '保存する').click();
  await expect(page.getByRole('heading', { level: 1, name: 'いちご' })).toBeVisible();
  const marks = await saved(page);
  expect(Object.keys(marks).sort()).toEqual(['bottom', 'size', 'top']);
  expect(marks.bottom).toEqual(near(0.5, 0.8));

  // 狭い画面でも、横にはみ出さない
  await page.setViewportSize({ width: 320, height: 568 });
  await page.locator('main a[href*="/photos/"]').first().click();
  await page.getByRole('link', { name: '印を直す（2 か所）' }).click();
  await expect(stage(page)).toBeVisible();
  const overflow = await page.evaluate(() => {
    const viewer = document.querySelector('.viewer');
    return (viewer?.scrollWidth ?? 0) - (viewer?.clientWidth ?? 0);
  });
  expect(overflow).toBe(0);
});
