// 極端に長い名前と多い部品、重なった名前、確定した後の戻る操作、別の人の作品の確定
import { expect, type Page, type Route, test } from '@playwright/test';
import { signIn } from './sign-in.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const title = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });
const fits = async (page: Page, selector = 'html') => {
  expect(
    await page.locator(selector).evaluate((node) => node.scrollWidth - node.clientWidth),
    `${page.url()} の ${selector} が横にはみ出す`,
  ).toBe(0);
};
/** サーバーの応答を書き換えて返す */
const rewrite = (change: (body: never) => unknown) => async (route: Route) => {
  const response = await route.fetch();
  await route.fulfill({ response, json: change((await response.json()) as never) });
};

const LONG = 'W'.repeat(60);
const round = { yarn: 'A', ops: [{ st: 'sc', n: 400 }] };
const part = (id: string, name: string, placements: object[] = [], rounds = 1) => ({
  id,
  name,
  start: { type: 'ring' },
  mode: 'spiral',
  stuffing: 'firm',
  rounds: Array.from({ length: rounds }, () => round),
  placements,
});
const on = (to: string) => ({ to, round: 1, angle: 0 });
const pattern = (parts: object[], accessories: object[] = []) => ({
  schemaVersion: 1,
  gauge: { stitchMm: 5, roundMm: 5 },
  yarns: [{ id: 'A', name: LONG, color: '#8a5a3c' }],
  parts,
  accessories,
});

// 裏で控えを残す読み込みが、終わるときに途中でも、テストの失敗にしない
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test('320px でも、長い部品名と 40 個の部品と大きい数ではみ出さない', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page, 'patterns-9@example.com');
  const huge = pattern(
    [
      part('p0', LONG, [], 100),
      // 相手の個数を掛けて、目数を大きくする
      part(
        'p1',
        LONG,
        Array.from({ length: 40 }, () => on('p0')),
        100,
      ),
      ...Array.from({ length: 38 }, (_, i) => part(`q${String(i)}`, LONG, [on('p1')])),
    ],
    [
      {
        id: 'x',
        kind: 'safety-eye',
        name: LONG,
        sizeMm: 1000,
        note: 'W'.repeat(200),
        url: `https://${'w'.repeat(300)}.example/`,
        placements: [on('p0')],
      },
    ],
  );
  await page.route(
    '**/api/works/*/versions/2',
    rewrite((body: object) => ({ ...body, pattern: huge })),
  );
  await page.route(
    '**/api/works/*/versions',
    rewrite((body: { versions: object[] }) => ({
      versions: body.versions.map((one) => ({ ...one, reason: 'W'.repeat(300) })),
    })),
  );

  await link(page, '見本のくま 編み物作品 確認中').click();
  await fits(page);
  await link(page, '編み図').click();
  await expect(page.getByRole('group', { name: '部品' }).getByRole('button')).toHaveCount(40);
  await fits(page);
  await link(page, '材料を見る').click();
  await expect(page.getByRole('heading', { name: '付属品' })).toBeVisible();
  await fits(page);
  await button(page, '戻る').click();
  await link(page, '版 2').click();
  await expect(page.getByRole('listitem')).toHaveCount(2);
  await fits(page);
  await button(page, '版 2 を確定する').click();
  await expect(button(page, 'まだ確定しない')).toBeVisible();
  await fits(page, 'dialog');
  await fits(page);
});

test('320px でも、長い作品名とかぎ針の号で、材料と版の履歴がはみ出さない', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page, 'patterns-10@example.com');
  await page.route(
    /\/api\/works\/[^/]+$/,
    rewrite((body: object) => ({ ...body, name: LONG, hookSize: LONG.slice(0, 20) })),
  );
  await link(page, '見本のくま 編み物作品 確認中').click();
  await link(page, '編み図を見る').click();
  await link(page, '材料を見る').click();
  await expect(page.getByRole('heading', { name: '道具など' })).toBeVisible();
  await fits(page);
  await button(page, '戻る').click();
  await link(page, '版 2').click();
  await expect(page.getByRole('listitem')).toHaveCount(2);
  await fits(page);
});

test('同じ名前の部品があっても、部品を切り替えた後に前の「付ける所」が残らない', async ({
  page,
}) => {
  await signIn(page, 'patterns-5@example.com');
  const same = pattern([
    part('a', '腕'),
    part('b', '腕'),
    part('c', 'かざり', [on('a'), on('b')]),
    part('d', '胴', [on('c')]),
  ]);
  await page.route(
    '**/api/works/*/versions/2',
    rewrite((body: object) => ({ ...body, pattern: same })),
  );
  await link(page, '見本のくま 編み物作品 確認中').click();
  await link(page, '編み図を見る').click();
  const places = page.locator('.places li');
  for (let i = 0; i < 2; i += 1) {
    await button(page, 'かざり ×2').click();
    await button(page, '胴 ×2').click();
    await expect(places).toHaveText(['かざりの 1 段目、正面']);
  }
});

test('版の履歴から確定した後は、「戻る」1 回で一覧に出る', async ({ page }) => {
  await signIn(page, 'patterns-6@example.com');
  await link(page, '見本のくま 編み物作品 確認中').click();
  await link(page, '編み図を見る').click();
  await link(page, '版 2').click();
  await button(page, '版 2 を確定する').click();
  await button(page, '確定する').click();
  await expect(page.getByRole('status').filter({ hasText: '版 2 を確定しました' })).toBeVisible();
  await button(page, '戻る').click();
  await expect(title(page, '作品')).toBeVisible();
});

test('「全員」の作品は、別の人が画面から確定できる', async ({ page, browser }) => {
  await signIn(page, 'patterns-7@example.com');
  await link(page, '見本の花のモチーフ 編み物作品 確認中').click();
  await button(page, '作品のメニュー').click();
  await page.getByRole('switch', { name: '全員に見せる' }).click();
  await expect(page.getByRole('switch', { name: '全員に見せる' })).toBeChecked();
  const url = page.url();

  const context = await browser.newContext();
  const other = await context.newPage();
  await signIn(other, 'patterns-8@example.com');
  await other.goto(url);
  await expect(other.getByRole('banner')).toContainText('ほかの人の作品');
  await button(other, 'これで確定').click();
  await button(other, '確定する').click();
  await expect(other.getByRole('status').filter({ hasText: '版 1 を確定しました' })).toBeVisible();
  await context.close();

  await page.reload();
  await expect(page.getByRole('main')).toContainText('確定');
  await expect(button(page, 'これで確定')).toBeHidden();
});
