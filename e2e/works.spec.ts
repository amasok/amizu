// 本物の Worker・D1・R2 (手元) で、作品を登録して消すまで。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { signIn } from './sign-in.ts';
import { picture, readApi, SECRET, withExif, workNames } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const title = (page: Page, name: string | RegExp) =>
  page.getByRole('heading', { level: 1, name, exact: true });
const chooser = (page: Page) => page.getByLabel('写真を足す');
/** 並べている写真 */
const thumbnails = (page: Page) => page.getByRole('img', { name: /枚目、.+の写真$/ });
/** 読み込めた写真の、もとの大きさ */
const sizes = (page: Page) =>
  page
    .locator('main img')
    .evaluateAll((images) =>
      images.map((image) =>
        image instanceof HTMLImageElement ? [image.naturalWidth, image.naturalHeight] : [],
      ),
    );

async function removeWork(page: Page) {
  await button(page, '作品のメニュー').click();
  await button(page, '作品を削除').click();
  await button(page, '削除する').click();
  await expect(title(page, '作品')).toBeVisible();
}

test('登録 → 一覧 → 編集 → 削除', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  // 名前だけで登録できる
  await signIn(page, 'works-1@example.com');
  errors.length = 0;
  await page.route('**/api/works', (route) => route.fulfill({ json: { works: [] } }), {
    times: 1,
  });
  await page.reload();
  await expect(page.getByText('最初の作品を登録しましょう')).toBeVisible();
  await page.getByRole('link', { name: '作品を登録' }).click();
  await button(page, '登録する').click();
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
  await button(page, '登録する').click();
  await expect(page.getByRole('alert')).toContainText('つながりませんでした');
  await button(page, '登録する').click();
  await expect(title(page, 'くまのあみぐるみ')).toBeVisible();

  // 手がかりが何もないので、足す入口が出る。圏外では出さない
  const addHints = page.getByRole('link', { name: '高さや糸の太さを足す' });
  await expect(addHints).toBeVisible();
  await context.setOffline(true);
  await button(page, '作品のメニュー').click();
  await expect(page.getByText('直すのは、つながってからできます。')).toBeVisible();
  await expect(addHints).toHaveCount(0);
  await context.setOffline(false);
  await page.reload();
  await expect(addHints).toBeVisible();

  // エージェントに頼む文
  await button(page, '頼む文をコピー').click();
  await expect(page.getByRole('status')).toHaveText('コピーしました。');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'amizu の「くまのあみぐるみ」の編み図を作って',
  );

  // 登録した画面から戻ると、登録の画面ではなく一覧に出る
  await button(page, '戻る').click();
  const card = page.getByRole('listitem').filter({ hasText: 'くまのあみぐるみ' });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('編み図案待ち');

  // 状態でしぼり込む
  await page.getByRole('button', { name: /^確定 / }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole('button', { name: /^案待ち / }).click();
  await card.getByRole('link').click();

  // 編集。「くわしく」と行き来しても、入力が残る
  await addHints.click();
  await page.getByLabel('名前', { exact: true }).fill('くまのマスコット');
  const hints = page.getByRole('group', { name: '編み図の手がかり' });
  await hints.getByLabel('高さ').fill('１２０');
  await hints.getByLabel('かぎ針').fill('4/0 号');
  await hints.getByLabel('メモ').fill('耳は後から付ける');
  await page.getByRole('link', { name: 'くわしく' }).click();
  // 手がかりの高さは、もとの大きさと同じ欄。マスコットにすると、手がかりは目標のほうになる
  await expect(page.getByRole('group', { name: 'もとの大きさ' }).getByLabel('高さ')).toHaveValue(
    '１２０',
  );
  await page.getByRole('radio', { name: 'マスコット' }).check();
  await page.getByLabel('目標の高さ').fill('x');
  await page.getByRole('group', { name: '使いたい糸 1' }).getByLabel('糸の名前').fill('並太');
  await button(page, '入力を終える').click();
  await expect(page.getByRole('alert')).toContainText('目標の高さは');
  await page.getByLabel('目標の高さ').fill('140');
  await button(page, '入力を終える').click();
  await expect(page.getByLabel('名前', { exact: true })).toHaveValue('くまのマスコット');
  await expect(hints.getByLabel('目標の高さ')).toHaveValue('140');
  await hints.getByLabel('目標の高さ').fill('150');
  await hints.getByLabel('糸の太さ').fill('合太');
  await button(page, '保存する').click();
  await expect(title(page, 'くまのマスコット')).toBeVisible();
  for (const text of ['高さ 120 mm', '並太、合太', '高さ 150 mm', '4/0 号', '耳は後から付ける']) {
    await expect(page.getByRole('main')).toContainText(text);
  }

  await expect(addHints).toHaveCount(0);

  // 公開範囲は、読み込み直しても残る
  await button(page, '作品のメニュー').click();
  const shared = page.getByRole('switch', { name: '全員に見せる' });
  await shared.click();
  await expect(shared).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(shared).toBeHidden();
  await page.reload();
  await expect(page.getByRole('main')).toContainText('全員（見て直せます）');

  // 狭い画面でも、横にはみ出さない
  await page.setViewportSize({ width: 320, height: 640 });
  const overflow = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  expect(await overflow()).toBe(0);
  await page.goto('/works/new');
  expect(await overflow()).toBe(0);
  await page.goto('/works/new/details');
  await page.getByRole('radio', { name: 'マスコット' }).check();
  expect(await overflow()).toBe(0);
  await page.goto('/');
  await page.getByRole('link', { name: 'くまのマスコット' }).click();

  // 削除は、確かめてから
  await removeWork(page);
  expect(await workNames(page)).not.toContain('くまのマスコット');
  // 途中で切った通信の 1 件だけ
  expect(errors).toEqual([expect.stringContaining('ERR_FAILED')]);
});

test('写真をまとめて登録 → 1 枚足す → 1 枚外す → 作品を消す', async ({ page }) => {
  await signIn(page, 'works-2@example.com');
  await page.goto('/works/new');
  await page.getByLabel('名前', { exact: true }).fill('ペンギン');
  await chooser(page).setInputFiles([
    withExif(await picture(page, 'big.jpg', { width: 3000, height: 1500 })),
    { name: 'IMG_0001.heic', mimeType: 'image/heic', buffer: Buffer.from('ftypheic') },
    await picture(page, 'side.png', { type: 'image/png' }),
    await picture(page, 'top.jpg'),
  ]);
  // 開けないものは名前を知らせ、残りは続ける
  await expect(page.getByRole('alert')).toContainText('IMG_0001.heic を開けませんでした');
  await expect(thumbnails(page)).toHaveCount(3);
  await expect(page.getByText('3 枚 / 12 枚まで')).toBeVisible();
  await page.getByLabel('2 枚目の方向').selectOption('側面');

  // 1 枚が送れなくても、ほかの写真と作品は残る。押し直すと、残りだけを送る
  let uploads = 0;
  await page.route('**/photos/*?view=*', async (route) => {
    uploads += 1;
    if (uploads === 2) await route.fulfill({ status: 500, json: { error: 'internal_error' } });
    else await route.continue();
  });
  await button(page, '登録する').click();
  await expect(page.getByRole('alert').last()).toContainText('side.png を送れませんでした');
  expect(uploads).toBe(3);
  await button(page, '登録する').click();
  await expect(title(page, 'ペンギン')).toBeVisible();
  expect(uploads).toBe(4);

  // 小さく描き直され、向きは見たとおりで、付属情報は残らない
  await expect.poll(() => sizes(page)).toContainEqual([1024, 2048]);
  const shown = await page.locator('main a[href*="/photos/"]').first().getAttribute('href');
  const stored = await readApi(page, `/api${shown ?? ''}`);
  expect(stored.headers()['content-type']).toBe('image/jpeg');
  const text = (await stored.body()).toString('latin1');
  expect(text).not.toContain(SECRET);
  expect(text).not.toContain('Exif');

  // 1 枚足す
  await button(page, '作品のメニュー').click();
  await page.getByRole('link', { name: '作品を直す' }).click();
  await expect(thumbnails(page)).toHaveCount(3);
  await chooser(page).setInputFiles(await picture(page, 'back.jpg', { color: '#2f4b9c' }));
  await expect(thumbnails(page)).toHaveCount(4);
  await page.getByLabel('4 枚目の方向').selectOption('背面');
  await page.getByLabel('名前', { exact: true }).fill('ペンギンの子');
  // 作品の保存は済んだのに、応答が届かなかった。押し直すと、写真まで進む
  await page.route(
    /\/api\/works\/[^/]+$/,
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await button(page, '保存する').click();
  await expect(page.getByRole('alert')).toContainText('つながりませんでした');
  await button(page, '保存する').click();
  await page.getByRole('link', { name: '写真 4 枚をすべて見る' }).click();

  // 方向とメモを直す
  await expect(title(page, '正面（1 / 4）')).toBeVisible();
  await button(page, '方向を変える').click();
  await page.getByRole('radio', { name: '底面' }).check();
  await page.getByLabel('写真のメモ').fill('定規と一緒に');
  await button(page, '保存する').click();
  await expect(title(page, '底面（1 / 4）')).toBeVisible();
  await expect(page.getByText('定規と一緒に')).toBeVisible();

  // 1 枚外す
  await page.getByRole('link', { name: '4 枚目、背面' }).click();
  await button(page, '写真を外す').click();
  await button(page, '外す').click();
  await expect(title(page, /（3 \/ 3）$/)).toBeVisible();
  await button(page, '閉じる').click();
  await expect(page.getByRole('link', { name: '写真 3 枚をすべて見る' })).toBeVisible();

  // 一覧に見本が出る。消すと、写真も読めなくなる
  const [photo] = await page
    .locator('main a[href*="/photos/"]')
    .evaluateAll((links) => links.map((link) => `/api${link.getAttribute('href') ?? ''}`));
  await page.goto('/');
  await expect.poll(() => sizes(page)).toEqual([[1024, 2048]]);
  await page.getByRole('link', { name: 'ペンギン' }).click();
  await removeWork(page);
  expect((await readApi(page, photo ?? '')).status()).toBe(404);
});
