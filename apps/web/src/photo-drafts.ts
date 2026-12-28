import type { Photo, PhotoDetails, PhotoView } from '@amizu/contract';
import { ApiError, messageOf } from './api.ts';

/** 登録と編集の画面で並べている写真。`content` があるものは、まだ送っていない */
export interface PhotoDraft {
  id: string;
  /** 見本の URL */
  url: string;
  view: PhotoView;
  note: string;
  /** 送ってある方向 */
  savedView?: PhotoView;
  content?: Blob;
  /** まだ一度も送ろうとしていない */
  isNew?: boolean;
  /** 選んだファイルの名前。送れなかったときに知らせる */
  fileName: string;
}

export interface PhotoDrafts {
  photos: PhotoDraft[];
  /** 外した写真のうち、送ってあるものの ID */
  removed: string[];
}

export const draftsOf = (photos: Photo[], urlOf: (id: string) => string): PhotoDrafts => ({
  photos: photos.map((photo) => ({
    ...photo,
    url: urlOf(photo.id),
    savedView: photo.view,
    fileName: '',
  })),
  removed: [],
});

/** 正面がまだなければ正面、あれば「その他」。形の手がかりになるので、当て推量で方向を付けない */
export const viewForNext = (photos: PhotoDraft[]): PhotoView =>
  photos.some(({ view }) => view === 'front') ? 'other' : 'front';

interface PhotoApi {
  add: (photo: { id: string; view: PhotoView; content: Blob }) => Promise<Photo>;
  change: (id: string, details: PhotoDetails) => Promise<unknown>;
  remove: (id: string) => Promise<unknown>;
}

const isLoggedOut = (error: unknown) => error instanceof ApiError && error.code === 'unauthorized';

/**
 * 並べた写真を、1 枚ずつ送る。1 枚が失敗しても、残りを続ける。
 * 返す `drafts` には、済んだものが済んだ形で入るので、そのまま送り直せる
 */
export async function savePhotos(
  { photos, removed }: PhotoDrafts,
  api: PhotoApi,
  onProgress: (sent: number, total: number) => void,
): Promise<{ drafts: PhotoDrafts; failures: string[] }> {
  const failures: string[] = [];
  const total = photos.filter(({ content }) => content).length;
  let sent = 0;

  // 枚数の上限に当たらないように、外すほうを先にする
  const stillThere: string[] = [];
  /** ログインが切れたままになった。残りは送らずに、そのまま残す */
  let loggedOut = false;
  for (const id of removed) {
    if (loggedOut) {
      stillThere.push(id);
      continue;
    }
    try {
      await api.remove(id);
    } catch (error) {
      stillThere.push(id);
      loggedOut = isLoggedOut(error);
      failures.push(`写真を外せませんでした。${messageOf(error)}`);
    }
  }

  const after: PhotoDraft[] = [];
  for (const photo of photos) {
    if (loggedOut) {
      after.push(photo);
      continue;
    }
    let current: PhotoDraft = { ...photo, isNew: false };
    try {
      if (current.content) {
        onProgress(++sent, total);
        const { content, ...rest } = current;
        const { view } = await api.add({ id: current.id, view: current.view, content });
        // 前に送って応答だけが届かなかった写真は、そのときの方向のまま返る
        current = { ...rest, savedView: view };
      }
      if (current.savedView !== current.view) {
        await api.change(current.id, { view: current.view, note: current.note });
        current = { ...current, savedView: current.view };
      }
    } catch (error) {
      loggedOut = isLoggedOut(error);
      // 前の送信が途中で止まっている。その ID は、片付くまで使えない
      const stuck = error instanceof ApiError && error.code === 'conflict';
      failures.push(
        current.content
          ? `${current.fileName} を送れませんでした。${stuck ? '前の送信が途中で止まっています。' : messageOf(error)}`
          : `写真の方向を変えられませんでした。${messageOf(error)}`,
      );
      if (current.content && stuck) current = { ...current, id: crypto.randomUUID() };
    }
    after.push(current);
  }
  return { drafts: { photos: after, removed: stillThere }, failures };
}
