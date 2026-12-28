// 画面の部品だけを端末に残す Service Worker。作品や写真は、ここには入れない (src/offline/store.ts)。
// ほかのファイルを読み込まないこと。1 つの古い形式のスクリプトとして配るため
const worker = self as unknown as ServiceWorkerGlobalScope;

/** build のときに vite.config.ts が、残すファイルと、その中身から決めた版に置き換える */
declare const __SCREENS__: { version: string; files: string[]; entry: string };
const { version, files, entry } = __SCREENS__;

const PREFIX = 'amizu-screens-';
const CACHE = PREFIX + version;
/** 名前に中身の印が入っているので、版が違っても、同じ名前なら同じ中身 */
const isAsset = (path: string) => path.startsWith('/assets/');
const NOT_SCREENS = /^\/(?:api|mcp|photos|pictures)(?:\/|$)|^\/sw\.js$/;

/** 1 つでも残せなければ、この版を入れない。前の版がそのまま動く */
async function keepFiles(): Promise<void> {
  const cache = await caches.open(CACHE);
  await Promise.all(
    files.map(async (path) => {
      const kept = isAsset(path) ? await caches.match(path) : undefined;
      await cache.put(path, kept ?? (await fetchFile(path)));
    }),
  );
}

/** ないファイルには、サーバーが index.html を返す。配っている途中で、ほかの版が混ざるのも防ぐ */
async function fetchFile(path: string): Promise<Response> {
  const response = await fetch(path, { cache: 'reload', credentials: 'omit' });
  if (!response.ok || response.redirected) throw new Error('画面の部品を読めない');
  const isPage = (response.headers.get('Content-Type') ?? '').startsWith('text/html');
  if (isPage !== (path === '/')) throw new Error('画面の部品が違う');
  if (isPage && !(await response.clone().text()).includes(entry)) {
    throw new Error('画面の版が違う');
  }
  return response;
}

/** 使い始めた版に付ける印。使われずに次の版に替わったものと見分ける */
const USED = '/used';

/** 前の版のタブが開いていることがあるので、直前に使っていた版の部品は残す */
async function discardOld(): Promise<void> {
  const names = (await caches.keys()).filter((name) => name.startsWith(PREFIX) && name !== CACHE);
  const used: string[] = [];
  for (const name of names) {
    if (await (await caches.open(name)).match(USED)) used.push(name);
  }
  const last = used.at(-1);
  await Promise.all(names.filter((name) => name !== last).map((name) => caches.delete(name)));
  await (await caches.open(CACHE)).put(USED, new Response());
}

worker.addEventListener('install', (event) => {
  event.waitUntil(
    keepFiles().catch(async (error: unknown) => {
      await caches.delete(CACHE);
      throw error;
    }),
  );
});
worker.addEventListener('activate', (event) => {
  event.waitUntil(discardOld().then(() => worker.clients.claim()));
});
worker.addEventListener('message', (event) => {
  // 画面が選んだときだけ、待たずに替わる (src/offline/version.ts の SWAP)
  if (event.data === 'swap') event.waitUntil(worker.skipWaiting());
});

worker.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== worker.location.origin) return;
  if (NOT_SCREENS.test(url.pathname)) return;
  if (request.mode === 'navigate') {
    // 画面が壊れたときに戻るための道。控えを使わない
    if (url.searchParams.has('reset')) return;
    event.respondWith(answer('/', request));
  } else if (files.includes(url.pathname) || isAsset(url.pathname)) {
    event.respondWith(answerFile(url.pathname, event));
  }
});

/** `/?reset` の画面には、部品も控えから渡さない。控えの部品が壊れていても戻れるように */
async function answerFile(path: string, { request, clientId }: FetchEvent): Promise<Response> {
  const client = clientId ? await worker.clients.get(clientId) : undefined;
  if (client && new URL(client.url).searchParams.has('reset')) return fetch(request);
  return answer(path, request);
}

async function answer(path: string, request: Request): Promise<Response> {
  let kept: Response | undefined;
  try {
    kept = await (await caches.open(CACHE)).match(path);
    if (!kept && isAsset(path)) kept = await caches.match(path);
  } catch {
    // 控えが壊れていても、サーバーから読めばよい
  }
  return kept ?? fetch(request);
}
