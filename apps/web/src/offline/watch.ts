import { connection, subscribeConnection } from './connection.ts';

/** 圏外の間に、戻れたかを確かめる間隔 (ミリ秒)。初めは、一度の失敗で操作を止め続けないように、すぐ確かめる */
const WAITS = [0, 2_000, 5_000, 15_000, 30_000];

/** 圏外の間だけ、`check` をくり返す。返す関数で止める */
export function watchConnection(check: () => Promise<unknown>): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let wasOffline = false;
  let isChecking = false;
  let isStopped = false;

  const plan = () => {
    clearTimeout(timer);
    if (!connection.get().isOffline || document.hidden || isChecking || isStopped) return;
    timer = setTimeout(() => void run(), WAITS[Math.min(attempt, WAITS.length - 1)]);
    attempt += 1;
  };
  const run = async () => {
    isChecking = true;
    try {
      await check();
    } catch {
      // 届いたかは、connection に入る
    }
    isChecking = false;
    plan();
  };
  const restart = () => {
    attempt = 0;
    plan();
  };
  const changed = () => {
    const { isOffline } = connection.get();
    if (isOffline === wasOffline) return;
    wasOffline = isOffline;
    restart();
  };

  const unsubscribe = subscribeConnection(changed);
  window.addEventListener('offline', connection.lost);
  window.addEventListener('online', restart);
  document.addEventListener('visibilitychange', restart);
  changed();
  return () => {
    clearTimeout(timer);
    isStopped = true;
    unsubscribe();
    window.removeEventListener('offline', connection.lost);
    window.removeEventListener('online', restart);
    document.removeEventListener('visibilitychange', restart);
  };
}
