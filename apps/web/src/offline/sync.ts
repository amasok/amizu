import type { PatternVersion, Version, Work, WorkSummary } from '@amizu/contract';
import {
  type CopyStore,
  type Held,
  type HeldWork,
  type Hold,
  isCurrent,
  patternKey,
  photoKey,
  versionsToKeep,
} from './store.ts';

/** 一覧を裏で読み直すまでの時間。一覧は、多いと 1 回で D1 の 3,000 行を読む */
export const LIST_AGE = 30 * 60 * 1000;
/** 圏外から戻ったときは、見えなくなった作品を早く消すために、短くする */
export const BACK_AGE = 5 * 60 * 1000;
/** 一覧で変わりが見えない作品 (写真だけの変更など) を、確かめ直すまでの時間 */
export const WORK_AGE = 24 * 60 * 60 * 1000;
/** 1 回に確かめ直す作品と、送る要求の数。残りは次の回に続ける */
export const RECHECKS = 20;
export const REQUESTS = 200;

export interface Source {
  works: () => Promise<WorkSummary[]>;
  work: (id: string) => Promise<Work>;
  versions: (id: string) => Promise<Version[]>;
  version: (id: string, number: number) => Promise<PatternVersion>;
  /** 読んで、控えに残せたか */
  photo: (workId: string, id: string) => Promise<boolean>;
}
type Shelf = Pick<
  CopyStore,
  'list' | 'saveList' | 'saveWork' | 'saveVersions' | 'savePattern' | 'held' | 'hasRoom'
>;

/** この作品は入らない */
class Full extends Error {}
/** これ以上は続けない (要求の数・容量・控えを使えない) */
class Stop extends Error {}

/**
 * 控えに足りないものだけを、裏で 1 つずつ読んで残す。途中で止まっても、次の回に残りから続ける
 * @param known いま画面が読んだ一覧。渡せば、読み直さない
 * @returns 送った要求の数
 */
export async function syncCopies(
  shelf: Shelf,
  hold: Hold,
  source: Source,
  {
    known,
    now = Date.now(),
    listAge = LIST_AGE,
  }: { known?: WorkSummary[] | undefined; now?: number; listAge?: number } = {},
): Promise<number> {
  let requests = 0;
  const ask = <T>(action: () => Promise<T>): Promise<T> => {
    if (requests >= REQUESTS) throw new Stop();
    requests += 1;
    return action();
  };
  /** その作品に入れる余地を確かめてから読む */
  const askFor =
    ({ id, updatedAt }: WorkSummary) =>
    async <T>(action: () => Promise<T>): Promise<T | null> => {
      if (!(await shelf.hasRoom(hold, id, updatedAt))) throw new Full();
      return skipGone(ask(action));
    };
  const kept = (saved: boolean) => {
    if (!saved) throw new Stop();
  };

  try {
    let list = known;
    if (!list) {
      const copy = await shelf.list(hold);
      const isRecent = copy && Math.abs(now - copy.savedAt) < listAge;
      list = isRecent ? copy.value : await ask(source.works);
      if (!isRecent) kept(await shelf.saveList(hold, list));
    }
    const held = await shelf.held(hold);
    if (!held) return requests;
    let rechecks = RECHECKS;
    // 新しい順なので、入り切らないときは古い作品が残らない
    for (const summary of list) {
      const copy = held.works.get(summary.id);
      const isSame = copy !== undefined && isCurrent(summary, copy.work);
      const isOld = copy !== undefined && now - copy.savedAt > WORK_AGE;
      const isKept = isSame && !(isOld && rechecks-- > 0);
      try {
        await syncWork(summary, isKept ? copy : null, copy?.versions ?? null, held.keys);
      } catch (error) {
        if (!(error instanceof Full)) throw error;
      }
    }
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
  }
  return requests;

  async function syncWork(
    summary: WorkSummary,
    copy: HeldWork | null,
    before: Version[] | null,
    keys: Held['keys'],
  ) {
    const { id } = summary;
    const read = askFor(summary);
    const work = copy?.work ?? (await read(() => source.work(id)));
    if (!work) return;
    if (!copy) kept(await shelf.saveWork(hold, work, false));

    let versions = before ?? [];
    if (work.latestVersion && !isLatest(versions, work)) {
      const list = await read(() => source.versions(id));
      if (!list) return;
      kept(await shelf.saveVersions(hold, id, list));
      versions = list;
    }
    for (const number of versionsToKeep(versions)) {
      if (keys.has(patternKey(id, number))) continue;
      const version = await read(() => source.version(id, number));
      if (version) kept(await shelf.savePattern(hold, id, version));
    }
    for (const photo of work.photos) {
      if (keys.has(photoKey(id, photo.id))) continue;
      const saved = await read(() => source.photo(id, photo.id));
      if (saved !== null) kept(saved);
    }
  }
}

/** 版の一覧の控えに、新しい版と、確定の印が入っているか */
const isLatest = ([latest]: readonly Version[], work: Work) =>
  latest?.number === work.latestVersion?.number &&
  (work.status !== 'confirmed' || latest?.confirmedAt !== null);

/** 読む間に消された作品と写真は、飛ばす */
async function skipGone<T>(reading: Promise<T>): Promise<T | null> {
  try {
    return await reading;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'not_found') return null;
    throw error;
  }
}
