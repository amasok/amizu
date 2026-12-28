import { background, currentHold, store } from '../api.ts';

interface ReadPhoto {
  photo: Blob;
  /** 控えに残せたか */
  saved: Promise<boolean>;
}
/** 読んでいる途中のもの。画面と裏の読み込みで、同じ写真を二度読まない */
const reading = new Map<string, Promise<ReadPhoto>>();

/** サーバーから読んで、控えに残す */
export function fetchPhoto(workId: string, id: string): Promise<ReadPhoto> {
  const key = `${workId}/${id}`;
  const before = reading.get(key);
  if (before) return before;
  const holding = currentHold();
  const next = (async () => {
    try {
      const photo = await background.photo(workId, id);
      const saved = holding.then((hold) =>
        hold ? store.savePhoto(hold, workId, id, photo) : false,
      );
      return { photo, saved };
    } finally {
      reading.delete(key);
    }
  })();
  reading.set(key, next);
  return next;
}

/** 見せている写真の URL。写真そのものは控えにあるので、多くは持たない */
const urls = new Map<string, string>();
const URLS = 60;

/**
 * 写真の中身は後から変わらないので、控えがあれば、つながっていても読み直さない
 * @param isBroken 前に返した URL が、絵にならなかった。控えを使わずに読み直す
 */
export async function photoUrl(workId: string, id: string, isBroken = false): Promise<string> {
  const key = `${workId}/${id}`;
  if (isBroken) urls.delete(key);
  const known = urls.get(key);
  if (known !== undefined) return known;
  const hold = isBroken ? null : await currentHold();
  const copy = hold ? await store.photo(hold, workId, id) : null;
  const photo = copy ?? (await fetchPhoto(workId, id)).photo;
  // 待つ間に、ほかの所で作られている
  const made = urls.get(key);
  if (made !== undefined) return made;
  const url = URL.createObjectURL(photo);
  urls.set(key, url);
  for (const [oldest, old] of urls) {
    if (urls.size <= URLS) break;
    urls.delete(oldest);
    URL.revokeObjectURL(old);
  }
  return url;
}
