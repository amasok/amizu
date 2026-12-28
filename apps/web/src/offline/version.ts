import { useSyncExternalStore } from 'react';

/** Service Worker に送る、待っている版へ替える合図 */
export const SWAP = 'swap';
/** この印の付いたアドレスで開くと、画面の控えを全部捨てて、サーバーから読み直す */
export const RESET_PATH = '/?reset';
const SCRIPT = '/sw.js';
/** 替わるのを待つ長さ */
const SWAP_WAIT = 3_000;
const UPDATE_AGE = 60 * 60 * 1000;

const container = () => ('serviceWorker' in navigator ? navigator.serviceWorker : undefined);
let waiting: ServiceWorker | null = null;
const listeners = new Set<() => void>();
const setWaiting = (worker: ServiceWorker | null) => {
  waiting = worker;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
/** 新しい版の画面を、端末に残し終えているか */
export const useNewVersion = () => useSyncExternalStore(subscribe, () => waiting !== null);

/** 待っている版に替える。替わったら (待ち切れなくても) 返す */
export async function swapVersion(worker = waiting): Promise<boolean> {
  const workers = container();
  if (!worker || !workers) return false;
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, SWAP_WAIT, false);
    workers.addEventListener(
      'controllerchange',
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      { once: true },
    );
    worker.postMessage(SWAP);
  });
}

/** 画面の控えと Service Worker を捨てる。壊れた版が残っても、ここから戻れる */
export async function resetScreens(): Promise<void> {
  try {
    const registrations = (await container()?.getRegistrations()) ?? [];
    await Promise.all(registrations.map((registration) => registration.unregister()));
    for (const name of await caches.keys()) await caches.delete(name);
  } catch {
    // 捨てられなくても、`/` を開き直す
  }
}

/** 画面を出す前に呼ぶ。前に開いたときに届いた新しい版があれば、ここで替える。true なら読み込み直す */
export async function startLatest(): Promise<boolean> {
  try {
    const registration = await container()?.getRegistration();
    if (!registration?.waiting || !container()?.controller) return false;
    return await swapVersion(registration.waiting);
  } catch {
    return false;
  }
}

/** 画面を出した後に呼ぶ。画面の部品を裏で全部残し、新しい版が届いたら知らせる */
export async function keepScreens(): Promise<void> {
  const workers = container();
  if (!workers) return;
  try {
    const registration = await workers.register(SCRIPT, { updateViaCache: 'none' });
    const look = () => {
      // 初めて入れたときは、いまの画面と同じ版なので知らせない
      if (workers.controller) setWaiting(registration.waiting);
    };
    look();
    registration.waiting?.addEventListener('statechange', look);
    registration.addEventListener('updatefound', () => {
      registration.installing?.addEventListener('statechange', look);
    });
    let checkedAt = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || Date.now() - checkedAt < UPDATE_AGE) return;
      checkedAt = Date.now();
      registration.update().catch(() => undefined);
    });
  } catch {
    // Service Worker を使えない端末では、圏外で開けないだけで、ほかは変わらない
  }
}
