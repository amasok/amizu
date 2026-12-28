import {
  type CreateWork,
  type ErrorCode,
  errorSchema,
  LIMITS,
  type Photo,
  PHOTO_LIMITS,
  photoSchema,
  type PhotoDetails,
  type PhotoView,
  type UpdateWork,
  type Visibility,
  type Work,
  workListSchema,
  workSchema,
  type WorkSummary,
} from '@amizu/contract';

type Failure = ErrorCode | 'offline';

const MESSAGES: Record<Failure, string> = {
  invalid_request: '入力に使えない値があります。',
  unauthorized:
    'ログインが切れました。別のタブで amizu を開いてログインしてから、もう一度試してください。',
  forbidden: 'この操作は、作品を作った人だけができます。',
  not_found: '見つかりません。削除されたか、公開が止まった可能性があります。',
  conflict:
    'ほかの人が先に直したか、前の保存がもう済んでいます。入力を控えてから、作品を開き直してください。',
  too_many_works: `登録できる作品は、1 人 ${String(LIMITS.worksPerPerson)} 個までです。`,
  too_many_photos: `写真は、1 つの作品に ${String(PHOTO_LIMITS.perWork)} 枚までです。`,
  storage_full: 'アプリ全体で保存できる写真の量を使い切りました。使わない写真を外してください。',
  invalid_photo: '写真として読めませんでした。選び直してください。',
  payload_too_large: '大きすぎて保存できません。メモを短くするか、写真を選び直してください。',
  unsupported_media_type: '保存できませんでした。画面を読み込み直してください。',
  daily_limit: '今日保存できる量を使い切りました。朝 9 時を過ぎてから、もう一度保存してください。',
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

/** @param body Blob は JPEG として、ほかは JSON で送る */
async function request(method: string, path: string, body?: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`/api/works${path}`, {
      method,
      // ログインが切れると、Access がログインの画面へ移そうとする
      redirect: 'manual',
      ...(body !== undefined && {
        headers: { 'Content-Type': body instanceof Blob ? 'image/jpeg' : 'application/json' },
        body: body instanceof Blob ? body : JSON.stringify(body),
      }),
    });
  } catch {
    throw new ApiError('offline');
  }
  if (response.type === 'opaqueredirect') throw new ApiError('unauthorized');
  if (response.status === 204) return null;
  const content: unknown = await response.json().catch(() => null);
  if (response.ok) return content;
  throw new ApiError(errorSchema.safeParse(content).data?.error ?? 'internal_error');
}

const at = (id: string) => `/${encodeURIComponent(id)}`;

export const listWorks = async (): Promise<WorkSummary[]> =>
  workListSchema.parse(await request('GET', '')).works;
export const getWork = async (id: string): Promise<Work> =>
  workSchema.parse(await request('GET', at(id)));
export const createWork = async (fields: CreateWork): Promise<Work> =>
  workSchema.parse(await request('POST', '', fields));
export const updateWork = async (id: string, fields: UpdateWork): Promise<Work> =>
  workSchema.parse(await request('PUT', at(id), fields));
export const changeVisibility = async (id: string, visibility: Visibility): Promise<Work> =>
  workSchema.parse(await request('PUT', `${at(id)}/visibility`, { visibility }));
export const deleteWork = async (id: string): Promise<void> => {
  await request('DELETE', at(id));
};

const photoAt = (workId: string, id: string) => `${at(workId)}/photos/${encodeURIComponent(id)}`;

export const photoUrl = (workId: string, id: string) => `/api/works${photoAt(workId, id)}`;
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
/** もう外れていれば、外せたことにする。応答が届かずに送り直すことがあるため */
export const removePhoto = async (workId: string, id: string): Promise<void> => {
  try {
    await request('DELETE', photoAt(workId, id));
  } catch (error) {
    if (!(error instanceof ApiError && error.code === 'not_found')) throw error;
  }
};
