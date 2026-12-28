import {
  type AddChallenge,
  addChallengeSchema,
  type AddPasskey,
  type CreatedToken,
  createdTokenSchema,
  type CreateToken,
  type CreateWork,
  type ErrorCode,
  errorSchema,
  LIMITS,
  LOGIN,
  type LoginChallenge,
  loginChallengeSchema,
  type PasskeyLogin,
  type Photo,
  PHOTO_LIMITS,
  photoSchema,
  type PhotoDetails,
  type PatternVersion,
  patternVersionSchema,
  type PhotoView,
  type Session,
  sessionSchema,
  type Settings,
  settingsSchema,
  TOKEN,
  type UpdateWork,
  type Version,
  VERSION_LIMITS,
  versionListSchema,
  versionSchema,
  USER_HEADER,
  type Visibility,
  type Work,
  workListSchema,
  workSchema,
  type WorkSummary,
} from '@amizu/contract';

type Failure = ErrorCode | 'offline';

const MESSAGES: Record<Failure, string> = {
  invalid_request: '入力に使えない値があります。',
  unauthorized: 'ログインが切れました。もう一度試すと、ログインの画面を出します。',
  forbidden: 'この操作は、作品を作った人だけができます。',
  not_found: '見つかりません。削除されたか、公開が止まった可能性があります。',
  conflict:
    'ほかの人が先に直したか、前の保存がもう済んでいます。入力を控えてから、作品を開き直してください。',
  too_many_works: `登録できる作品は、1 人 ${String(LIMITS.worksPerPerson)} 個までです。`,
  too_many_photos: `写真は、1 つの作品に ${String(PHOTO_LIMITS.perWork)} 枚までです。`,
  storage_full: 'アプリ全体で保存できる写真の量を使い切りました。使わない写真を外してください。',
  newer_version: '新しい版ができています。開き直して、確かめてから確定してください。',
  too_many_versions: `編み図の版は、1 つの作品に ${String(VERSION_LIMITS.perWork)} 個までです。`,
  pattern_storage_full:
    'アプリ全体で保存できる編み図の量を使い切りました。使わない作品を削除してください。',
  invalid_photo: '写真として読めませんでした。選び直してください。',
  payload_too_large: '大きすぎて保存できません。メモを短くするか、写真を選び直してください。',
  unsupported_media_type: '保存できませんでした。画面を読み込み直してください。',
  daily_limit: '今日保存できる量を使い切りました。朝 9 時を過ぎてから、もう一度試してください。',
  invalid_code:
    '番号が違うか、使えなくなっています。このブラウザで申し込んだ、いちばん新しいメールの番号を確かめるか、もう一度送ってください。',
  invalid_passkey: 'このパスキーは使えませんでした。メールの番号でログインしてください。',
  login_again: 'ログインしてから時間がたっています。もう一度ログインしてください。',
  too_many_passkeys: `パスキーは、1 人 ${String(LOGIN.passkeys)} 個までです。使わないものを外してください。`,
  too_many_tokens: `つなげるエージェントは、1 人 ${String(TOKEN.perPerson)} つまでです。使わないものを止めてください。`,
  other_user:
    '別のタブで、ほかの人がログインしました。ここからは保存していません。元の人でログインし直すか、入力を控えてから画面を読み込み直してください。',
  login_limit:
    '今日ログインの手続きに使える量を、全員の合計で使い切りました。朝 9 時を過ぎてから、もう一度試してください。',
  too_many_requests: '続けて試しすぎています。1 分ほど待ってから、もう一度試してください。',
  internal_error: 'サーバーで問題が起きました。少し待ってから、もう一度試してください。',
  offline: 'つながりませんでした。電波を確かめて、もう一度試してください。',
};

export class ApiError extends Error {
  readonly code: Failure;

  constructor(code: Failure) {
    super(MESSAGES[code]);
    this.code = code;
  }
}

export const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : MESSAGES.internal_error;

/** ログインが切れたか、別のタブで人が替わっていた */
const LOST = ['unauthorized', 'other_user'] as const;
export type Lost = (typeof LOST)[number];
/** この画面の人としては、もう何も送れないか */
export const lostBy = (error: unknown): Lost | undefined =>
  error instanceof ApiError ? LOST.find((code) => code === error.code) : undefined;

/** この画面の人として送れなくなったときに、ログインの画面を出す。同じ人でログインできたら true */
type AskLogin = (why: Lost) => Promise<boolean>;
const cannotAsk: AskLogin = () => Promise.resolve(false);
let askLogin = cannotAsk;
/** 画面が出ている間だけ登録する。返す関数で外す */
export function onLoggedOut(ask: AskLogin): () => void {
  askLogin = ask;
  return () => {
    askLogin = cannotAsk;
  };
}

/**
 * この画面を開いている人。初めにログインした人のまま変えない。
 * 人が替わるときは画面ごと読み込み直すので、前の人の操作が残っていても、新しい人としては送られない
 */
let user: string | undefined;
function readSession(content: unknown): Session {
  const session = sessionSchema.parse(content);
  user ??= session.userId;
  return session;
}

/** @param body Blob は JPEG として、ほかは JSON で送る */
async function send(method: string, path: string, body?: unknown): Promise<unknown> {
  let response: Response;
  const headers = {
    ...(user !== undefined && { [USER_HEADER]: user }),
    ...(body !== undefined && {
      'Content-Type': body instanceof Blob ? 'image/jpeg' : 'application/json',
    }),
  };
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers,
      ...(body !== undefined && { body: body instanceof Blob ? body : JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError('offline');
  }
  if (response.status === 204) return null;
  const content: unknown = await response.json().catch(() => null);
  if (response.ok) return content;
  throw new ApiError(errorSchema.safeParse(content).data?.error ?? 'internal_error');
}

/** 途中でログインが切れたら、ログインし直してもらい、同じ要求を送り直す。画面の入力は、そのまま残る */
async function request(method: string, path: string, body?: unknown): Promise<unknown> {
  try {
    return await send(method, path, body);
  } catch (error) {
    const why = lostBy(error);
    if (!why || !(await askLogin(why))) throw error;
    return send(method, path, body);
  }
}

/** ログインしていなければ null */
export async function getSession(): Promise<Session | null> {
  try {
    return readSession(await send('GET', '/session'));
  } catch (error) {
    if (error instanceof ApiError && error.code === 'unauthorized') return null;
    throw error;
  }
}
export const requestCode = async (email: string): Promise<void> => {
  await send('POST', '/login/code', { email });
};
export const checkCode = async (email: string, code: string): Promise<Session> =>
  readSession(await send('POST', '/login/code/check', { email, code }));
export const loginChallenge = async (): Promise<LoginChallenge> =>
  loginChallengeSchema.parse(await send('POST', '/login/passkey/challenge', {}));
export const passkeyLogin = async (assertion: PasskeyLogin): Promise<Session> =>
  readSession(await send('POST', '/login/passkey', assertion));
export const logout = async (): Promise<void> => {
  await send('POST', '/logout', {});
};

export const getSettings = async (): Promise<Settings> =>
  settingsSchema.parse(await request('GET', '/settings'));
export const addChallenge = async (): Promise<AddChallenge> =>
  addChallengeSchema.parse(await request('POST', '/passkeys/challenge', {}));
export const addPasskey = async (passkey: AddPasskey): Promise<void> => {
  await request('POST', '/passkeys', passkey);
};
export const removePasskey = (id: string): Promise<void> => remove(`/passkeys/${id}`);
export const createToken = async (fields: CreateToken): Promise<CreatedToken> =>
  createdTokenSchema.parse(await request('POST', '/tokens', fields));
export const revokeToken = (id: string): Promise<void> => remove(`/tokens/${id}`);
export const logoutOthers = async (): Promise<void> => {
  await request('DELETE', '/sessions/others');
};

/** 応答が届かずに送り直すことがあるので、もう無ければ、消せたことにする */
async function remove(path: string): Promise<void> {
  try {
    await request('DELETE', path);
  } catch (error) {
    if (!(error instanceof ApiError && error.code === 'not_found')) throw error;
  }
}

const at = (id: string) => `/works/${encodeURIComponent(id)}`;

export const listWorks = async (): Promise<WorkSummary[]> =>
  workListSchema.parse(await request('GET', '/works')).works;
export const getWork = async (id: string): Promise<Work> =>
  workSchema.parse(await request('GET', at(id)));
export const createWork = async (fields: CreateWork): Promise<Work> =>
  workSchema.parse(await request('POST', '/works', fields));
export const updateWork = async (id: string, fields: UpdateWork): Promise<Work> =>
  workSchema.parse(await request('PUT', at(id), fields));
export const changeVisibility = async (id: string, visibility: Visibility): Promise<Work> =>
  workSchema.parse(await request('PUT', `${at(id)}/visibility`, { visibility }));
export const deleteWork = async (id: string): Promise<void> => {
  await request('DELETE', at(id));
};

const versionsAt = (workId: string) => `${at(workId)}/versions`;

/** 新しい順 */
export const listVersions = async (workId: string): Promise<Version[]> =>
  versionListSchema.parse(await request('GET', versionsAt(workId))).versions;
export const getVersion = async (workId: string, number: number): Promise<PatternVersion> =>
  patternVersionSchema.parse(await request('GET', `${versionsAt(workId)}/${String(number)}`));
export const confirmVersion = async (workId: string, number: number): Promise<Version> =>
  versionSchema.parse(await request('PUT', `${at(workId)}/confirmation`, { number }));

const photoAt = (workId: string, id: string) => `${at(workId)}/photos/${encodeURIComponent(id)}`;

export const photoUrl = (workId: string, id: string) => `/api${photoAt(workId, id)}`;
export const addPhoto = async (
  workId: string,
  { id, view, content }: { id: string; view: PhotoView; content: Blob },
): Promise<Photo> =>
  photoSchema.parse(await request('PUT', `${photoAt(workId, id)}?view=${view}`, content));
export const changePhoto = async (
  workId: string,
  id: string,
  details: PhotoDetails,
): Promise<Photo> => photoSchema.parse(await request('PATCH', photoAt(workId, id), details));
export const removePhoto = (workId: string, id: string): Promise<void> =>
  remove(photoAt(workId, id));
