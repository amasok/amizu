import {
  PHOTO_LIMITS,
  type PatternVersion,
  patternVersionSchema,
  type Session,
  sessionSchema,
  type Version,
  versionSchema,
  type Work,
  workListSchema,
  workSchema,
  type WorkSummary,
} from '@amizu/contract';
import { z } from 'zod';

/** 端末に残す量の上限 (バイト)。超えたら、古い作品から消す */
export const COPY_LIMIT = 200_000_000;
/** サーバーで本人と確かめてから、控えを見せてよい時間 */
export const COPY_LIFETIME = 30 * 24 * 60 * 60 * 1000;
/** 時計が少し戻っただけでは、控えを消さない */
const CLOCK_SLIP = 24 * 60 * 60 * 1000;
/** 控えの形。変えたら増やす。前の形の控えは、読まずに消して作り直す */
const FORMAT = 1;
const DATABASE = 'amizu';
/** 開けないまま待ち続けて、画面を止めないため */
const OPEN_WAIT = 3_000;
/** 消し切れなかった印。次に開いたとき、読む前に消す */
const WIPE_MARK = 'amizu-wipe';

/**
 * 控えを読み書きしてよい人と、その代。消すたびに代が替わるので、
 * 消した後に届いた応答や、別のタブの前の人の処理からは、読めも書けもしない
 */
export interface Hold {
  userId: string;
  epoch: string;
}
export interface Copy<T> {
  value: T;
  /** サーバーから受け取った時刻 */
  savedAt: number;
}
/** 作品 1 つの控え */
export interface HeldWork {
  work: Work;
  /** 新しい順。まだ読んでいなければ null */
  versions: Version[] | null;
  savedAt: number;
}
export interface Held {
  works: Map<string, HeldWork>;
  /** 残してある編み図 (`patternKey`) と写真 (`photoKey`) */
  keys: Set<string>;
  bytes: number;
}

const ownerSchema = z.object({ session: sessionSchema, confirmedAt: z.number() });
const listSchema = z.object({ works: workListSchema.shape.works, savedAt: z.number() });
const heldWorkSchema = z.object({
  work: workSchema,
  versions: z.array(versionSchema).nullable(),
  savedAt: z.number(),
  viewedAt: z.number(),
});
type WorkItem = z.infer<typeof heldWorkSchema>;
/** 中身を開かずに、量と古さを調べるための目次 */
interface Entry {
  key: string;
  workId: string;
  bytes: number;
  /** 作品の行と、作品より先に残した見本の写真に入る。大きいほど新しい */
  rank?: number;
}

const workKey = (workId: string) => `work/${workId}`;
export const patternKey = (workId: string, number: number) => `pattern/${workId}/${String(number)}`;
export const photoKey = (workId: string, id: string) => `photo/${workId}/${id}`;
/** 残しておく版。確定した版を新しいほうから 5 つまでと、いちばん新しい版 */
export const versionsToKeep = (versions: readonly Version[]): number[] => {
  const confirmed = versions.filter(({ confirmedAt }) => confirmedAt !== null).slice(0, 5);
  return [...new Set([...versions.slice(0, 1), ...confirmed].map(({ number }) => number))];
};
/** 一覧の行から見て、控えの作品が古くなっていないか。写真の足し引きは、見本が変わるときだけ分かる */
export const isCurrent = (summary: WorkSummary, work: Work): boolean =>
  summary.updatedAt === work.updatedAt &&
  summary.status === work.status &&
  summary.visibility === work.visibility &&
  summary.cover === (work.photos[0]?.id ?? null);

const isOlder = (one: Work, other: Work) =>
  one.version < other.version || (one.version === other.version && one.updatedAt < other.updatedAt);

/** 作品から作る、一覧の行。サーバーが返すものと同じにする */
const summaryOf = (work: Work): WorkSummary => ({
  id: work.id,
  name: work.name,
  sourceKind: work.sourceKind,
  heightMm: work.size.heightMm,
  targetHeightMm: work.target?.size.heightMm ?? null,
  cover: work.photos[0]?.id ?? null,
  status: work.status,
  visibility: work.visibility,
  mine: work.mine,
  updatedAt: work.updatedAt,
});

/** localStorage の印。使えないブラウザでは付かない */
export const markOf = (key: string) => ({
  isSet: (): boolean => {
    try {
      return localStorage.getItem(key) !== null;
    } catch {
      return false;
    }
  },
  /** 付け外しができたら true */
  set: (on: boolean): boolean => {
    try {
      if (on) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  },
});
const mark = markOf(WIPE_MARK);

const sizeOf = (value: unknown) => JSON.stringify(value).length * 2;

const result = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('控えを読めない'));
    };
  });

const dropDatabase = () => {
  try {
    indexedDB.deleteDatabase(DATABASE);
  } catch {
    // IndexedDB のない端末には、控えもない
  }
};

interface Stores {
  items: IDBObjectStore;
  entries: IDBObjectStore;
}
/** 全部消して、代を替える */
const empty = async ({ items, entries }: Stores): Promise<void> => {
  await Promise.all([result(items.clear()), result(entries.clear())]);
  await result(items.put(crypto.randomUUID(), 'epoch'));
};
const readEpoch = (items: IDBObjectStore) => result<unknown>(items.get('epoch'));
const readOwner = async (items: IDBObjectStore) =>
  ownerSchema.safeParse(await result(items.get('owner'))).data;
const readWork = async (items: IDBObjectStore, workId: string): Promise<WorkItem | null> =>
  heldWorkSchema.safeParse(await result(items.get(workKey(workId)))).data ?? null;
const readList = async (items: IDBObjectStore): Promise<Copy<WorkSummary[]> | null> => {
  const list = listSchema.safeParse(await result(items.get('list'))).data;
  return list ? { value: list.works, savedAt: list.savedAt } : null;
};
const readEntries = async ({ entries }: Stores) => (await result(entries.getAll())) as Entry[];

const remove = async ({ items, entries }: Stores, gone: readonly Entry[]): Promise<void> => {
  await Promise.all(
    gone.flatMap(({ key }) => [result(items.delete(key)), result(entries.delete(key))]),
  );
};
const bytesOf = (entries: readonly Entry[]) => entries.reduce((sum, { bytes }) => sum + bytes, 0);
/** `workId` の作品より古い作品の ID。古い順。@param rank その作品の控えが、まだないときの新しさ */
function olderThan(all: readonly Entry[], workId: string, rank = Infinity): string[] {
  const ranks = new Map<string, number>();
  for (const entry of all) {
    const isWork = entry.key === workKey(entry.workId);
    if (isWork || !ranks.has(entry.workId)) ranks.set(entry.workId, entry.rank ?? 0);
  }
  const own = ranks.get(workId) ?? rank;
  return [...ranks]
    .filter(([id, one]) => id !== workId && one < own)
    .toSorted(([, a], [, b]) => a - b)
    .map(([id]) => id);
}

export interface StoreOptions {
  now?: () => number;
  limit?: number;
  openWait?: number;
  /** 控えの形の番号 */
  format?: number;
}
export type CopyStore = ReturnType<typeof createStore>;

/**
 * 端末に残す控え (IndexedDB)。使えない端末や、いっぱいの端末では、投げずに null か false を返す。
 * 確かめと読み書きは、必ず 1 つのトランザクションで行う
 */
export function createStore({
  now = Date.now,
  limit = COPY_LIMIT,
  openWait = OPEN_WAIT,
  format = FORMAT,
}: StoreOptions = {}) {
  let opening: Promise<IDBDatabase | null> | undefined;

  function connect(): Promise<IDBDatabase | null> {
    return new Promise((resolve) => {
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        resolve(null);
      }, openWait);
      const finish = (database: IDBDatabase | null) => {
        clearTimeout(timer);
        if (late) database?.close();
        else resolve(database);
      };
      try {
        const request = indexedDB.open(DATABASE, format);
        request.onupgradeneeded = () => {
          const database = request.result;
          for (const name of [...database.objectStoreNames]) database.deleteObjectStore(name);
          database.createObjectStore('items');
          database.createObjectStore('entries', { keyPath: 'key' });
        };
        request.onsuccess = () => {
          const database = request.result;
          const forget = () => {
            opening = undefined;
          };
          // 新しい版の画面が、控えの形を替えるのを妨げない
          database.onversionchange = () => {
            database.close();
            forget();
          };
          database.onclose = forget;
          finish(database);
        };
        request.onerror = () => {
          finish(null);
        };
      } catch {
        finish(null);
      }
    });
  }

  async function open(): Promise<IDBDatabase | null> {
    const attempt = (opening ??= connect());
    const database = await attempt;
    // 開けなかったことは覚えず、次に使うときに試し直す
    if (!database && opening === attempt) opening = undefined;
    if (database && mark.isSet()) {
      await transact(database, 'readwrite', empty);
      mark.set(false);
    }
    return database;
  }

  /** 1 つのトランザクション。`body` が投げたら、何も書かない */
  async function transact<T>(
    database: IDBDatabase,
    mode: IDBTransactionMode,
    body: (stores: Stores) => Promise<T>,
  ): Promise<T> {
    const transaction = database.transaction(['items', 'entries'], mode);
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onabort = () => {
        reject(transaction.error ?? new Error('控えを書けない'));
      };
    });
    done.catch(() => undefined);
    let value: T;
    try {
      value = await body({
        items: transaction.objectStore('items'),
        entries: transaction.objectStore('entries'),
      });
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // もう止まっている
      }
      throw error;
    }
    await done;
    return value;
  }

  /** 控えの持ち主か。30 日を過ぎていれば 'expired' */
  async function check(items: IDBObjectStore, hold: Hold): Promise<'ok' | 'expired' | 'other'> {
    if ((await readEpoch(items)) !== hold.epoch) return 'other';
    const owner = await readOwner(items);
    if (owner?.session.userId !== hold.userId) return 'other';
    return isFresh(owner.confirmedAt) ? 'ok' : 'expired';
  }
  const isFresh = (confirmedAt: number) => {
    const age = now() - confirmedAt;
    return age <= COPY_LIFETIME && age >= -CLOCK_SLIP;
  };

  /** 持ち主として読み書きする。持ち主でなければ、端末が使えなければ null */
  async function asOwner<T>(
    hold: Hold,
    mode: IDBTransactionMode,
    body: (stores: Stores) => Promise<T>,
  ): Promise<T | null> {
    try {
      const database = await open();
      if (!database) return null;
      const outcome = await transact(database, mode, async (stores) => {
        const state = await check(stores.items, hold);
        return state === 'ok' ? { value: await body(stores) } : state;
      });
      if (typeof outcome === 'object') return outcome.value;
      if (outcome === 'expired') await clear(hold.epoch);
      return null;
    } catch {
      return null;
    }
  }

  /**
   * すべて消す。`epoch` を渡すと、その代のときだけ消す。
   * 消せなければ印を残し、次に開いたときに、読む前に消す
   */
  async function clear(epoch?: string): Promise<void> {
    if (epoch === undefined) mark.set(true);
    try {
      const database = await open();
      if (!database) throw new Error('控えを開けない');
      await transact(database, 'readwrite', async (stores) => {
        const isOther = epoch !== undefined && (await readEpoch(stores.items)) !== epoch;
        if (!isOther) await empty(stores);
      });
      mark.set(false);
    } catch {
      mark.set(true);
      // 開けないので、丸ごと消すことも頼む
      dropDatabase();
    }
  }

  /** 上限に収まるように、古い作品を消してから書く。それでも入らなければ、書かずに false */
  async function write(stores: Stores, entry: Entry, value: unknown): Promise<boolean> {
    let left = (await readEntries(stores)).filter(({ key }) => key !== entry.key);
    const before = left;
    for (const workId of olderThan(before, entry.workId, entry.rank)) {
      if (bytesOf(left) + entry.bytes <= limit) break;
      left = left.filter((one) => one.workId !== workId);
    }
    if (bytesOf(left) + entry.bytes > limit) return false;
    await remove(
      stores,
      before.filter((one) => !left.includes(one)),
    );
    await Promise.all([
      result(stores.items.put(value, entry.key)),
      result(stores.entries.put(entry)),
    ]);
    return true;
  }
  const writeWork = (stores: Stores, item: WorkItem) => {
    const { id, updatedAt } = item.work;
    const rank = Math.max(updatedAt, item.viewedAt);
    return write(stores, { key: workKey(id), workId: id, bytes: sizeOf(item), rank }, item);
  };
  /** 作品の控えのうち、`prefix` で始まり、`kept` にないものを消す */
  const prune = async (stores: Stores, workId: string, prefix: string, kept: string[]) => {
    const all = await readEntries(stores);
    await remove(
      stores,
      all.filter(
        ({ key, workId: owner }) =>
          owner === workId && key.startsWith(prefix) && !kept.includes(key),
      ),
    );
  };

  /** 端末の空きが尽きて書けないときは、いちばん古い作品を消して試し直す */
  async function save(
    hold: Hold,
    workId: string,
    body: (stores: Stores) => Promise<boolean>,
  ): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const saved = await asOwner(hold, 'readwrite', body);
      if (saved !== null) return saved;
      const hasMadeRoom = await asOwner(hold, 'readwrite', async (stores) => {
        const all = await readEntries(stores);
        const [oldest] = olderThan(all, workId);
        await remove(
          stores,
          all.filter((entry) => entry.workId === oldest),
        );
        return oldest !== undefined;
      });
      if (!hasMadeRoom) return false;
    }
    return false;
  }

  return {
    clear,
    /** だれの控えか分からないまま、消すことになった。次に開いたとき、読む前に消す */
    clearNext: () => {
      if (!mark.set(true)) dropDatabase();
    },

    /** いまの代。ログインを確かめる前に読み、`enter` に渡す。使えない端末では null */
    async epoch(): Promise<string | null> {
      try {
        const database = await open();
        if (!database) return null;
        return await transact(database, 'readwrite', async ({ items }) => {
          const epoch = await readEpoch(items);
          if (typeof epoch === 'string') return epoch;
          const made = crypto.randomUUID();
          await result(items.put(made, 'epoch'));
          return made;
        });
      } catch {
        return null;
      }
    },

    /**
     * サーバーが確かめた人を、控えの持ち主にする。別の人の控えは消す。
     * 確かめている間に消されていたら (別のタブでログアウトした)、null
     */
    async enter(session: Session, before: string): Promise<Hold | null> {
      try {
        const database = await open();
        if (!database) return null;
        return await transact(database, 'readwrite', async (stores) => {
          const { items } = stores;
          if ((await readEpoch(items)) !== before) return null;
          const owner = await readOwner(items);
          const isSame = owner?.session.userId === session.userId && isFresh(owner.confirmedAt);
          if (!isSame) await empty(stores);
          await result(items.put({ session, confirmedAt: now() }, 'owner'));
          return { userId: session.userId, epoch: String(await readEpoch(items)) };
        });
      } catch {
        return null;
      }
    },

    /** 圏外で開いたときの持ち主。30 日を過ぎていれば、消して null。開けず、いるか分からなければ undefined */
    async owner(): Promise<{ session: Session; hold: Hold } | null | undefined> {
      try {
        const database = await open();
        if (!database) return undefined;
        const { epoch, owner } = await transact(database, 'readonly', async ({ items }) => ({
          epoch: await readEpoch(items),
          owner: await readOwner(items),
        }));
        if (!owner || typeof epoch !== 'string') return null;
        if (!isFresh(owner.confirmedAt)) {
          await clear(epoch);
          return null;
        }
        return { session: owner.session, hold: { userId: owner.session.userId, epoch } };
      } catch {
        return undefined;
      }
    },

    list: (hold: Hold) => asOwner(hold, 'readonly', ({ items }) => readList(items)),

    /** 一覧を残し、一覧にない作品 (消された・見えなくなった) を消す */
    async saveList(hold: Hold, works: WorkSummary[]): Promise<boolean> {
      const saved = await asOwner(hold, 'readwrite', async (stores) => {
        const { items } = stores;
        const visible = new Set(works.map(({ id }) => id));
        const all = await readEntries(stores);
        await remove(
          stores,
          all.filter(({ workId }) => !visible.has(workId)),
        );
        await result(items.put({ works, savedAt: now() }, 'list'));
        const owner = await readOwner(items);
        await result(items.put({ ...owner, confirmedAt: now() }, 'owner'));
        return true;
      });
      return saved ?? false;
    },

    /** 一覧で変わっていないと確かめてあれば、その時刻の控えとして返す */
    work: (hold: Hold, workId: string): Promise<Copy<Work> | null> =>
      asOwner(hold, 'readonly', async ({ items }) => {
        const item = await readWork(items, workId);
        if (!item) return null;
        const list = await readList(items);
        const summary = list?.value.find(({ id }) => id === workId);
        const isChecked = list && summary && isCurrent(summary, item.work);
        const savedAt = isChecked ? Math.max(item.savedAt, list.savedAt) : item.savedAt;
        return { value: item.work, savedAt };
      }),

    /** @param viewed 人が開いたか。開いた作品は、後まで残す */
    saveWork: (hold: Hold, work: Work, viewed: boolean): Promise<boolean> =>
      save(hold, work.id, async (stores) => {
        const before = await readWork(stores.items, work.id);
        // 別のタブで直した後に、直す前の応答が遅れて届いた
        if (before && isOlder(work, before.work)) return true;
        const kept = work.photos.map(({ id }) => photoKey(work.id, id));
        await prune(stores, work.id, 'photo/', kept);
        // 圏外の一覧にも、読んだばかりの名前と見本を出す。登録したばかりの作品も入れる
        const list = await readList(stores.items);
        if (list && (viewed || list.value.some(({ id }) => id === work.id))) {
          const others = list.value.filter(({ id }) => id !== work.id);
          const works = [summaryOf(work), ...others].toSorted((a, b) => b.updatedAt - a.updatedAt);
          await result(stores.items.put({ works, savedAt: list.savedAt }, 'list'));
        }
        return writeWork(stores, {
          work,
          versions: before?.versions ?? null,
          savedAt: now(),
          viewedAt: viewed ? now() : (before?.viewedAt ?? 0),
        });
      }),

    /** 新しい順 */
    versions: (hold: Hold, workId: string): Promise<Version[] | null> =>
      asOwner(hold, 'readonly', async ({ items }) => {
        const item = await readWork(items, workId);
        return item?.versions ?? null;
      }),

    /** 作品の控えがなければ、残さない */
    saveVersions: (hold: Hold, workId: string, versions: Version[]): Promise<boolean> =>
      save(hold, workId, async (stores) => {
        const item = await readWork(stores.items, workId);
        if (!item) return false;
        const kept = versionsToKeep(versions).map((number) => patternKey(workId, number));
        await prune(stores, workId, 'pattern/', kept);
        return writeWork(stores, { ...item, versions });
      }),

    /** 確定の印は後から付くので、版の一覧のほうを使う */
    pattern: (hold: Hold, workId: string, number: number): Promise<PatternVersion | null> =>
      asOwner(hold, 'readonly', async ({ items }) => {
        const saved: unknown = await result(items.get(patternKey(workId, number)));
        const found = patternVersionSchema.safeParse(saved).data;
        if (!found) return null;
        const versions = (await readWork(items, workId))?.versions;
        return { ...found, ...versions?.find((version) => version.number === number) };
      }),

    savePattern: (hold: Hold, workId: string, version: PatternVersion): Promise<boolean> =>
      save(hold, workId, async (stores) => {
        if (!(await readWork(stores.items, workId))) return false;
        const key = patternKey(workId, version.number);
        return write(stores, { key, workId, bytes: sizeOf(version) }, version);
      }),

    photo: (hold: Hold, workId: string, id: string): Promise<Blob | null> =>
      asOwner(hold, 'readonly', async ({ items }) => {
        const found: unknown = await result(items.get(photoKey(workId, id)));
        return found instanceof Blob && found.size > 0 ? found : null;
      }),

    /** 作品の控えに載っている写真を残す。作品をまだ残していなければ、一覧の見本だけを残す */
    savePhoto: (hold: Hold, workId: string, id: string, photo: Blob): Promise<boolean> =>
      save(hold, workId, async (stores) => {
        const item = await readWork(stores.items, workId);
        const entry = { key: photoKey(workId, id), workId, bytes: photo.size };
        if (item) {
          return item.work.photos.some((one) => one.id === id) && write(stores, entry, photo);
        }
        const list = await readList(stores.items);
        const summary = list?.value.find((one) => one.id === workId);
        if (summary?.cover !== id) return false;
        return write(stores, { ...entry, rank: summary.updatedAt }, photo);
      }),

    /** 見えなくなった作品を消す */
    async dropWork(hold: Hold, workId: string): Promise<void> {
      await asOwner(hold, 'readwrite', async (stores) => {
        await prune(stores, workId, '', []);
        const list = await readList(stores.items);
        if (!list) return;
        const works = list.value.filter(({ id }) => id !== workId);
        await result(stores.items.put({ works, savedAt: list.savedAt }, 'list'));
      });
    },

    held: (hold: Hold): Promise<Held | null> =>
      asOwner(hold, 'readonly', async (stores) => {
        const all = await readEntries(stores);
        const works = new Map<string, HeldWork>();
        const range = IDBKeyRange.bound('work/', 'work/\uffff');
        for (const found of await result<unknown[]>(stores.items.getAll(range))) {
          const item = heldWorkSchema.safeParse(found).data;
          if (item) works.set(item.work.id, item);
        }
        return { works, keys: new Set(all.map(({ key }) => key)), bytes: bytesOf(all) };
      }),

    /** その作品より古い作品を全部消せば、写真 1 枚が入るか */
    async hasRoom(hold: Hold, workId: string, updatedAt: number): Promise<boolean> {
      const has = await asOwner(hold, 'readonly', async (stores) => {
        const all = await readEntries(stores);
        const older = new Set(olderThan(all, workId, updatedAt));
        const left = all.filter((entry) => !older.has(entry.workId));
        return bytesOf(left) + PHOTO_LIMITS.bytes <= limit;
      });
      return has ?? false;
    },
  };
}
