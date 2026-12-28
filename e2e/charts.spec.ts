// 記号図で段を選び、入れるものを選んで印刷するまで。見本の編み図は tools/sample/seed.ts が入れる
import { expect, type Page, test } from '@playwright/test';
import { signIn } from './sign-in.ts';
import { picture, readApi } from './support.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const fits = async (page: Page) => {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
};
/** 印刷の窓は、テストでは開けない。呼ばれたことと、そのときの紙の枚数と写真を残す */
const watchPrint = (page: Page) =>
  page.addInitScript(() => {
    window.print = () => {
      const images = [...document.querySelectorAll<HTMLImageElement>('.paper img')];
      document.body.dataset['printed'] = [
        document.querySelectorAll('.paper').length,
        images.filter((image) => image.complete && image.naturalWidth > 0).length,
        images.length,
      ].join();
    };
  });
const printed = (page: Page) => page.locator('body');
const openPattern = async (page: Page, name: string) => {
  await page.getByRole('link', { name }).click();
  await link(page, '編み図').click();
};

// 裏で控えを残す読み込みが、終わるときに途中でも、テストの失敗にしない
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test('表 → 記号図 → 段を選ぶ → 印刷する内容を選ぶ → 印刷', async ({ page }) => {
  const errors: string[] = [];
  await watchPrint(page);
  await signIn(page, 'charts-1@example.com');
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.setViewportSize({ width: 320, height: 800 });
  await openPattern(page, '見本のくま');
  await button(page, '記号図').click();
  const status = page.getByRole('status');
  await expect(status).toContainText('1 段目、6 目');
  await expect(page.getByRole('main')).toContainText('減らし目');
  await fits(page);

  // ボタンと、図を押すことの、どちらでも段を選べる
  for (let i = 0; i < 5; i += 1) await button(page, '次の段へ').click();
  await expect(status).toContainText('6 段目、36 目');
  await expect(status).toContainText('（細編み 4、増し目 1）×6');
  const frame = page.getByRole('group', { name: '頭の記号図' });
  const chart = page.getByRole('img', { name: /1〜15 段の記号図/ });
  await expect(chart).toHaveAccessibleName(/6 段目を選んでいます/);
  const box = await frame.boundingBox();
  if (!box) throw new Error('図がない');
  await frame.click({ position: { x: box.width - 6, y: box.height / 2 } });
  await expect(status).toContainText('15 段目、18 目');
  await expect(button(page, '次の段へ')).toBeDisabled();

  // キーボードで大きくして動かし、元に戻す
  const whole = await chart.getAttribute('viewBox');
  await frame.focus();
  await page.keyboard.press('+');
  const near = await chart.getAttribute('viewBox');
  expect(near).not.toBe(whole);
  await page.keyboard.press('ArrowRight');
  expect(await chart.getAttribute('viewBox')).not.toBe(near);
  await page.keyboard.press('0');
  expect(await chart.getAttribute('viewBox')).toBe(whole);
  // 引いて動かしたときは、段を選ばない
  await button(page, '図を大きく').click();
  const zoomed = await chart.getAttribute('viewBox');
  await page.mouse.move(box.x + 100, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + 140, { steps: 4 });
  await page.mouse.up();
  expect(await chart.getAttribute('viewBox')).not.toBe(zoomed);
  await expect(status).toContainText('15 段目');
  // 枠の外で離した後は、マウスを動かしても図は動かない
  await page.mouse.move(box.x + 2, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x - 2, box.y + 100);
  await page.mouse.up();
  const rested = await chart.getAttribute('viewBox');
  await page.mouse.move(box.x + 80, box.y + 160, { steps: 3 });
  expect(await chart.getAttribute('viewBox')).toBe(rested);

  // 部品を替えると、1 段目からになる。糸を替える段が分かる
  await button(page, '胴').click();
  await expect(status).toContainText('1 段目、6 目');
  await expect(page.getByRole('main')).toContainText('帯の所はベージュ（6〜7 段）');

  await link(page, '印刷').click();
  await expect(page.getByRole('heading', { level: 1, name: '印刷' }).first()).toBeVisible();
  await expect(page.getByText('見本のくま、版 2')).toBeVisible();
  await expect(status).toHaveText('A4 で 2 枚');
  await fits(page);
  const papers = page.locator('.papers');
  // 見本に写真はないので、3D だけになる
  await expect(page.getByRole('checkbox')).toHaveCount(5);
  await expect(
    papers.getByRole('img', { name: '見本のくまの立体', includeHidden: true }),
  ).toHaveCount(1);
  await page.getByRole('checkbox', { name: '3D' }).uncheck();
  await expect(papers).toContainText('版 2（確認中）');
  await expect(papers).toContainText('さし目を、頭の 9 段目、左右 22 度に差す（綿を詰める前）');
  await page.getByRole('checkbox', { name: '記号図' }).uncheck();
  await expect(status).toHaveText('A4 で 1 枚');
  await expect(papers).not.toContainText('記号の見方');
  for (const name of ['材料と付属品', '編み図表', '組み立て']) {
    await page.getByRole('checkbox', { name }).uncheck();
  }
  await expect(status).toHaveText('選んでください');
  await expect(button(page, '印刷する')).toBeDisabled();
  await page.getByRole('checkbox', { name: '記号図' }).check();
  await button(page, '印刷する').click();
  await expect(printed(page)).toHaveAttribute('data-printed', /^[12],0,0$/);

  // 材料の画面にも入り口がある。戻ると、元の画面に出る
  await button(page, '戻る').click();
  await link(page, '材料を見る').click();
  await link(page, '印刷').click();
  await button(page, '戻る').click();
  await expect(page.getByRole('heading', { level: 1, name: '材料' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('PDF の枚数は、画面に出した枚数と同じ', async ({ page }) => {
  await signIn(page, 'charts-2@example.com');
  for (const [name, count] of [
    ['見本のくま', 2],
    ['見本の花のモチーフ', 2],
  ] as const) {
    await page.goto('/');
    await openPattern(page, name);
    await link(page, '印刷').click();
    await expect(page.getByRole('status')).toHaveText(`A4 で ${String(count)} 枚`);
    const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1');
    expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(count);
  }
});

test('縞の長い編み地でも、図も糸の説明も紙からはみ出さない', async ({ page }) => {
  await signIn(page, 'charts-7@example.com');
  const name = 'W'.repeat(60);
  await page.route('**/versions/2', async (route) => {
    const response = await route.fetch();
    const version = (await response.json()) as { pattern: object };
    const yarns = ['A', 'B', 'C'].map((id) => ({
      id,
      name: `${id}${name.slice(1)}`,
      color: '#8a5a3c',
    }));
    const stripes = (n: number, count: number) => ({
      name,
      start: { type: 'chain', count: n },
      mode: 'flat',
      stuffing: 'none',
      rounds: Array.from({ length: count }, (_, i) => ({
        yarn: 'ABC'.charAt(i % 3),
        ops: [{ st: 'sc', n }],
      })),
    });
    const parts = [
      { id: 'a', ...stripes(20, 80) },
      { id: 'b', ...stripes(50, 120) },
      { id: 'c', ...stripes(8, 200) },
    ];
    await route.fulfill({
      json: { ...version, pattern: { ...version.pattern, yarns, parts, accessories: [] } },
    });
  });
  await openPattern(page, '見本のくま');
  await link(page, '印刷').click();
  await expect(page.getByRole('status')).toHaveText(/A4 で \d+ 枚/);
  const papers = await page.locator('.paper').count();
  const bottoms = await page
    .locator('.piece')
    .evaluateAll((pieces) =>
      (pieces as HTMLElement[]).map((piece) => piece.offsetTop + piece.offsetHeight),
    );
  // 紙の 1,020 px は、print-pages.ts の PAPER.height
  expect(Math.max(...bottoms)).toBeLessThanOrEqual(1_020);
  const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1');
  expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(papers);
});

test('写真は、読み終わってから印刷する。読めない写真は、次の写真に替える', async ({ page }) => {
  // 控えを残せない端末では、写真を毎回サーバーから読む
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'indexedDB');
    Reflect.deleteProperty(Window.prototype, 'indexedDB');
  });
  await watchPrint(page);
  await signIn(page, 'charts-3@example.com');
  await page.getByRole('link', { name: '見本のくま' }).click();
  await link(page, '写真を足す').click();
  const files = [];
  for (const name of ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']) files.push(await picture(page, name));
  await page.locator('input[type=file]').first().setInputFiles(files);
  await page.getByRole('button', { name: '保存' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '見本のくま' })).toBeVisible();
  const id = /works\/([^/]+)/.exec(page.url())?.[1] ?? '';
  const response = await readApi(page, `/api/works/${id}`);
  const { photos } = (await response.json()) as { photos: { id: string; view: string }[] };
  // 紙に入れる順。正面が先
  const order = photos.toSorted((a, b) => Number(b.view === 'front') - Number(a.view === 'front'));
  const [first = '', second = '', ...rest] = order.map((photo) => photo.id);
  await page.goto(`${page.url()}/pattern`);

  // 1 枚目は読めず、代わりに入る 2 枚目は遅れて届く。残りは使わない
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const asked = page.waitForRequest(`**/photos/${second}`);
  await page.route('**/photos/*', async (route) => {
    const url = route.request().url();
    if ([first, ...rest].some((id) => url.endsWith(id))) {
      await route.fulfill({ status: 500, json: { error: 'internal_error' } });
      return;
    }
    if (url.endsWith(second)) await held;
    await route.continue();
  });
  await link(page, '印刷').click();
  await expect(page.getByRole('checkbox', { name: '写真' })).toBeChecked();
  await button(page, '印刷する').click();
  await asked;
  await expect(button(page, '写真を読み込んでいます…')).toBeDisabled();
  await expect(printed(page)).not.toHaveAttribute('data-printed');
  release();
  await expect(printed(page)).toHaveAttribute('data-printed', /,2,2$/);
  await expect(page.locator('.paper img[data-photo]')).toHaveCount(1);
  await expect(page.getByRole('alert')).toContainText('読めない写真があった');
  await page.getByRole('checkbox', { name: '写真' }).uncheck();
  await expect(page.locator('.paper img')).toHaveCount(0);
});

test('前の版の画面から履歴に進んで確定しても、確定した版の画面に出る', async ({ page }) => {
  await signIn(page, 'charts-4@example.com');
  await openPattern(page, '見本のくま');
  await link(page, '版 2').click();
  await link(page, '版 1 を見る').click();
  await expect(page.getByRole('main')).toContainText('前の版を見ています');
  await link(page, '版 1').click();
  await button(page, '版 2 を確定する').click();
  await button(page, '確定する').click();
  await expect(page.getByRole('status').filter({ hasText: '版 2 を確定しました' })).toBeVisible();
  await expect(page).toHaveURL(/\/pattern$/);

  // 確定した後の画面からも印刷できる
  await link(page, '編み図を印刷').click();
  await expect(page.locator('.papers')).toContainText('版 2（確定）');
});

test('広い画面では、ヘッダから印刷に進む。前の版なら、その版を印刷する', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, 'charts-5@example.com');
  await page.getByRole('link', { name: '見本のくま' }).click();
  await link(page, '版の履歴').click();
  await link(page, '版 1 を見る').click();
  await button(page, '記号図').click();
  await fits(page);
  await link(page, '印刷').click();
  await expect(page.locator('.papers')).toContainText('版 1（前の版、確認中）');
});

test('上限いっぱいの部品は、段の範囲を選んで見る。印刷も止まらない', async ({ page }) => {
  await signIn(page, 'charts-6@example.com');
  const rounds = Array.from({ length: 200 }, () => ({ yarn: 'A', ops: [{ st: 'sc', n: 400 }] }));
  await page.route('**/versions/2', async (route) => {
    const response = await route.fetch();
    const version = (await response.json()) as { pattern: { parts: object[] } };
    const parts = version.pattern.parts.map((part) => ({ ...part, rounds }));
    await route.fulfill({ json: { ...version, pattern: { ...version.pattern, parts } } });
  });
  await openPattern(page, '見本のくま');
  await button(page, '記号図').click();
  const range = page.getByLabel('描く段');
  await expect(range.locator('option')).toHaveCount(29);
  await range.selectOption({ label: '197〜200 段目' });
  await expect(page.getByRole('status')).toContainText('197 段目、400 目');
  // 前の段へ戻ると、描く範囲も替わる
  await button(page, '前の段へ').click();
  await expect(range).toHaveValue('190');
  await link(page, '印刷').click();
  await expect(page.locator('.papers')).toContainText('目が多いので、記号図は印刷しません');
});
