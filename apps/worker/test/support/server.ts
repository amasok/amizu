import { type Photo, photoSchema, type PhotoView, type Work, workSchema } from '@amizu/contract';
import { env } from 'cloudflare:workers';
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose';
import { createApp } from '../../src/app/create-app.ts';

export const ORIGIN = 'https://amizu.example.com';
export const TEAM = 'example.cloudflareaccess.com';
export const AUDIENCE = 'example-audience';
/** 架空の Access の鍵。KID だけを公開する */
export const KID = 'key-1';
const { publicKey, privateKey } = await generateKeyPair('RS256');
const certs = { keys: [{ ...(await exportJWK(publicKey)), kid: KID, alg: 'RS256', use: 'sig' }] };

interface TokenOptions {
  key?: Parameters<SignJWT['sign']>[0];
  header?: { alg: string; kid?: string };
}

/** デプロイした環境と同じ設定で動くサーバー。Access の公開鍵だけを、架空のものに替える */
export class Server {
  time = Date.UTC(2026, 11, 28, 3);
  /** 公開鍵を取りに来た URL */
  readonly keyRequests: string[] = [];
  readonly env: Env;
  private readonly app = createApp(
    () => this.time,
    (input) => {
      this.keyRequests.push(input instanceof Request ? input.url : String(input));
      return Promise.resolve(Response.json(certs));
    },
  );

  constructor(settings: Partial<Env> = {}) {
    this.env = {
      ...env,
      APP_ENV: 'production',
      LOCAL_USER_EMAIL: '',
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD: AUDIENCE,
      ...settings,
    };
  }

  /** @param claims `undefined` の値は、その項目を付けない */
  token(claims: JWTPayload = {}, { key = privateKey, header }: TokenOptions = {}) {
    const seconds = Math.floor(this.time / 1000);
    return new SignJWT({
      email: 'a@example.com',
      iss: `https://${TEAM}`,
      aud: [AUDIENCE],
      iat: seconds,
      nbf: seconds,
      exp: seconds + 3600,
      ...claims,
    })
      .setProtectedHeader(header ?? { alg: 'RS256', kid: KID })
      .sign(key);
  }

  async fetch(path: string, init: RequestInit = {}, origin = ORIGIN): Promise<Response> {
    return this.app.fetch(new Request(`${origin}${path}`, init), this.env);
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

/** 先頭だけが JPEG の、架空の写真 */
export function jpeg(bytes = 100, fill = 0): Uint8Array<ArrayBuffer> {
  const content = new Uint8Array(bytes).fill(fill);
  content.set([0xff, 0xd8, 0xff, 0xe0]);
  return content;
}

/** ログインしている 1 人のブラウザ */
export class Person {
  private readonly server: Server;
  private readonly email: string;

  constructor(server: Server, email: string) {
    this.server = server;
    this.email = email;
  }

  async send(method: string, path = '', body?: unknown, headers: Record<string, string> = {}) {
    return this.server.fetch(`/api/works${path}`, {
      method,
      headers: {
        'Cf-Access-Jwt-Assertion': await this.server.token({ email: this.email }),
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

export async function count(table: 'users' | 'works' | 'photos'): Promise<number | null> {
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
