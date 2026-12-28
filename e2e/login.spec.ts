// 本物の Worker と D1 (手元)、手元のメールの受け皿、仮想のパスキーで、入って出るまで
import { expect, type Page, test } from '@playwright/test';
import { addAuthenticator, enterByCode, signIn } from './sign-in.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const title = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });
const fits = async (page: Page) => {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
};

test('番号でログイン → パスキーを登録 → ログアウト → パスキーでログイン → 外す', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const device = await addAuthenticator(page);
  await page.setViewportSize({ width: 320, height: 640 });

  // ログインの前は、どのパスでもログインの画面
  await page.goto('/settings');
  await expect(title(page, 'amizu')).toBeVisible();
  await fits(page);
  await button(page, '番号を送る').click();
  await expect(page.getByRole('alert')).toHaveText('メールアドレスを確かめてください。');
  await enterByCode(page, 'login-1@example.com');

  // 途中でやめても、もう一度試せる
  await expect(page.getByRole('heading', { name: /次からは、顔や指紋で/ })).toBeVisible();
  await fits(page);
  await device.setVerified(false);
  await button(page, 'パスキーを登録').click();
  await expect(page.getByRole('alert')).toContainText('登録しませんでした');
  await device.setVerified(true);
  await button(page, 'パスキーを登録').click();

  // 開いていたパスに戻る
  await expect(title(page, '設定')).toBeVisible();
  await expect(page.getByText('login-1@example.com')).toBeVisible();
  await expect(page.getByText('スマートフォンのパスキー')).toBeVisible();
  await expect(page.getByText('未使用')).toBeVisible();
  await expect(page.getByText('まで、全員の合計')).toBeVisible();
  await fits(page);

  await button(page, 'ログアウト').click();
  await expect(title(page, 'amizu')).toBeVisible();
  await page.reload();
  await expect(title(page, 'amizu')).toBeVisible();

  await button(page, 'パスキーでログイン').click();
  await expect(title(page, '作品')).toBeVisible();
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByText('今日使用')).toBeVisible();

  // 同じ端末には 2 つ作れない
  await page.getByRole('link', { name: 'パスキーを足す' }).click();
  await button(page, 'パスキーを登録').click();
  await expect(page.getByRole('alert')).toContainText('もう登録してあります');
  await button(page, 'あとで').click();

  await button(page, 'スマートフォンのパスキーを外す').click();
  await button(page, '外す').click();
  await expect(page.getByRole('listitem')).toHaveCount(0);
  await button(page, 'ログアウト').click();
  await button(page, 'パスキーでログイン').click();
  await expect(page.getByRole('alert')).toContainText('このパスキーは使えませんでした');
  // ログインしていない 401 と、外したパスキーの 400 だけ
  for (const error of errors) expect(error).toMatch(/status of 40[01]/);
});

test('ログインから時間がたっていたら、し直してからパスキーを足す', async ({ page }) => {
  await addAuthenticator(page);
  await signIn(page, 'login-6@example.com');
  await page.goto('/settings/passkey');
  await page.route(
    '**/api/passkeys/challenge',
    (route) => route.fulfill({ status: 403, json: { error: 'login_again' } }),
    { times: 1 },
  );
  await button(page, 'パスキーを登録').click();
  await expect(page.getByRole('dialog')).toContainText('もう一度ログインしてください');
  await enterByCode(page, 'login-6@example.com');
  await expect(page.getByRole('alert')).toContainText('ログインできました');
  await button(page, 'パスキーを登録').click();
  await expect(page.getByText('スマートフォンのパスキー')).toBeVisible();
});

test('端末がパスキーに応えなくても、番号で入れる', async ({ page }) => {
  const device = await addAuthenticator(page);
  await device.setPresence(false);
  await page.goto('/');
  await button(page, 'パスキーでログイン').click();
  await enterByCode(page, 'login-2@example.com');
  // 登録の途中で応えなくても、後回しにできる
  await button(page, 'パスキーを登録').click();
  await button(page, 'あとで').click();
  await expect(title(page, '作品')).toBeVisible();
});

test('challenge を待つ間にほかへ移ったら、端末の窓を出さず、パスキーも作らない', async ({
  page,
}) => {
  await addAuthenticator(page);
  await page.goto('/');
  await enterByCode(page, 'login-7@example.com');
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/api/passkeys/challenge', async (route) => {
    await held;
    await route.continue();
  });
  const added: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/passkeys')) added.push('x');
  });
  const asked = page.waitForRequest('**/api/passkeys/challenge');
  await button(page, 'パスキーを登録').click();
  await asked;
  await button(page, 'あとで').click();
  const answered = page.waitForResponse('**/api/passkeys/challenge');
  answer();
  await (await answered).finished();
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByText('login-7@example.com')).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveCount(0);
  expect(added).toEqual([]);
});

test('パスキーに対応しないブラウザでは、メールだけで使える', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'PublicKeyCredential');
  });
  await page.goto('/');
  await expect(button(page, '番号を送る')).toBeVisible();
  await expect(button(page, 'パスキーでログイン')).toBeHidden();
  await enterByCode(page, 'login-3@example.com');
  await expect(title(page, '作品')).toBeVisible();
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByText('パスキーに対応していません')).toBeVisible();
  await expect(page.getByRole('link', { name: 'パスキーを足す' })).toBeHidden();
});

test('番号の入力は、読み直しても続けられる。間違えると知らせる', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('メールアドレス').fill('login-4@example.com');
  await button(page, '番号を送る').click();
  await expect(title(page, '番号を入力')).toBeVisible();
  await expect(page.getByRole('button', { name: /もう一度送る（あと/ })).toBeDisabled();
  await page.reload();
  await expect(page.getByText('login-4@example.com')).toBeVisible();
  const code = page.getByLabel('番号', { exact: true });
  await code.fill('１２３');
  await button(page, 'ログイン').click();
  await expect(page.getByRole('alert')).toContainText('6 桁');
  // 許可していないアドレスと同じ文になる
  await code.fill('0000000');
  await expect(code).toHaveValue('000 000');
  await button(page, 'ログイン').click();
  await expect(page.getByRole('alert')).toContainText('番号が違うか');
  await button(page, '戻る').click();
  await expect(title(page, 'amizu')).toBeVisible();
});

test('登録の途中でログインが切れても、入力を残したままログインして続けられる', async ({ page }) => {
  await signIn(page, 'login-5@example.com');
  await page.getByRole('link', { name: '作品を登録' }).click();
  await page.getByLabel('名前', { exact: true }).fill('書きかけのくま');
  await page.context().clearCookies();
  await button(page, '登録する').click();
  const over = page.getByRole('dialog', { name: 'ログイン' });
  await expect(over).toContainText('ログインが切れました');

  // いったん戻っても、入力は残る
  await button(page, 'ログインせずに戻る').click();
  await expect(page.getByLabel('名前', { exact: true })).toHaveValue('書きかけのくま');
  await expect(page.getByRole('alert')).toContainText('ログインが切れました');

  await button(page, '登録する').click();
  await enterByCode(page, 'login-5@example.com');
  await expect(title(page, '書きかけのくま')).toBeVisible();

  // 開いている窓の上にも出せる
  await button(page, '作品のメニュー').click();
  await page.context().clearCookies();
  await page.getByRole('switch', { name: '全員に見せる' }).click();
  await enterByCode(page, 'login-5@example.com');
  await expect(page.getByRole('switch', { name: '全員に見せる' })).toBeChecked();

  // 別の人が入ったら、前の人の画面と操作を残さない
  await page.keyboard.press('Escape');
  await page.goto('/works/new');
  await page.getByLabel('名前', { exact: true }).fill('前の人の作品');
  await page.context().clearCookies();
  await button(page, '登録する').click();
  await expect(page.getByLabel('メールアドレス')).toHaveValue('login-5@example.com');
  await expect(over).toContainText('ほかのアドレスで入ると、入力したものは消えます');
  await enterByCode(page, 'login-6@example.com');
  await expect(page.getByLabel('名前', { exact: true })).toHaveValue('');
  await page.goto('/');
  await expect(page.getByText('書きかけのくま')).toBeVisible();
  await expect(page.getByText('前の人の作品')).toBeHidden();
});
