// 一部の要求だけが届かない端末や、切れたり戻ったりする回線で、要求をくり返し続けないか
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { everything, HANA, newDevice, summary, work } from './support/device.ts';

const bear = work('bear', { photos: [{ id: 'front', view: 'front', note: '', marks: {} }] });
const SESSION = '/session';
const LIST = '/works';
const DETAIL = '/works/bear';
const PHOTO = '/works/bear/photos/front';
const CONTENT: Record<string, unknown> = {
  [SESSION]: HANA,
  [LIST]: { works: [summary(bear)] },
  [DETAIL]: bear,
  [PHOTO]: {},
};

/** ログインした画面。作品と写真を出し、つながり直すたびに読み直す */
async function open() {
  vi.resetModules();
  const api = await import('../src/api.ts');
  const { connection, subscribeConnection } = await import('../src/offline/connection.ts');
  const { watchConnection } = await import('../src/offline/watch.ts');
  /** 届かないパス */
  const blocked = new Set<string>();
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const path = url.replace(/^\/api/, '');
    sent.push(path);
    // 端末の中で止められた要求は、サーバーの応えより先に終わる
    await new Promise((resolve) => setTimeout(resolve, blocked.has(path) ? 1 : 20));
    if (blocked.has(path)) throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(CONTENT[path]));
  });
  const starting = api.getSession();
  await everything();
  await vi.advanceTimersByTimeAsync(100);
  await starting;
  const show = () => {
    for (const reading of [
      api.listWorks(),
      api.getWork('bear'),
      api.background.photo('bear', 'front'),
    ]) {
      reading.catch(() => undefined);
    }
  };
  const readPhoto = () => {
    api.background.photo('bear', 'front').catch(() => undefined);
  };
  let { round, retry } = connection.get();
  const wasOffline: boolean[] = [];
  const stops = [
    subscribeConnection(() => {
      const now = connection.get();
      if (now.isOffline !== (wasOffline.at(-1) ?? false)) wasOffline.push(now.isOffline);
      if (now.retry !== retry) {
        ({ retry } = now);
        // 出ている写真は、読めるまで試し直す
        readPhoto();
      }
      if (connection.get().round === round) return;
      ({ round } = connection.get());
      show();
    }),
    watchConnection(api.checkSession),
  ];
  /** 時計を進める。控えの読み書きは本物の時間で動くので、1 秒ごとに終わりを待つ */
  const pass = async (seconds: number) => {
    for (let second = 0; second < seconds; second += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      await everything();
    }
  };
  const count = (path: string) => sent.filter((one) => one === path).length;
  return {
    connection,
    show,
    pass,
    count,
    wasOffline,
    block: (...paths: string[]) => {
      for (const path of paths) blocked.add(path);
    },
    unblock: () => {
      blocked.clear();
    },
    forget: () => {
      sent.length = 0;
    },
    stop: () => {
      for (const stop of stops) stop();
    },
  };
}
type Screen = Awaited<ReturnType<typeof open>>;

let screen: Screen;
beforeEach(async () => {
  newDevice();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  screen = await open();
  screen.show();
  await screen.pass(1);
  screen.forget();
});
afterEach(() => {
  screen.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('一部の要求だけが届かない', () => {
  it('写真だけなら圏外にせず、画面も読み直さない', async () => {
    screen.block(PHOTO);
    screen.show();
    await screen.pass(60);
    expect(screen.wasOffline).toEqual([]);
    // 初めの失敗と、すぐ・30 秒後の試し直し
    expect([screen.count(SESSION), screen.count(LIST), screen.count(PHOTO)]).toEqual([2, 1, 3]);
    await screen.pass(10 * 60);
    screen.forget();
    // 続けると、5 分に 1 回になる
    await screen.pass(30 * 60);
    expect(screen.count(SESSION)).toBeLessThanOrEqual(7);
    expect(screen.count(PHOTO)).toBeLessThanOrEqual(7);
    expect(screen.count(LIST)).toBe(0);
  });

  it('写真が一度だけ届かなくても、すぐに試し直す。一覧は読み直さない', async () => {
    screen.block(PHOTO);
    screen.show();
    await vi.advanceTimersByTimeAsync(10);
    screen.unblock();
    await screen.pass(120);
    expect([screen.count(SESSION), screen.count(LIST), screen.count(PHOTO)]).toEqual([1, 1, 2]);
  });

  it('写真が届かない画面を次々に開いても、確かめるのは 30 秒に 1 回まで', async () => {
    screen.block(PHOTO);
    for (let i = 0; i < 60; i += 1) {
      screen.show();
      await screen.pass(1);
    }
    expect(screen.count(SESSION)).toBeLessThanOrEqual(3);
    expect(screen.wasOffline).toEqual([]);
  });

  it('作品だけが届かなくても、確かめと読み直しの間隔は空いていく', async () => {
    screen.block(DETAIL);
    screen.show();
    await screen.pass(10);
    expect(screen.count(SESSION)).toBeLessThanOrEqual(4);
    expect(screen.count(LIST)).toBeLessThanOrEqual(4);
    await screen.pass(20 * 60);
    screen.forget();
    // 続けると、5 分に 1 回になる
    await screen.pass(30 * 60);
    expect(screen.count(SESSION)).toBeLessThanOrEqual(7);
    expect(screen.count(LIST)).toBeLessThanOrEqual(7);
  });
});

describe('本当の圏外', () => {
  const ALL = Object.keys(CONTENT);

  it('写真だけを読んでいるときに切れても、圏外と分かる。戻るとすぐに読み直す', async () => {
    screen.block(...ALL);
    const { background } = await import('../src/api.ts');
    background.photo('bear', 'front').catch(() => undefined);
    await screen.pass(3);
    expect(screen.connection.get().isOffline).toBe(true);
    await screen.pass(120);
    // すぐ・2・5・15・30 秒
    expect(screen.count(SESSION)).toBeLessThanOrEqual(8);

    screen.unblock();
    screen.forget();
    await screen.pass(30);
    expect(screen.connection.get().isOffline).toBe(false);
    expect([screen.count(SESSION), screen.count(LIST), screen.count(DETAIL)]).toEqual([1, 1, 1]);
  });

  /** 切れてから、`seconds` 秒の間に確かめた回数 */
  const lose = async (seconds: number) => {
    screen.block(...ALL);
    screen.forget();
    screen.connection.lost();
    await screen.pass(seconds);
    return screen.count(SESSION);
  };
  const back = async () => {
    screen.unblock();
    await screen.pass(30);
    expect(screen.connection.get().isOffline).toBe(false);
  };

  it('戻ってすぐにまた切れたら、間を空けて確かめる。しばらくつながっていれば、初めに戻す', async () => {
    expect(await lose(1)).toBe(1);
    await back();
    expect(await lose(1)).toBe(0);
    await back();
    await screen.pass(60);
    expect(await lose(1)).toBe(1);
  });
});
