import { connection, subscribeConnection } from './connection.ts';

/** 圏外の間に、戻れたかを確かめる間隔 (ミリ秒)。初めは、一度の失敗で操作を止め続けないように、すぐ確かめる */
const WAITS = [0, 2_000, 5_000, 15_000, 30_000];

/** つながっているはずなのに、写真か裏の読み込みが届かないときに、確かめる間隔 */
const DOUBT_WAIT = 30_000;

/**
 * 圏外の間は `check` をくり返し、圏外かもしれないときは 1 回だけ行う。返す関数で止める。
 * 戻ってすぐにまた切れたら、間隔は初めに戻さず、続けて切れた回数だけ長い所から始める
 */
export function watchConnection(check: () => Promise<unknown>): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let wasOffline = false;
  let isChecking = false;
  let isStopped = false;
  let isDoubtful = false;
  let checkedAt = -Infinity;

  const plan = () => {
    clearTimeout(timer);
    const { isOffline } = connection.get();
    if (!(isOffline || isDoubtful) || document.hidden || isChecking || isStopped) return;
    if (isOffline) {
      timer = setTimeout(() => void run(), WAITS[Math.min(attempt, WAITS.length - 1)]);
      attempt += 1;
    } else {
      const wait = Math.max(0, checkedAt + DOUBT_WAIT - performance.now());
      timer = setTimeout(() => void run(), wait);
    }
  };
  const run = async () => {
    isChecking = true;
    checkedAt = performance.now();
    try {
      await check();
    } catch {
      // 届いたかは、connection に入る
    }
    isChecking = false;
    isDoubtful = false;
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
    attempt = connection.lapses();
    plan();
  };
  const doubted = () => {
    if (connection.get().isOffline || isDoubtful) return;
    isDoubtful = true;
    plan();
  };

  const unsubscribe = subscribeConnection(changed);
  connection.onDoubt(doubted);
  window.addEventListener('offline', connection.lost);
  window.addEventListener('online', restart);
  document.addEventListener('visibilitychange', restart);
  changed();
  return () => {
    clearTimeout(timer);
    isStopped = true;
    unsubscribe();
    connection.onDoubt(() => undefined);
    window.removeEventListener('offline', connection.lost);
    window.removeEventListener('online', restart);
    document.removeEventListener('visibilitychange', restart);
  };
}
