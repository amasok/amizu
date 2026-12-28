import {
  type Photo,
  photoSchema,
  type PhotoView,
  USER_HEADER,
  type Work,
  workSchema,
} from '@amizu/contract';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { createApp } from '../../src/app/create-app.ts';
import { startSession } from '../../src/auth/sessions.ts';
import { addUser } from '../../src/auth/users.ts';

export const ORIGIN = 'https://amizu.example.com';
export const SESSION = '__Host-amizu-session';

export interface Mail {
  url: string;
  authorization: string | null;
  from: string;
  to: string[];
  subject: string;
  text: string;
}

/** デプロイした環境と同じ設定で動くサーバー。メールは外に出さず、`mails` に溜める */
export class Server {
  time = Date.UTC(2026, 11, 28, 3);
  readonly mails: Mail[] = [];
  /** 待つように頼まれた時間 */
  readonly waits: number[] = [];
  /** メールの送り先の答え */
  mailAnswer: () => Promise<Response> = () => Promise.resolve(Response.json({ id: 'x' }));
  readonly env: Env;
  private readonly app = createApp({
    now: () => this.time,
    send: async (input, init) => {
      const request = new Request(input, init);
      const body = await request.json<Omit<Mail, 'url' | 'authorization'>>();
      const authorization = request.headers.get('authorization');
      this.mails.push({ url: request.url, authorization, ...body });
      return this.mailAnswer();
    },
    wait: (milliseconds) => {
      this.waits.push(milliseconds);
      return Promise.resolve();
    },
  });

  constructor(settings: Partial<Env> = {}) {
    this.env = {
      ...env,
      APP_ENV: 'production',
      ALLOWED_EMAILS: 'a@example.com, b@example.com',
      LOGIN_KEY: 'example-login-key-0123456789abcdef',
      RESEND_API_KEY: 'example-resend-key',
      MAIL_FROM: 'amizu@example.com',
      PASSKEY_ORIGINS: ORIGIN,
      ...settings,
    };
  }

  /** 応答の後に続く仕事も、終わるまで待つ */
  async fetch(path: string, init: RequestInit = {}, origin = ORIGIN): Promise<Response> {
    const { response, finished } = await this.respond(path, init, origin);
    await finished;
    return response;
  }

  /** @returns `finished` は、応答の後に続く仕事が終わると解ける */
  async respond(path: string, init: RequestInit = {}, origin = ORIGIN) {
    const context = createExecutionContext();
    const response = await this.app.fetch(new Request(`${origin}${path}`, init), this.env, context);
    return { response, finished: waitOnExecutionContext(context) };
  }

  /** ログインを済ませた人のブラウザが送るヘッダ */
  async signIn(email: string): Promise<{ Cookie: string; [USER_HEADER]: string }> {
    const userId = await addUser(env.DB, email, this.time);
    const session = await startSession(env.DB, userId, undefined, this.time);
    return { Cookie: `${SESSION}=${session}`, [USER_HEADER]: userId };
  }

  person(email: string): Person {
    return new Person(this, email);
  }
}

interface UploadSettings {
  id?: string;
  view?: PhotoView;
  content?: Uint8Array<ArrayBuffer>;
}

/** 印だけの、いちばん短い JPEG の頭 (始まり、1 × 1 の白黒の大きさ、絵のデータの始まり) */
const JPEG_HEAD = Uint8Array.fromHex(
  'ffd8' + 'ffc0000b080001000101011100' + 'ffda0008010100003f00',
);

/** 形だけが JPEG の、架空の写真。付属情報がないので、そのまま保存される。27 バイトから */
export function jpeg(bytes = 100, fill = 0): Uint8Array<ArrayBuffer> {
  const content = new Uint8Array(bytes).fill(fill);
  content.set(JPEG_HEAD);
  content.set([0xff, 0xd9], bytes - 2);
  return content;
}

/** ログインしている 1 人のブラウザ */
export class Person {
  private readonly server: Server;
  private readonly email: string;
  private signedIn: ReturnType<Server['signIn']> | undefined;

  constructor(server: Server, email: string) {
    this.server = server;
    this.email = email;
  }

  /** 初めて使うときに、ログインを済ませておく */
  signIn(): ReturnType<Server['signIn']> {
    return (this.signedIn ??= this.server.signIn(this.email));
  }

  async send(method: string, path = '', body?: unknown, headers: Record<string, string> = {}) {
    return this.server.fetch(`/api/works${path}`, {
      method,
      headers: {
        ...(await this.signIn()),
        ...(method !== 'GET' && { Origin: ORIGIN, 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body !== undefined && {
        body: typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body),
      }),
    });
  }

  /** 画面と同じに、ID を付けて登録する */
  async post(fields: object): Promise<Response> {
    return this.send('POST', '', { id: crypto.randomUUID(), ...fields });
  }

  async create(fields: object = {}): Promise<Work> {
    const response = await this.post({ name: 'くま', ...fields });
    return workSchema.parse(await response.json());
  }

  /** 画面と同じに、写真の ID を付けて送る */
  async upload(work: Pick<Work, 'id'>, settings: UploadSettings = {}): Promise<Response> {
    const { id = crypto.randomUUID(), view = 'front', content = jpeg() } = settings;
    const type = { 'Content-Type': 'image/jpeg' };
    return this.send('PUT', `/${work.id}/photos/${id}?view=${view}`, content, type);
  }

  async addPhoto(work: Pick<Work, 'id'>, settings?: UploadSettings): Promise<Photo> {
    return photoSchema.parse(await (await this.upload(work, settings)).json());
  }

  async share(work: Work): Promise<Response> {
    return this.send('PUT', `/${work.id}/visibility`, { visibility: 'shared' });
  }
}

/** 編集で送る形にする */
export const edit = (work: Work, changed: Partial<Work> = {}) => {
  const { name, memo, sourceKind, size, yarns, hookSize, gauge, target, version } = work;
  return { name, memo, sourceKind, size, yarns, hookSize, gauge, target, version, ...changed };
};

/** 状態コードと、エラーの種類 */
export async function outcome(response: Response): Promise<[number, unknown]> {
  const body = await response.json<{ error?: unknown }>();
  return [response.status, body.error];
}

type Table =
  | 'users'
  | 'works'
  | 'photos'
  | 'pattern_versions'
  | 'email_codes'
  | 'sessions'
  | 'passkeys'
  | 'tokens'
  | 'used_challenges'
  | 'login_counts';

export async function count(table: Table): Promise<number | null> {
  return env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<number>('n');
}

/** 数えている写真の合計と、R2 に実際にある合計 */
export async function storage(): Promise<{ counted: number | null; actual: number }> {
  const { objects } = await env.PHOTOS.list();
  return {
    counted: await env.DB.prepare('SELECT bytes FROM photo_storage').first<number>('bytes'),
    actual: objects.reduce((sum, { size }) => sum + size, 0),
  };
}
