import type { WorkSummary } from '@amizu/contract';
import { background, currentHold, onWorksRead, store } from '../api.ts';
import { connection, subscribeConnection } from './connection.ts';
import { fetchPhoto } from './photos.ts';
import { BACK_AGE, LIST_AGE, syncCopies } from './sync.ts';

const source = {
  ...background,
  photo: async (workId: string, id: string) => (await fetchPhoto(workId, id)).saved,
};

let isRunning = false;
/** 動いている間に、もう一度頼まれた */
let next: { known: WorkSummary[] | undefined } | null = null;
/** 圏外から戻った後、まだ一覧を確かめていない */
let isBack = false;

async function run(known?: WorkSummary[]): Promise<void> {
  if (isRunning) {
    next = { known: known ?? next?.known };
    return;
  }
  if (connection.get().isOffline) return;
  isRunning = true;
  try {
    const hold = await currentHold();
    // いくつタブがあっても、読むのは 1 つだけ
    await navigator.locks.request('amizu-sync', { ifAvailable: true }, async (lock) => {
      if (!lock || !hold) return;
      const listAge = isBack ? BACK_AGE : LIST_AGE;
      isBack = false;
      await syncCopies(store, hold, source, { known, listAge });
    });
    if (isInstalled()) await askToPersist();
  } catch {
    // 圏外になったか、ログインが切れた。次に頼まれたときに、残りから続ける
  }
  isRunning = false;
  const again = next;
  next = null;
  if (again) void run(again.known);
}

/** ログインしている間、見える作品を端末に残し続ける。返す関数で止める */
export function keepCopies(): () => void {
  onWorksRead((read) => void run('works' in read ? read.works : undefined));
  const look = () => {
    if (!document.hidden) void run();
  };
  let wasOffline = connection.get().isOffline;
  let { retry } = connection.get();
  const unsubscribe = subscribeConnection(() => {
    const { isOffline, retry: next } = connection.get();
    if (wasOffline && !isOffline) isBack = true;
    if ((wasOffline && !isOffline) || next !== retry) look();
    retry = next;
    wasOffline = isOffline;
  });
  document.addEventListener('visibilitychange', look);
  // 一覧の画面は、自分で読んだ一覧を渡してくる
  if (window.location.pathname !== '/') void run();
  return () => {
    onWorksRead(() => undefined);
    unsubscribe();
    document.removeEventListener('visibilitychange', look);
  };
}

/** ホーム画面から開いているか */
export const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches;

/** ブラウザが勝手に消さないように頼む。頼めないブラウザでは false */
export async function askToPersist(): Promise<boolean> {
  try {
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    return false;
  }
}
