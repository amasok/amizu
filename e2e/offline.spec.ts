// 本物の build と Service Worker で、圏外にして開き直し、見ることと印刷ができるか。消えるべきときに消えるか
import { readFileSync } from 'node:fs';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { serveOther } from './other-version.ts';
import { enterByCode, signIn } from './sign-in.ts';
import { picture } from './support.ts';

test.use({ serviceWorkers: 'allow' });

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const title = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });
const band = (page: Page) => page.locator('.offline-band');
const bear = (page: Page) => page.getByRole('link', { name: /^見本のくま/ });

/** 端末に残っているもの。控えの行の名前と、Cache にある URL */
const kept = (page: Page) =>
  page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('amizu');
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(new Error('控えを開けない'));
      };
    });
    const items = await new Promise<string[]>((resolve) => {
      const request = database.transaction('items').objectStore('items').getAllKeys();
      request.onsuccess = () => {
        resolve(request.result.map(String));
      };
    });
    // ほかのテストの「全員」の作品も並ぶので、自分の作品を分けておく
    const mine = await new Promise<string[]>((resolve) => {
      const request = database.transaction('items').objectStore('items').get('list');
      request.onsuccess = () => {
        const list = request.result as { works: { id: string; mine: boolean }[] } | undefined;
        resolve((list?.works ?? []).filter((work) => work.mine).map(({ id }) => id));
      };
    });
    database.close();
    const cached: string[] = [];
    for (const name of await caches.keys()) {
      for (const { url } of await (await caches.open(name)).keys()) {
        cached.push(new URL(url).pathname);
      }
    }
    return { items, mine, cached };
  });
/** 見本の 2 つの作品と編み図 (と写真) と、画面の部品を残し終えるまで待つ */
async function waitUntilKept(page: Page, photos = 0) {
  await expect
    .poll(async () => {
      const { items, mine } = await kept(page);
      const has = (prefix: string) => items.some((key) => key.startsWith(prefix));
      return [
        mine.length,
        mine.every((id) => has(`work/${id}`) && has(`pattern/${id}/`)),
        items.filter((key) => key.startsWith('photo/')).length >= photos,
      ];
    })
    .toEqual([2, true, true]);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
}
const goOffline = (context: BrowserContext) => context.setOffline(true);

// 裏で控えを残す読み込みが、終わるときに途中でも、テストの失敗にしない
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test('圏外で開き直しても、見ることと印刷ができる。直す操作は押せない。つながると新しくなる', async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signIn(page, 'offline-1@example.com');
  await bear(page).click();
  await link(page, '写真を足す').click();
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles([await picture(page, 'a.jpg'), await picture(page, 'b.jpg')]);
  await button(page, '保存する').click();
  await expect(title(page, '見本のくま')).toBeVisible();
  const detail = new URL(page.url()).pathname;
  await page.goto('/');
  await waitUntilKept(page, 2);

  await goOffline(context);
  await page.goto('/');
  await expect(band(page)).toContainText(/圏外です。今日 \d+:\d\d の控えを見ています/);
  await expect(page.getByRole('listitem').filter({ hasText: '見本のくま' })).toBeVisible();
  await expect
    .poll(() => page.locator('img.cover').evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(300);
  await expect(page.getByRole('link', { name: '作品を登録' })).toBeDisabled();
  await expect(page.getByText('登録は、つながってからできます')).toBeVisible();

  await bear(page).click();
  await expect(page.getByRole('main').getByRole('img')).toHaveCount(2);
  await button(page, '作品のメニュー').click();
  await expect(page.getByRole('link', { name: /作品を直す/ })).toBeDisabled();
  await expect(page.getByRole('switch', { name: '全員に見せる' })).toBeDisabled();
  await expect(button(page, '作品を削除')).toBeDisabled();
  await button(page, '閉じる').click();

  // 開き直しても、どのパスからでも始められる
  await page.goto(`${detail}/pattern`);
  await expect(page.getByRole('table')).toBeVisible();
  await button(page, '記号図').click();
  await expect(page.locator('.chart-frame svg')).toBeVisible();
  await link(page, '材料を見る').click();
  await expect(page.getByRole('heading', { name: '付属品' })).toBeVisible();
  await page.goto(`${detail}/3d`);
  await expect(page.locator('.solid-frame canvas')).toBeVisible();
  await link(page, '写真と見比べる').click();
  await expect(button(page, 'これで確定')).toBeDisabled();
  await page.goto(`${detail}/versions`);
  await expect(page.getByRole('listitem')).toHaveCount(2);
  await expect(button(page, '版 2 を確定する')).toBeDisabled();
  // 残していない版は、そう知らせる
  await link(page, '版 1 を見る').click();
  await expect(page.getByRole('alert')).toContainText('まだこの端末に控えがありません');

  await page.goto(`${detail}/print`);
  await page.evaluate(() => {
    window.print = () => {
      document.documentElement.dataset['printed'] = 'yes';
    };
  });
  await button(page, '印刷する').click();
  await expect(page.locator('html')).toHaveAttribute('data-printed', 'yes');
  await expect(page.locator('.paper img[data-photo]')).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);

  await page.goto(`${detail}/photos/0`);
  await expect(page.getByRole('alert')).toContainText('写真が見つかりません');
  await page.goto('/settings');
  await expect(page.getByRole('main')).toContainText('つながってから使えます');
  await expect(page.getByRole('main')).toContainText(/作品 \d+ つを、この端末に残しています/);

  // つながると、読み直さなくても新しくなる
  await page.goto('/');
  await expect(band(page)).toBeVisible();
  await page.route('**/api/works', async (route) => {
    const response = await route.fetch();
    const { works } = (await response.json()) as { works: { name: string }[] };
    await route.fulfill({
      json: { works: works.map((work) => ({ ...work, name: `新しい${work.name}` })) },
    });
  });
  await context.setOffline(false);
  await expect(page.getByText('新しい見本のくま')).toBeVisible();
  await expect(band(page)).toBeHidden();
  await expect(page.getByRole('link', { name: '作品を登録' })).toBeEnabled();
  expect(errors).toEqual([]);
});

test('写真だけが届かない端末でも、圏外にせず、要求をくり返さない', async ({ page }) => {
  // 控えを残せない端末では、写真を毎回サーバーから読む
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'indexedDB');
    Reflect.deleteProperty(Window.prototype, 'indexedDB');
  });
  await page.clock.install();
  await signIn(page, 'offline-10@example.com');
  await bear(page).click();
  await link(page, '写真を足す').click();
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles([await picture(page, 'a.jpg')]);
  await button(page, '保存する').click();
  await expect(title(page, '見本のくま')).toBeVisible();

  await page.route('**/api/works/*/photos/*', (route) => route.abort());
  const sent: string[] = [];
  page.on('request', (request) => sent.push(new URL(request.url()).pathname));
  const countOf = (path: string) => sent.filter((one) => one === path).length;
  await page.goto('/');
  await expect(page.getByRole('main').getByText('読めません')).toBeVisible();
  // 画面の時計で 20 秒。止まらなければ、1 回進めるたびに増える
  for (let i = 0; i < 40; i += 1) await page.clock.runFor(500);
  // 開いたときと、写真が届かないので確かめたとき
  expect(countOf('/api/session')).toBeLessThanOrEqual(2);
  expect(countOf('/api/works')).toBe(1);
  await expect(band(page)).toBeHidden();
  await expect(link(page, '作品を登録')).toBeEnabled();
});

test('書いている途中で圏外になっても、入力は残り、つながれば登録できる', async ({
  page,
  context,
}) => {
  await signIn(page, 'offline-2@example.com');
  await link(page, '作品を登録').click();
  const name = page.getByLabel('名前', { exact: true });
  await name.fill('圏外のくま');
  await goOffline(context);
  await expect(button(page, '登録する')).toBeDisabled();
  await expect(page.getByText('この画面を閉じなければ、入力は残ります')).toBeVisible();
  await context.setOffline(false);
  await expect(name).toHaveValue('圏外のくま');
  await button(page, '登録する').click();
  await expect(title(page, '圏外のくま')).toBeVisible();
});

test('圏外でログアウトすると、何も見えず、何も残らない。つながると、サーバーからもログアウトする', async ({
  page,
  context,
}) => {
  await signIn(page, 'offline-3@example.com');
  await waitUntilKept(page);
  const tab = await context.newPage();
  await tab.goto('/');
  await expect(bear(tab)).toBeVisible();

  await goOffline(context);
  await page.goto('/settings');
  await button(page, 'ログアウト').click();
  await expect(title(page, 'amizu')).toBeVisible();
  // ほかのタブからも消える
  await expect(title(tab, 'amizu')).toBeVisible();
  const { items, cached } = await kept(page);
  expect(items).toEqual(['epoch']);
  expect(cached.filter((path) => /^\/(?:api|photos|mcp|works)/.test(path))).toEqual([]);
  expect(cached).toContain('/');
  await page.goto('/');
  await expect(title(page, 'amizu')).toBeVisible();
  await expect(band(page)).toContainText('圏外です');
  await expect(page.getByText('見本のくま')).toBeHidden();

  // 開いたままでも、つながったときにサーバーのセッションを消す
  const ended = context.waitForEvent('requestfinished', (request) =>
    request.url().endsWith('/api/logout'),
  );
  await context.setOffline(false);
  await ended;
  await expect.poll(async () => (await page.request.get('/api/session')).status()).toBe(401);
  await expect(band(page)).toBeHidden();
  await enterByCode(page, 'offline-3@example.com');
  await expect(page.getByRole('heading', { name: /次からは、顔や指紋で/ })).toBeVisible();
});

test('ほかの端末からログアウトされていたら、つながったときに控えを消す', async ({
  page,
  context,
}) => {
  await signIn(page, 'offline-4@example.com');
  await waitUntilKept(page);
  await goOffline(context);
  await page.goto('/');
  await expect(bear(page)).toBeVisible();
  await context.clearCookies();
  await context.setOffline(false);
  await expect(page.getByRole('dialog', { name: 'ログイン' })).toContainText(
    'ログインが切れました',
  );
  await expect.poll(async () => (await kept(page)).items).toEqual(['epoch']);
  await goOffline(context);
  await page.goto('/');
  await expect(page.getByText('見本のくま')).toBeHidden();
});

test('別の人がログインしたら、前の人の控えは残らない', async ({ page, context }) => {
  await signIn(page, 'offline-5@example.com');
  await waitUntilKept(page);
  const before = (await kept(page)).mine;
  await page.context().clearCookies();
  await signIn(page, 'offline-6@example.com');
  await waitUntilKept(page);
  const { items } = await kept(page);
  for (const id of before) expect(items.filter((key) => key.includes(id))).toEqual([]);
  await goOffline(context);
  await page.goto('/settings');
  await expect(page.getByRole('main')).toContainText(/作品 \d+ つ/);
});

test('新しい版は、使っている間は待ち、選ぶか開き直すと替わる。戻る道もある', async ({
  page,
  baseURL,
}) => {
  /** 配る版。空なら、build したまま */
  let version = '';
  let isIconBroken = false;
  const script = readFileSync('apps/web/dist/sw.js', 'utf8');
  const server = await serveOther(baseURL ?? '', (path) => {
    if (path === '/sw.js') {
      // 中身は同じで、版だけが違う Service Worker にする
      const body = version ? script.replace(/(version":")[0-9a-f]+/, `$1${version}`) : script;
      return { type: 'text/javascript', body };
    }
    return path === '/icon.svg' && isIconBroken
      ? { status: 500, type: 'text/plain', body: '' }
      : null;
  });
  const versions = () => page.evaluate(() => caches.keys());
  const update = async (next: string) => {
    version = next;
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration())?.update();
    });
  };
  try {
    await page.goto(server.url);
    await enterByCode(page, 'offline-7@example.com');
    await button(page, 'あとで').click();
    await expect(bear(page)).toBeVisible();
    await waitUntilKept(page);
    const [first = ''] = await versions();

    await update('second');
    await expect(band(page)).toContainText('新しい版の画面があります');
    // 書いている間は、入れ替えを勧めない
    await link(page, '作品を登録').click();
    await expect(band(page)).toBeHidden();
    await button(page, '閉じる').click();
    await button(page, '入れ替える').click();
    await expect(band(page)).toBeHidden();
    await expect(bear(page)).toBeVisible();
    // 前の版のタブのために、1 つ前の部品は残す
    await expect.poll(versions).toEqual([first, 'amizu-screens-second']);

    // 使わずに終わった版ではなく、開いているタブが使っている版の部品を残す
    await update('unused');
    await expect.poll(versions).toContain('amizu-screens-unused');
    await expect(band(page)).toBeVisible();
    await update('third');
    // 残し終えて、使わなかった版と入れ替わるまで待つ
    await page.evaluate(async () => {
      const { installing } = (await navigator.serviceWorker.getRegistration()) ?? {};
      await new Promise<void>((resolve) => {
        if (!installing || installing.state === 'installed') resolve();
        installing?.addEventListener('statechange', () => {
          resolve();
        });
      });
    });
    await expect.poll(versions).toContain('amizu-screens-third');
    await expect(band(page)).toBeVisible();
    await page.goto(server.url);
    await expect(bear(page)).toBeVisible();
    await expect(band(page)).toBeHidden();
    await expect.poll(versions).toEqual(['amizu-screens-second', 'amizu-screens-third']);

    // 一部でも読めない版は、入れない
    isIconBroken = true;
    await update('broken').catch(() => undefined);
    await expect.poll(versions).toEqual(['amizu-screens-second', 'amizu-screens-third']);
    isIconBroken = false;
    version = 'third';

    // 画面の控えが壊れても、捨てて読み直せる
    await page.evaluate(async () => {
      const headers = { 'Content-Type': 'text/html; charset=utf-8' };
      const cache = await caches.open('amizu-screens-third');
      await cache.put('/', new Response('<p>壊れた画面</p>', { headers }));
      for (const request of await cache.keys()) {
        if (!request.url.includes('/assets/')) continue;
        const broken = { headers: { 'Content-Type': 'text/javascript' } };
        await cache.put(request, new Response('throw new Error("壊れた部品")', broken));
      }
    });
    await page.goto(server.url);
    await expect(page.getByText('壊れた画面')).toBeVisible();
    await page.goto(`${server.url}/?reset`);
    await expect(bear(page)).toBeVisible();
    await expect(page).toHaveURL(`${server.url}/`);

    // サーバーが止まっても (ブラウザは圏外と思っていなくても)、控えで開ける
    await waitUntilKept(page);
    server.close();
    await page.goto(server.url);
    await expect(band(page)).toContainText('圏外です');
    await expect(bear(page)).toBeVisible();
  } finally {
    server.close();
  }
});

test('狭い画面で、立体の部品を読めなくても確定できる', async ({ page }) => {
  await signIn(page, 'offline-8@example.com');
  await bear(page).click();
  await link(page, '写真を足す').click();
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles([await picture(page, 'a.jpg')]);
  await button(page, '保存する').click();
  await waitUntilKept(page);
  // 控えも、サーバーのファイルもない
  await page.evaluate(async () => {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        if (request.url.includes('/assets/solid-')) await cache.delete(request);
      }
    }
  });
  await page.context().route('**/assets/solid-*.js', (route) => route.abort());
  await link(page, '写真と見比べる').click();
  await expect(page.getByRole('alert')).toContainText('画面を読み込めませんでした');
  await button(page, 'これで確定').click();
  await button(page, '確定する').click();
  await expect(page.getByRole('status').filter({ hasText: '版 2 を確定しました' })).toBeVisible();
});
