import {
  type AddChallenge,
  addChallengeSchema,
  type AddPasskey,
  type ChangeMarks,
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
import { connection } from './offline/connection.ts';
import { type Copy, createStore, type Hold, markOf } from './offline/store.ts';

type Failure = ErrorCode | 'offline' | 'no_copy';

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
  no_copy:
    '圏外です。ここは、まだこの端末に控えがありません。つながっているときに一度開くと、次から圏外でも見られます。',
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

/** 端末に残す控え (docs/design.md の「オフライン」) */
export const store = createStore();
/**
 * この画面を開いている人。初めにログインした人のまま変えない。
 * 人が替わるときは画面ごと読み込み直すので、前の人の操作が残っていても、新しい人としては送られない
 */
let user: string | undefined;
/** この端末で、控えを使えるか */
let canKeep = false;
/**
 * 控えを読み書きするための印。控えがこの画面の人のものでなければ null。
 * 別のタブでログインし直すと替わるので、覚えずに、使うたびに読む
 */
export async function currentHold(): Promise<Hold | null> {
  const owner = await store.owner();
  return owner && owner.session.userId === user ? owner.hold : null;
}

/** この画面から送った変更の数。変更の前に頼んだ読み込みは、古い中身かもしれないので残さない */
let writes = 0;

/** 圏外でログアウトした印。サーバーのセッションを消すまで、ほかの要求を送らない */
const leaving = markOf('amizu-logout');

interface Options extends RequestInit {
  /**
   * 写真と、裏の読み込み。これだけが届かないこと (広告を止める道具など) があるので、
   * 失敗しても圏外とは決めずに、ログインの確かめが届くかで決める
   */
  isMinor?: boolean;
}

/** 応答がなければ、投げる。サーバーに届いたかも、ここで決める */
async function fetchApi(path: string, { isMinor = false, ...init }: Options): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, init);
  } catch {
    if (isMinor) connection.doubt();
    else connection.lost();
    throw new ApiError('offline');
  }
  connection.reached();
  return response;
}

/** 圏外で押されたログアウトを、サーバーに伝える */
async function finishLeaving(): Promise<void> {
  if (!leaving.isSet()) return;
  // 別のタブと重なって、ログインし直した後のセッションを消さないように、1 つずつ行う
  await navigator.locks.request('amizu-logout', async () => {
    if (!leaving.isSet()) return;
    const headers = { 'Content-Type': 'application/json' };
    const signal = AbortSignal.timeout(SLOW);
    const response = await fetchApi('/logout', { method: 'POST', headers, body: '{}', signal });
    if (!response.ok) throw new ApiError('internal_error');
    leaving.set(false);
  });
}

/** @param body Blob は JPEG として、ほかは JSON で送る */
async function respond(
  method: string,
  path: string,
  body?: unknown,
  init: Options = {},
): Promise<Response> {
  await finishLeaving();
  // 送る前の持ち主。この後に別のタブでログインし直した控えは消さない
  const asked = store.owner();
  const headers = {
    ...(user !== undefined && { [USER_HEADER]: user }),
    ...(body !== undefined && {
      'Content-Type': body instanceof Blob ? 'image/jpeg' : 'application/json',
    }),
  };
  const isWrite = method !== 'GET';
  if (isWrite) writes += 1;
  let response: Response;
  try {
    response = await fetchApi(path, {
      ...init,
      method,
      headers,
      ...(body !== undefined && { body: body instanceof Blob ? body : JSON.stringify(body) }),
    });
  } finally {
    if (isWrite) writes += 1;
  }
  if (response.ok) return response;
  const content: unknown = await response.json().catch(() => null);
  const error = new ApiError(errorSchema.safeParse(content).data?.error ?? 'internal_error');
  const why = lostBy(error);
  const owner = why && (await asked);
  // だれのログインも残っていないか、この画面の人が替わっている。別のタブの、次の人の控えには触らない
  if (owner && (why === 'unauthorized' || owner.session.userId === user)) {
    await store.clear(owner.hold.epoch);
  }
  if (owner === undefined && why === 'unauthorized') store.clearNext();
  throw error;
}

async function send(
  method: string,
  path: string,
  body?: unknown,
  init?: Options,
): Promise<unknown> {
  const response = await respond(method, path, body, init);
  if (response.status === 204) return null;
  try {
    return await response.json();
  } catch {
    // 途中で切れた
    throw new ApiError('offline');
  }
}

/** 途中でログインが切れたら、ログインし直してもらい、同じ要求を送り直す。画面の入力は、そのまま残る */
async function request(
  method: string,
  path: string,
  body?: unknown,
  init?: RequestInit,
): Promise<unknown> {
  try {
    return await send(method, path, body, init);
  } catch (error) {
    const why = lostBy(error);
    if (!why || !(await askLogin(why))) throw error;
    return send(method, path, body, init);
  }
}

/** サーバーに届かないか、応えないか。控えがあれば、代わりに見せる */
const isUnreachable = (error: unknown) =>
  error instanceof ApiError && (error.code === 'offline' || error.code === 'internal_error');

const isGone = (error: unknown) => error instanceof ApiError && error.code === 'not_found';

/** 控えがあるときに、応答を待つ長さ。電波が弱いときに、待たせ続けないため */
const SLOW = 5_000;
/** 控えを見せた後に届いた応答。画面の読み直しで使う。遅い回線で、読み直しが次の遅い要求を呼び続けないため */
const late = new Map<string, { content: unknown; at: number; writes: number }>();
const LATE_AGE = 60_000;
/** 送っている途中の、読むだけの要求。同じものを重ねて送らない。電波が切れて固まった要求は、待ち続けない */
const sending = new Map<string, { content: Promise<unknown>; at: number; writes: number }>();
const SENDING_AGE = 30_000;
function get(path: string): Promise<unknown> {
  const before = sending.get(path);
  if (before?.writes === writes && Date.now() - before.at < SENDING_AGE) return before.content;
  const next = { content: request('GET', path), at: Date.now(), writes };
  sending.set(path, next);
  const forget = () => {
    if (sending.get(path) === next) sending.delete(path);
  };
  next.content.then(forget, forget);
  return next.content;
}

/** `fresh` を待つ。届かないか遅ければ、控えを返す */
async function orCopy<T>(
  fresh: Promise<T>,
  kept: () => Promise<Copy<T> | null>,
  onLate: () => void,
  onLateError: (error: unknown) => void = () => undefined,
): Promise<{ value: T; copyAt: number | null }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<'slow'>((resolve) => {
    timer = setTimeout(resolve, SLOW, 'slow');
  });
  try {
    const first = await Promise.race([fresh.then((value) => ({ value })), slow]);
    if (first !== 'slow') return { ...first, copyAt: null };
    const copy = await kept();
    if (!copy) return { value: await fresh, copyAt: null };
    fresh.then(onLate, onLateError);
    return { value: copy.value, copyAt: copy.savedAt };
  } catch (error) {
    if (!isUnreachable(error)) throw error;
    const copy = await kept();
    if (copy) return { value: copy.value, copyAt: copy.savedAt };
    const isOffline = error instanceof ApiError && error.code === 'offline';
    throw isOffline && canKeep && user !== undefined ? new ApiError('no_copy') : error;
  } finally {
    clearTimeout(timer);
  }
}

/** 読むだけの要求。サーバーを先に試し、読めたものを控えに残す。届かなければ控えを返す */
async function read<T>(
  path: string,
  parse: (content: unknown) => T,
  copy: {
    load: (hold: Hold) => Promise<Copy<T> | null>;
    save: (hold: Hold, value: T) => Promise<unknown>;
    /** サーバーに、もうない */
    gone?: (hold: Hold) => Promise<void>;
  },
): Promise<{ value: T; copyAt: number | null }> {
  const holding = currentHold();
  const kept = async () => {
    const held = await holding;
    return held && copy.load(held);
  };
  const arrived = late.get(path);
  if (arrived?.writes === writes && Date.now() - arrived.at < LATE_AGE) {
    return { value: parse(arrived.content), copyAt: null };
  }
  late.delete(path);
  if (connection.get().isOffline) {
    const found = await kept();
    if (found) return { value: found.value, copyAt: found.savedAt };
  }
  const before = writes;
  let content: unknown;
  const save = async (value: T) => {
    const held = await holding;
    if (held && before === writes) await copy.save(held, value);
  };
  const fresh = (async () => {
    try {
      content = await get(path);
    } catch (error) {
      const held = isGone(error) ? await holding : null;
      if (held) await copy.gone?.(held);
      throw error;
    }
    const value = parse(content);
    void save(value);
    return value;
  })();
  return orCopy(
    fresh,
    kept,
    () => {
      if (before === writes) late.set(path, { content, at: Date.now(), writes });
      connection.renew();
    },
    (error) => {
      if (isGone(error)) connection.renew();
    },
  );
}

/** 画面の主な中身を読む。控えを見せたら、いつのものかを帯に出す */
async function readShown<T>(...args: Parameters<typeof read<T>>): Promise<T> {
  const { value, copyAt } = await read(...args);
  connection.showCopy(copyAt);
  return value;
}

/** ログインを確かめ、控えの持ち主にする */
async function enter(ask: () => Promise<unknown>): Promise<Session> {
  const epoch = await store.epoch();
  canKeep = epoch !== null;
  try {
    const session = sessionSchema.parse(await ask());
    user ??= session.userId;
    // 別の人なら、前の人の控えを消すだけにする。この画面は、これから読み込み直す
    if (epoch !== null) await store.enter(session, epoch);
    return session;
  } catch (error) {
    if (epoch !== null && lostBy(error) === 'unauthorized') await store.clear(epoch);
    throw error;
  }
}

/**
 * ログインしていなければ null。届かなければ、最後に確かめた人の控えで始める
 */
export async function getSession(): Promise<Session | null> {
  const kept = async () => {
    const owner = await store.owner();
    if (!owner) return null;
    user ??= owner.session.userId;
    canKeep = true;
    return { value: owner.session, savedAt: 0 };
  };
  try {
    const fresh = enter(() => send('GET', '/session'));
    // 遅い電波で控えから始めたら、いったん圏外として扱い、`checkSession` に確かめさせる
    const { value, copyAt } = await orCopy(fresh, kept, () => undefined);
    if (copyAt !== null) connection.lost();
    return value;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'unauthorized') return null;
    // ログアウトした端末では、つながるまでログインの画面を出しておく
    if (leaving.isSet() && isUnreachable(error)) return null;
    throw error;
  }
}
/** 圏外から戻れたかと、まだ同じ人でログインしているかを確かめる。切れていれば、ログインの画面を出す */
export async function checkSession(): Promise<void> {
  const signal = AbortSignal.timeout(2 * SLOW);
  await enter(() => request('GET', '/session', undefined, { signal }));
}
export const requestCode = async (email: string): Promise<void> => {
  await send('POST', '/login/code', { email });
};
export const checkCode = (email: string, code: string): Promise<Session> =>
  enter(() => send('POST', '/login/code/check', { email, code }));
export const loginChallenge = async (): Promise<LoginChallenge> =>
  loginChallengeSchema.parse(await send('POST', '/login/passkey/challenge', {}));
export const passkeyLogin = (assertion: PasskeyLogin): Promise<Session> =>
  enter(() => send('POST', '/login/passkey', assertion));
/**
 * 控えを消してから、サーバーのセッションを消す。圏外なら、次につながったときに、ほかの要求より先に消す。
 * それを覚えられない端末では投げるので、つながってから押し直してもらう
 * @param onCleared 控えを消し終えた。サーバーの応えを待たずに、ほかのタブに伝える
 */
export async function logout(onCleared: () => void = () => undefined): Promise<void> {
  const isMarked = leaving.set(true);
  await store.clear();
  if (isMarked) onCleared();
  try {
    if (isMarked) await finishLeaving();
    else await send('POST', '/logout', {});
  } catch (error) {
    if (!isMarked) throw error;
  }
}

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
    if (!isGone(error)) throw error;
  }
}

const at = (id: string) => `/works/${encodeURIComponent(id)}`;

export const listWorks = (): Promise<WorkSummary[]> =>
  readShown('/works', (content) => workListSchema.parse(content).works, {
    load: (held) => store.list(held),
    save: async (held, works) => {
      if (await store.saveList(held, works)) onRead({ works });
    },
  });
/** 作品が消されたか、見えなくなっていれば、控えからも消す */
export const getWork = (id: string): Promise<Work> =>
  readShown(at(id), (content) => workSchema.parse(content), {
    load: (held) => store.work(held, id),
    save: keepWork,
    gone: (held) => store.dropWork(held, id),
  });
/** 直す画面のために、サーバーからだけ読む。古い控えを元に直さないため */
export async function getFreshWork(id: string): Promise<Work> {
  const holding = currentHold();
  try {
    return await written('GET', at(id));
  } catch (error) {
    const held = isGone(error) ? await holding : null;
    if (held) await store.dropWork(held, id);
    throw error;
  }
}
async function keepWork(held: Hold, work: Work): Promise<void> {
  if (await store.saveWork(held, work, true)) onRead({ work });
}
/** 作品を返す要求。返ってきた作品を控えにも残す */
async function written(method: string, path: string, body?: unknown): Promise<Work> {
  const holding = currentHold();
  const before = writes;
  const work = workSchema.parse(await request(method, path, body));
  void holding.then((held) => {
    if (held && (method !== 'GET' || before === writes)) void keepWork(held, work);
  });
  return work;
}

/** 画面が読んだものの、残りを裏で残すための知らせ (offline/keep.ts) */
type Read = { works: WorkSummary[] } | { work: Work };
let onRead: (read: Read) => void = () => undefined;
export const onWorksRead = (listener: typeof onRead): void => {
  onRead = listener;
};

const sendMinor = (path: string) => send('GET', path, undefined, { isMinor: true });
/** 待つ間に変更を送っていたら、古い中身かもしれないので投げる。残りは次の回に読む */
async function sendUnlessWritten(path: string): Promise<unknown> {
  const before = writes;
  const content = await sendMinor(path);
  if (before !== writes) throw new ApiError('conflict');
  return content;
}

/** 裏で控えを残すための読み方。ログインの画面を出さず、控えも返さない */
export const background = {
  works: async () => workListSchema.parse(await sendUnlessWritten('/works')).works,
  work: async (id: string) => workSchema.parse(await sendUnlessWritten(at(id))),
  versions: async (id: string) => versionListSchema.parse(await sendMinor(versionsAt(id))).versions,
  version: async (id: string, number: number) =>
    patternVersionSchema.parse(await sendMinor(`${versionsAt(id)}/${String(number)}`)),
  photo: async (workId: string, id: string): Promise<Blob> => {
    // 控えに残すので、ブラウザのキャッシュには残さない。ログアウトで消せないため
    const response = await respond('GET', photoAt(workId, id), undefined, {
      cache: 'no-store',
      isMinor: true,
    });
    try {
      return await response.blob();
    } catch {
      throw new ApiError('offline');
    }
  },
};

export const createWork = (fields: CreateWork): Promise<Work> => written('POST', '/works', fields);
export const updateWork = (id: string, fields: UpdateWork): Promise<Work> =>
  written('PUT', at(id), fields);
export const changeVisibility = (id: string, visibility: Visibility): Promise<Work> =>
  written('PUT', `${at(id)}/visibility`, { visibility });
export const deleteWork = async (id: string): Promise<void> => {
  const holding = currentHold();
  await request('DELETE', at(id));
  const held = await holding;
  if (held) await store.dropWork(held, id);
};

const versionsAt = (workId: string) => `${at(workId)}/versions`;

/** 新しい順 */
export const listVersions = async (workId: string): Promise<Version[]> => {
  const { value } = await read(
    versionsAt(workId),
    (content) => versionListSchema.parse(content).versions,
    {
      load: async (held) => asCopy(await store.versions(held, workId)),
      save: (held, versions) => store.saveVersions(held, workId, versions),
    },
  );
  return value;
};
export const getVersion = async (workId: string, number: number): Promise<PatternVersion> => {
  const { value } = await read(
    `${versionsAt(workId)}/${String(number)}`,
    (content) => patternVersionSchema.parse(content),
    {
      load: async (held) => asCopy(await store.pattern(held, workId, number)),
      save: (held, version) => store.savePattern(held, workId, version),
    },
  );
  return value;
};
/** 時刻は、作品の控えのほうで見せる */
const asCopy = <T>(value: T | null): Copy<T> | null => value && { value, savedAt: 0 };
export const confirmVersion = async (workId: string, number: number): Promise<Version> =>
  versionSchema.parse(await request('PUT', `${at(workId)}/confirmation`, { number }));

const photoAt = (workId: string, id: string) => `${at(workId)}/photos/${encodeURIComponent(id)}`;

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
export const changeMarks = async (
  workId: string,
  id: string,
  changes: ChangeMarks,
): Promise<Photo> =>
  photoSchema.parse(await request('PATCH', `${photoAt(workId, id)}/marks`, changes));
export const removePhoto = (workId: string, id: string): Promise<void> =>
  remove(photoAt(workId, id));
