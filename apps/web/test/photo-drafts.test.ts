import type { Photo } from '@amizu/contract';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api.ts';
import { draftsOf, type PhotoDraft, savePhotos, viewForNext } from '../src/photo-drafts.ts';

const added = (id: string, changed: Partial<PhotoDraft> = {}): PhotoDraft => ({
  id,
  url: '',
  view: 'front',
  note: '',
  content: new Blob(['x']),
  isNew: true,
  fileName: `${id}.jpg`,
  ...changed,
});
const [saved] = draftsOf([{ id: 'saved', view: 'side', note: 'メモ', marks: {} }]).photos;
if (!saved) throw new Error('写真がない');

/** 決めた操作だけが失敗する API。呼ばれた順に記録する */
function server(failing: Record<string, ApiError> = {}) {
  const calls: string[] = [];
  const call = (name: string) => {
    calls.push(name);
    const error = failing[name];
    return error ? Promise.reject(error) : Promise.resolve();
  };
  return {
    calls,
    api: {
      add: async ({ id, view }: Pick<Photo, 'id' | 'view'>): Promise<Photo> => {
        await call(`add ${id}`);
        return { id, view, note: '', marks: {} };
      },
      change: (id: string, { view, note }: Pick<Photo, 'view' | 'note'>) =>
        call(`change ${id} ${view} ${note}`),
      remove: (id: string) => call(`remove ${id}`),
    },
  };
}
const quiet = () => undefined;

describe('写真を送る', () => {
  it.each([
    ['ログインが切れたまま', 'unauthorized'],
    ['別の人に替わっている', 'other_user'],
  ] as const)('%sなら、残りは送らずに残し、知らせは 1 つにする', async (_name, code) => {
    const expired = new ApiError(code);
    const { api, calls } = server({ 'add a': expired });
    const drafts = { photos: [added('a'), added('b'), added('c')], removed: [] };
    const result = await savePhotos(drafts, api, quiet);
    expect(calls).toEqual(['add a']);
    expect(result.failures).toEqual([`a.jpg を送れませんでした。${expired.message}`]);
    expect(result.drafts.photos.map(({ content }) => content instanceof Blob)).toEqual([
      true,
      true,
      true,
    ]);
    const removing = server({ 'remove x': expired });
    const after = await savePhotos({ ...drafts, removed: ['x', 'y'] }, removing.api, quiet);
    expect(removing.calls).toEqual(['remove x']);
    expect(after.drafts.removed).toEqual(['x', 'y']);
    expect(after.drafts.photos).toHaveLength(3);
  });

  it('外す・足す・方向を直すものだけを送り、進み具合を知らせる', async () => {
    const { api, calls } = server();
    const progress: string[] = [];
    const photos = [
      saved,
      { ...saved, id: 'turned', view: 'top' as const },
      added('a'),
      added('b'),
    ];
    const result = await savePhotos({ photos, removed: ['old'] }, api, (sent, total) => {
      progress.push(`${String(sent)}/${String(total)}`);
    });
    expect(calls).toEqual(['remove old', 'change turned top メモ', 'add a', 'add b']);
    expect(progress).toEqual(['1/2', '2/2']);
    expect(result.failures).toEqual([]);
    // もう一度送っても、何もしない
    const again = server();
    await savePhotos(result.drafts, again.api, quiet);
    expect(again.calls).toEqual([]);
  });

  it('1 枚が失敗しても残りを続け、送り直すと残りだけを送る', async () => {
    const offline = new ApiError('offline');
    const { api } = server({ 'add a': offline, 'remove old': offline });
    const photos = [added('a'), added('b')];
    const { drafts, failures } = await savePhotos({ photos, removed: ['old'] }, api, quiet);
    expect(failures).toEqual([
      expect.stringContaining('写真を外せませんでした'),
      expect.stringContaining('a.jpg を送れませんでした'),
    ]);
    const again = server();
    await savePhotos(drafts, again.api, quiet);
    expect(again.calls).toEqual(['remove old', 'add a']);
  });

  it('前の送信が途中で止まった ID は使わず、次は新しい ID で送る', async () => {
    const { api } = server({ 'add a': new ApiError('conflict') });
    const { drafts, failures } = await savePhotos(
      { photos: [added('a')], removed: [] },
      api,
      quiet,
    );
    expect(drafts.photos[0]).toMatchObject({ fileName: 'a.jpg', view: 'front' });
    expect(drafts.photos[0]?.id).not.toBe('a');
    expect(failures).toEqual(['a.jpg を送れませんでした。前の送信が途中で止まっています。']);
  });

  it('届いていた写真の方向が違えば、直す', async () => {
    const { api, calls } = server();
    const add = () => Promise.resolve<Photo>({ id: 'a', view: 'front', note: '', marks: {} });
    const photos = [added('a', { view: 'back' })];
    await savePhotos({ photos, removed: [] }, { ...api, add }, quiet);
    expect(calls).toEqual(['change a back ']);
  });
});

it('方向は、初めの 1 枚だけを正面とみなす', () => {
  expect(viewForNext([])).toBe('front');
  expect(viewForNext([added('a')])).toBe('other');
  expect(viewForNext([added('a', { view: 'side' })])).toBe('front');
});
