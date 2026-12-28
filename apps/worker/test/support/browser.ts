import { type AddChallenge, type LoginChallenge, type Session, USER_HEADER } from '@amizu/contract';
import { Authenticator, type Overrides } from './authenticator.ts';
import { ORIGIN, type Server } from './server.ts';

/** ログインの前から使う 1 つのブラウザ。届いた Cookie を覚えて返す */
export class Browser {
  readonly cookies = new Map<string, string>();
  readonly server: Server;
  /** 画面が思っている利用者 */
  user: string | undefined;

  constructor(server: Server) {
    this.server = server;
  }

  /** 同じ Cookie を持つ別のタブ */
  tab(): Browser {
    const copy = new Browser(this.server);
    for (const [name, value] of this.cookies) copy.cookies.set(name, value);
    return copy;
  }

  async send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const entering = path.startsWith('/login');
    if (method !== 'GET' && !entering) this.user ??= await this.whoAmI();
    const response = await this.server.fetch(`/api${path}`, {
      method,
      headers: {
        ...(this.cookies.size > 0 && {
          Cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        }),
        ...(this.user !== undefined && { [USER_HEADER]: this.user }),
        ...(method !== 'GET' && { Origin: ORIGIN, 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    for (const line of response.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (/max-age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    if (entering && response.status === 200) {
      this.user = (await response.clone().json<Partial<Session>>()).userId ?? this.user;
    }
    return response;
  }

  /** 画面を開いたときに、だれかを確かめる */
  private async whoAmI(): Promise<string | undefined> {
    const response = await this.send('GET', '/session');
    return (await response.json<Partial<Session>>()).userId;
  }

  post(path: string, body: unknown = {}, headers?: Record<string, string>) {
    return this.send('POST', path, body, headers);
  }

  /** 番号を申し込み、届いた番号を返す */
  async requestCode(email: string): Promise<string> {
    const before = this.server.mails.length;
    await this.post('/login/code', { email });
    return codeIn(this.server.mails[before]?.text);
  }

  checkCode(email: string, code: string) {
    return this.post('/login/code/check', { email, code });
  }

  async loginByCode(email: string) {
    return this.checkCode(email, await this.requestCode(email));
  }

  /** セッションが使えるか */
  async isIn(): Promise<boolean> {
    return (await this.send('GET', '/session')).status === 200;
  }

  async addPasskey(key: Authenticator, overrides?: Overrides) {
    const response = await this.post('/passkeys/challenge');
    if (response.status !== 200) return response;
    const { challenge } = await response.json<AddChallenge>();
    return this.post('/passkeys', { ...(await key.attest(challenge, overrides)), device: 'phone' });
  }

  async challenge(): Promise<string> {
    return (await (await this.post('/login/passkey/challenge')).json<LoginChallenge>()).challenge;
  }

  async loginByPasskey(key: Authenticator, userId: string, overrides?: Overrides) {
    return this.post('/login/passkey', await key.assert(await this.challenge(), userId, overrides));
  }
}

/** 応答のヘッダ。番号を申し込んだブラウザの乱数だけは、毎回違うので伏せる */
export const headersOf = ({ headers }: Response) =>
  [...headers].map(([name, value]) => [name, value.replace(/(-code=)[\w-]{43};/, '$1x;')]);

export const codeIn = (text = '') => /[0-9]{6}/.exec(text)?.[0] ?? '';
/** `code` と違う番号 */
export const wrong = (code: string) => (code === '000000' ? '000001' : '000000');
