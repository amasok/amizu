import { LOGIN } from '@amizu/contract';

const RESEND_URL = 'https://api.resend.com/emails';
/** tools/mail-sink/server.ts。手元の開発とテストで、送ったことにしたメールを受け取る */
const LOCAL_SINK_URL = 'http://127.0.0.1:8792/emails';
const TIMEOUT = 10_000;

interface MailSettings {
  APP_ENV: string;
  RESEND_API_KEY?: string | undefined;
  MAIL_FROM?: string | undefined;
}

interface Destination {
  url: string;
  headers: Record<string, string>;
  from: string;
}

/**
 * メールの渡し先。手元の設定で localhost を開いたときだけ、受け皿に渡す。
 * デプロイ用の設定が受け皿を使わないことは、tools/deploy-config.test.ts が守る。
 * 鍵か差出人がなければ、例外を投げる
 */
export function mailDestination(env: MailSettings, url: URL): Destination {
  if (env.APP_ENV === 'local' && url.hostname === 'localhost') {
    return { url: LOCAL_SINK_URL, headers: {}, from: 'amizu@example.com' };
  }
  const { RESEND_API_KEY, MAIL_FROM } = env;
  if (!RESEND_API_KEY || !MAIL_FROM) throw new Error('login_not_configured');
  const headers = { Authorization: `Bearer ${RESEND_API_KEY}` };
  return { url: RESEND_URL, headers, from: MAIL_FROM };
}

export async function mailCode(
  { url, headers, from }: Destination,
  send: typeof fetch,
  to: string,
  code: string,
): Promise<void> {
  const response = await send(url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from,
      to: [to],
      subject: 'amizu のログイン番号',
      text: [
        `ログインの番号: ${code}`,
        '',
        `${String(LOGIN.codeMinutes)} 分で使えなくなります。だれにも教えないでください。`,
        '心当たりがなければ、何もしなくて大丈夫です。',
      ].join('\n'),
    }),
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error('mail_refused');
}
