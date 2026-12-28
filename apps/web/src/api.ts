import {
  type CreateWork,
  type ErrorCode,
  errorSchema,
  LIMITS,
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
  not_found: '作品が見つかりません。削除されたか、公開が止まった可能性があります。',
  conflict:
    'ほかの人が先に直したか、前の保存がもう済んでいます。入力を控えてから、作品を開き直してください。',
  too_many_works: `登録できる作品は、1 人 ${String(LIMITS.worksPerPerson)} 個までです。`,
  payload_too_large: '入力が長すぎます。メモを短くしてください。',
  unsupported_media_type: '保存できませんでした。画面を読み込み直してください。',
  daily_limit:
    '今日保存できる回数を使い切りました。朝 9 時を過ぎてから、もう一度保存してください。',
  internal_error: 'サーバーで問題が起きました。少し待ってから、もう一度試してください。',
  offline: 'つながりませんでした。電波を確かめて、もう一度試してください。',
};

export class ApiError extends Error {
  constructor(code: Failure) {
    super(MESSAGES[code]);
  }
}

export const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : MESSAGES.internal_error;

async function request(method: string, path: string, body?: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`/api/works${path}`, {
      method,
      // ログインが切れると、Access がログインの画面へ移そうとする
      redirect: 'manual',
      ...(body !== undefined && {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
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
