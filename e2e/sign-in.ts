import { expect, type Page } from '@playwright/test';

const SINK = 'http://127.0.0.1:8792/emails';

/** メールの受け皿 (tools/mail-sink) に届いた番号を、古い順に返す */
async function codesFor(email: string): Promise<string[]> {
  const response = await fetch(`${SINK}?to=${encodeURIComponent(email)}`);
  const emails = (await response.json()) as { text: string }[];
  return emails.flatMap(({ text }) => /[0-9]{6}/.exec(text) ?? []);
}

/** 出ているログインの画面で、アドレスを入れて、届いた番号を入れるところまで進む */
export async function enterByCode(page: Page, email: string) {
  const before = (await codesFor(email)).length;
  await page.getByLabel('メールアドレス').fill(email);
  await page.getByRole('button', { name: '番号を送る' }).click();
  await expect(page.getByRole('heading', { name: '番号を入力' })).toBeVisible();
  await expect.poll(async () => (await codesFor(email)).length).toBeGreaterThan(before);
  await page.getByLabel('番号', { exact: true }).fill((await codesFor(email)).at(-1) ?? '');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
}

/** ログインして、勧められたパスキーは登録せずに一覧まで進む。1 つのアドレスは 1 時間に 5 通まで */
export async function signIn(page: Page, email: string) {
  await page.goto('/');
  await enterByCode(page, email);
  await page.getByRole('button', { name: 'あとで' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '作品' })).toBeVisible();
}

/** 仮想のパスキーの端末を付ける。`setPresence(false)` で、人が応えない端末にする */
export async function addAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return {
    /** 指紋や顔が通るか */
    setVerified: (isUserVerified: boolean) =>
      cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified }),
    setPresence: (enabled: boolean) =>
      cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled }),
  };
}
