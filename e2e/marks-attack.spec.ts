// 写真の印の画面を壊しにいく: 触れている途中の取り消し、拡大と画面の大きさ、消えた写真、狭い画面
import type { PhotoMarks, Work } from '@amizu/contract';
import { expect, type Page, test } from '@playwright/test';
import { signIn } from './sign-in.ts';
import { picture, readApi } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const kind = (page: Page, name: string) =>
  page.getByRole('radio', { name: new RegExp(`^${name}、`) });
const photo = (page: Page) => page.getByRole('img', { name: '正面の写真' });

/** 正面の写真 1 枚の作品を作り、印を付ける画面を開く */
async function openMarks(page: Page, email: string) {
  await signIn(page, email);
  await page.goto('/works/new');
  await page.getByLabel('名前', { exact: true }).fill('しかく');
  await page
    .getByLabel('写真を足す')
    .setInputFiles(await picture(page, 'front.jpg', { width: 600, height: 800 }));
  await page.getByLabel('高さ').first().fill('80');
  await button(page, '登録する').click();
  await page.getByRole('link', { name: '正面の写真に印を付ける' }).click();
  await expect(photo(page)).toHaveJSProperty('complete', true);
  await expect(button(page, '写真を大きく')).toBeEnabled();
}
async function boxOf(page: Page) {
  const box = await photo(page).boundingBox();
  if (!box) throw new Error('写真がない');
  return box;
}
async function pointOf(page: Page, x: number, y: number) {
  const box = await boxOf(page);
  return { x: box.x + x * box.width, y: box.y + y * box.height };
}
async function press(page: Page, x: number, y: number) {
  const point = await pointOf(page, x, y);
  await page.mouse.click(point.x, point.y);
}
const ids = (page: Page) => {
  const [, workId = '', photoId = ''] = /works\/([^/]+)\/photos\/([^/]+)/.exec(page.url()) ?? [];
  return { workId, photoId };
};
async function saved(page: Page, workId: string): Promise<PhotoMarks> {
  const response = await readApi(page, `/api/works/${workId}`);
  return ((await response.json()) as Work).photos[0]?.marks ?? {};
}

test('拡大してずらした後も、つかんだ印は指と同じだけ動く。画面の大きさを変えても合う', async ({
  page,
}) => {
  await openMarks(page, 'works-6@example.com');
  await button(page, '写真を大きく').click();
  await button(page, '写真を大きく').click();
  const before = await boxOf(page);
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.wheel(30, 40);
  await expect.poll(async () => (await boxOf(page)).y).toBeLessThan(before.y - 5);

  await press(page, 0.5, 0.5);
  await kind(page, 'てっぺん').check();
  const { workId } = ids(page);
  const box = await boxOf(page);
  const start = await pointOf(page, 0.5, 0.5);
  // 印から少しずれた所をつかむ
  await page.mouse.move(start.x + 10, start.y - 8);
  await page.mouse.down();
  await page.mouse.move(start.x + 40, start.y + 16, { steps: 3 });
  await page.mouse.up();
  const top = { x: 0.5 + 30 / box.width, y: 0.5 + 24 / box.height };

  // 横向きにしてから付ける
  const size = page.viewportSize() ?? { width: 0, height: 0 };
  await page.setViewportSize({ width: 800, height: 600 });
  await expect.poll(async () => (await boxOf(page)).width).not.toBe(box.width);
  await kind(page, 'いちばん下').check();
  const frame = await page.getByRole('application').boundingBox();
  if (!frame) throw new Error('枠がない');
  const pressed = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 - 60 };
  const turned = await boxOf(page);
  await page.mouse.click(pressed.x, pressed.y);
  const bottom = {
    x: (pressed.x - turned.x) / turned.width,
    y: (pressed.y - turned.y) / turned.height,
  };
  await page.setViewportSize(size);

  await button(page, '保存する').click();
  await expect(page.getByRole('heading', { level: 1, name: 'しかく' })).toBeVisible();
  const marks = await saved(page, workId);
  for (const [found, wanted] of [
    [marks.top, top],
    [marks.bottom, bottom],
  ] as const) {
    expect(found?.x).toBeCloseTo(wanted.x, 2);
    expect(found?.y).toBeCloseTo(wanted.y, 2);
  }
});

test('触れている途中で取り消されたら、付けも動かしもしない', async ({ page, context }) => {
  await openMarks(page, 'works-7@example.com');
  const cdp = await context.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchCancel', points: object[] = []) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points as { x: number; y: number }[],
    });
  const loupe = page.locator('.mark-loupe');

  await touch('touchStart', [await pointOf(page, 0.5, 0.3)]);
  await expect(loupe).toBeVisible();
  await touch('touchCancel');
  await expect(loupe).toBeHidden();
  await expect(page.getByRole('radio', { name: 'てっぺん、まだ' })).toBeChecked();

  await press(page, 0.5, 0.2);
  await kind(page, 'てっぺん').check();
  const name = 'てっぺん、左から 50%、上から 20%';
  await expect(page.getByRole('radio', { name })).toBeChecked();
  await touch('touchStart', [await pointOf(page, 0.5, 0.2)]);
  await touch('touchMove', [await pointOf(page, 0.7, 0.6)]);
  await expect(loupe).toBeVisible();
  await touch('touchCancel');
  await expect(loupe).toBeHidden();
  await expect(page.getByRole('radio', { name })).toBeChecked();
  // 取り消しの後も、次の 1 本は付けられる
  await kind(page, 'いちばん下').check();
  await press(page, 0.5, 0.8);
  await expect(page.getByRole('radio', { name: 'いちばん下、左から 50%、上から 80%' })).toHaveCount(
    1,
  );
});

for (const [email, label, path] of [
  ['works-8@example.com', '写真', (at: ReturnType<typeof ids>) => `/photos/${at.photoId}`],
  ['works-9@example.com', '作品', () => ''],
] as const) {
  test(`印を付けている間に${label}が消えたら、わけを出して留まる`, async ({ page }) => {
    await openMarks(page, email);
    await press(page, 0.5, 0.2);
    const at = ids(page);
    const session = await page.request.get('/api/session');
    const { userId } = (await session.json()) as { userId: string };
    const removed = await page.request.delete(`/api/works/${at.workId}${path(at)}`, {
      headers: { 'Amizu-User': userId, Origin: new URL(page.url()).origin },
    });
    expect(removed.ok()).toBe(true);
    await button(page, '保存する').click();
    await expect(page.getByRole('alert')).toContainText('見つかりません');
    await expect(button(page, '保存する')).toBeEnabled();
  });
}

test('幅 320 px の縦と、低い横向きの画面でも、付けて保存できる', async ({ page }) => {
  await openMarks(page, 'works-10@example.com');
  const { workId } = ids(page);
  for (const [name, size, y] of [
    ['てっぺん', { width: 320, height: 568 }, 0.3],
    // 前の印をつかまないように、離れた所を押す
    ['いちばん下', { width: 568, height: 320 }, 0.7],
  ] as const) {
    await page.setViewportSize(size);
    await kind(page, name).check();
    await page.getByRole('application').scrollIntoViewIfNeeded();
    await expect.poll(async () => (await boxOf(page)).height).toBeGreaterThan(100);
    await press(page, 0.5, y);
    await expect(page.getByRole('radio', { name: `${name}、まだ` })).toHaveCount(0);
    const overflow = await page.evaluate(() => {
      const viewer = document.querySelector('.viewer');
      return (viewer?.scrollWidth ?? 0) - (viewer?.clientWidth ?? 0);
    });
    expect(overflow).toBe(0);
  }
  await button(page, '保存する').click();
  await expect(page.getByRole('heading', { level: 1, name: 'しかく' })).toBeVisible();
  expect(Object.keys(await saved(page, workId)).sort()).toEqual(['bottom', 'size', 'top']);
});

test('保存の応答が届かなかった後に消した印は、次の保存で消える', async ({ page }) => {
  await openMarks(page, 'works-6@example.com');
  const { workId } = ids(page);
  await press(page, 0.5, 0.2);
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
  await kind(page, 'てっぺん').check();
  await button(page, 'この印を消す').click();
  await button(page, '保存する').click();
  await expect(page.getByRole('heading', { level: 1, name: 'しかく' })).toBeVisible();
  expect((await saved(page, workId)).top).toBeUndefined();
});
