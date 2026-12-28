// api.ts を壊しにいく側のテスト。サーバーは偽物で、応える順番と時刻はテストが決める
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../src/offline/store.ts';
import { everything, HANA, newDevice, summary, TARO, work } from './support/device.ts';

interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
}
type Answer = () => Response | Promise<Response>;

const json = (content: unknown, status = 200) =>
  new Response(JSON.stringify(content), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const failure = (error: string, status: number) => () => json({ error }, status);
const offline = () => Promise.reject(new TypeError('Failed to fetch'));

const bear = work('bear', { name: 'くま' });

/** 偽のサーバー。`routes` を差し替えて、次の応えを決める */
function server() {
  const calls: Call[] = [];
  const routes: Record<string, Answer> = {
    'GET /session': () => json(HANA),
    'POST /logout': () => new Response(null, { status: 204 }),
    'GET /works': () => json({ works: [summary(bear)] }),
    'GET /works/bear': () => json(bear),
  };
  const waiting = new Map<string, () => void>();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const call = {
      method: init.method ?? 'GET',
      path: url.replace(/^\/api/, ''),
      headers: (init.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    const name = `${call.method} ${call.path}`;
    waiting.get(name)?.();
    const answer = routes[name];
    if (!answer) throw new Error(`応えがない: ${name}`);
    return answer();
  });
  return {
    calls,
    routes,
    sent: () => calls.map(({ method, path }) => `${method} ${path}`),
    /** `name` の要求を、テストが返すまで止める */
    hold(name: string) {
      const response = Promise.withResolvers<Response>();
      const arrived = Promise.withResolvers<undefined>();
      routes[name] = () => response.promise;
      waiting.set(name, () => {
        arrived.resolve(undefined);
      });
      return { arrived: arrived.promise, answer: response.resolve, drop: response.reject };
    },
    goOffline() {
      for (const name of Object.keys(routes)) routes[name] = offline;
    },
  };
}

async function load() {
  vi.resetModules();
  const api = await import('../src/api.ts');
  const { connection } = await import('../src/offline/connection.ts');
  return { api, connection };
}
/** ログインして、一覧と作品を控えに残した画面 */
async function signedIn() {
  const fake = server();
  const loaded = await load();
  await loaded.api.getSession();
  await loaded.api.listWorks();
  await loaded.api.getWork('bear');
  await vi.waitFor(async () => {
    expect(await everything()).toContain('work/bear');
  });
  fake.calls.length = 0;
  return { ...loaded, fake };
}
const hasNothing = async () => {
  const all = await everything();
  expect(all).not.toContain('work/');
  expect(all).not.toContain('くま');
  expect(all).not.toContain(HANA.email);
};

beforeEach(() => {
  newDevice();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('圏外のログアウト', () => {
  it('控えをすぐ消し、つながったら /logout だけを先に送り、終わるまでほかを出さない', async () => {
    const { api, fake } = await signedIn();
    fake.routes['POST /logout'] = offline;
    await api.logout();
    await hasNothing();
    expect(localStorage.getItem('amizu-logout')).not.toBeNull();
    fake.calls.length = 0;

    const logout = fake.hold('POST /logout');
    fake.routes['GET /settings'] = failure('unauthorized', 401);
    fake.routes['GET /works'] = failure('unauthorized', 401);
    const others = Promise.allSettled([api.listWorks(), api.getSettings(), api.getSession()]);
    await logout.arrived;
    // 別の接続を開き直すまで待っても、後ろの要求は出ていない
    await everything();
    expect(fake.sent()).toEqual(['POST /logout']);
    fake.routes['GET /session'] = failure('unauthorized', 401);
    logout.answer(new Response(null, { status: 204 }));
    await others;
    expect(fake.sent().filter((name) => name === 'POST /logout')).toHaveLength(1);
    expect(fake.sent()[0]).toBe('POST /logout');
    expect(localStorage.getItem('amizu-logout')).toBeNull();
  });

  it.each([
    ['500', failure('internal_error', 500)],
    ['429', failure('too_many_requests', 429)],
    ['壊れた応答の 502', () => new Response('<html>', { status: 502 })],
    ['通信断', offline],
  ])('/logout が %s なら印が残り、ほかの要求は出ない', async (_, answer) => {
    const { api, fake } = await signedIn();
    fake.routes['POST /logout'] = answer;
    await api.logout();
    fake.calls.length = 0;

    await expect(api.requestCode('hana@example.com')).rejects.toThrow();
    await expect(api.listWorks()).rejects.toThrow();
    // 開き直してもログインの画面
    expect(await (await load()).api.getSession()).toBeNull();
    expect(new Set(fake.sent())).toEqual(new Set(['POST /logout']));
    expect(localStorage.getItem('amizu-logout')).not.toBeNull();
    await hasNothing();
  });

  it('ログアウトの後に届いた前の人の応答は、控えに書かれない', async () => {
    const { api, fake } = await signedIn();
    const list = fake.hold('GET /works');
    const one = fake.hold('GET /works/bear');
    const reading = Promise.all([api.listWorks(), api.getWork('bear')]);
    await Promise.all([list.arrived, one.arrived]);

    await api.logout();
    list.answer(json({ works: [summary(bear)] }));
    one.answer(json(bear));
    await reading;
    await hasNothing();
  });

  it('ログアウトの後に、遅い応答が届いても控えに書かれない', async () => {
    const { api, connection, fake } = await signedIn();
    const one = fake.hold('GET /works/bear');
    const reading = api.getWork('bear');
    await one.arrived;
    await vi.advanceTimersByTimeAsync(5_000);
    await reading;

    await api.logout();
    const { round } = connection.get();
    one.answer(json(bear));
    await vi.waitFor(() => {
      expect(connection.get().round).toBeGreaterThan(round);
    });
    await hasNothing();
  });
});

describe('サーバーが読ませないとき', () => {
  it.each([
    ['unauthorized', 401],
    ['other_user', 409],
  ])('%s なら控えを全部消し、控えを見せない', async (error, status) => {
    const { api, fake } = await signedIn();
    fake.routes['GET /works/bear'] = failure(error, status);
    await expect(api.getWork('bear')).rejects.toMatchObject({ code: error });
    await hasNothing();
    fake.goOffline();
    await expect(api.getWork('bear')).rejects.toMatchObject({ code: 'no_copy' });
  });

  it('控えを開けず、だれのものか分からないまま 401 を受けたら、次に開く前に消す', async () => {
    const { fake } = await signedIn();
    fake.routes['GET /session'] = failure('unauthorized', 401);
    const device = indexedDB;
    vi.stubGlobal('indexedDB', { open: () => ({}) });
    const starting = (await load()).api.getSession();
    // 開くのをあきらめる時間まで進める
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await starting).toBeNull();

    vi.stubGlobal('indexedDB', device);
    fake.goOffline();
    const { api } = await load();
    await expect(api.getSession()).rejects.toMatchObject({ code: 'offline' });
    await hasNothing();
  });

  it.each([
    ['500', failure('internal_error', 500)],
    ['HTML の 429 (無料枠の超過)', () => new Response('<html>', { status: 429 })],
    ['途中で切れた 200', () => new Response('{"id":', { status: 200 })],
    ['ログインの画面を返す 200', () => new Response('<html>', { status: 200 })],
  ])('%s なら、消さずに控えを見せる', async (_, answer) => {
    const { api, connection, fake } = await signedIn();
    fake.routes['GET /works/bear'] = answer;
    expect(await api.getWork('bear')).toEqual(bear);
    expect(connection.get().copyAt).not.toBeNull();
    expect(await everything()).toContain('work/bear');
  });

  it.each([
    ['形が違う', () => json({ id: 'bear', name: 1 })],
    ['429 too_many_requests', failure('too_many_requests', 429)],
  ])('%s 応答は控えに書かず、控えも壊さない', async (_, answer) => {
    const { api, fake } = await signedIn();
    fake.routes['GET /works/bear'] = answer;
    await expect(api.getWork('bear')).rejects.toThrow();
    fake.goOffline();
    expect(await api.getWork('bear')).toEqual(bear);
  });

  it('5 秒応えなければ控えを見せ、届いたら画面を読み直させて新しくする', async () => {
    const { api, connection, fake } = await signedIn();
    const one = fake.hold('GET /works/bear');
    const reading = api.getWork('bear');
    await one.arrived;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await reading).toEqual(bear);
    expect(connection.get().copyAt).not.toBeNull();

    const { round } = connection.get();
    one.answer(json({ ...bear, name: '新しいくま', version: 2, updatedAt: 2 }));
    await vi.waitFor(() => {
      expect(connection.get().round).toBe(round + 1);
    });
    expect((await api.getWork('bear')).name).toBe('新しいくま');
    expect(connection.get().copyAt).toBeNull();
    expect(fake.sent()).toEqual(['GET /works/bear']);
    await vi.waitFor(async () => {
      expect(await everything()).toContain('新しいくま');
    });
  });
});

describe('別のタブで人が替わった', () => {
  /** 別のタブで、太郎がログインして、自分の作品を残した */
  async function taroTakesOver() {
    const store = createStore();
    const hold = await store.enter(TARO, (await store.epoch()) ?? '');
    if (!hold) throw new Error('控えを使えない');
    const cat = work('cat', { name: '太郎のねこ' });
    await store.saveList(hold, [summary(cat)]);
    await store.saveWork(hold, cat, false);
    return { store, hold };
  }

  it('前の人の画面は、圏外でも、次の人の控えを読まない', async () => {
    const { api, fake } = await signedIn();
    await taroTakesOver();
    fake.goOffline();
    await expect(api.listWorks()).rejects.toMatchObject({ code: 'no_copy' });
    await expect(api.getWork('cat')).rejects.toMatchObject({ code: 'no_copy' });
    await expect(api.listVersions('cat')).rejects.toMatchObject({ code: 'no_copy' });
  });

  it('前の人の遅い応答は、次の人の控えに書かれない', async () => {
    const { api, fake } = await signedIn();
    const list = fake.hold('GET /works');
    const one = fake.hold('GET /works/bear');
    const reading = Promise.all([api.listWorks(), api.getWork('bear')]);
    await Promise.all([list.arrived, one.arrived]);
    const taro = await taroTakesOver();
    list.answer(json({ works: [summary(bear)] }));
    one.answer(json(bear));
    await reading;
    const all = await everything();
    expect(all).not.toContain('くま');
    expect((await taro.store.list(taro.hold))?.value.map(({ id }) => id)).toEqual(['cat']);
  });

  it('前の人の要求が other_user でも、次の人の控えは消さない', async () => {
    const { api, fake } = await signedIn();
    const taro = await taroTakesOver();
    fake.routes['GET /works/bear'] = failure('other_user', 409);
    await expect(api.getWork('bear')).rejects.toMatchObject({ code: 'other_user' });
    expect(fake.calls[0]?.headers).toMatchObject({ 'Amizu-User': 'hana' });
    expect((await taro.store.work(taro.hold, 'cat'))?.value.name).toBe('太郎のねこ');
  });

  it('unauthorized なら、だれのログインも残っていないので、次の人の控えも消す', async () => {
    const { api, fake } = await signedIn();
    await taroTakesOver();
    fake.routes['GET /works/bear'] = failure('unauthorized', 401);
    await expect(api.getWork('bear')).rejects.toMatchObject({ code: 'unauthorized' });
    expect(await everything()).not.toMatch(/太郎|taro/);
  });
});

describe('同じ人が、別のタブでログインし直した', () => {
  async function signInAgain() {
    const store = createStore();
    await store.clear();
    const hold = await store.enter(HANA, (await store.epoch()) ?? '');
    if (!hold) throw new Error('控えを使えない');
    await store.saveList(hold, [summary(bear)]);
    await store.saveWork(hold, bear, false);
    return { store, hold };
  }

  it('前からのタブも、新しい控えを読み書きできる', async () => {
    const { api, fake } = await signedIn();
    await signInAgain();
    fake.routes['GET /works/bear'] = () => json({ ...bear, name: '新しいくま', updatedAt: 2 });
    await api.getWork('bear');
    await vi.waitFor(async () => {
      expect(await everything()).toContain('新しいくま');
    });
    fake.goOffline();
    expect((await api.getWork('bear')).name).toBe('新しいくま');
  });

  it('前からのタブが 401 を受けたら、新しい控えも消す', async () => {
    const { api, fake } = await signedIn();
    await signInAgain();
    fake.routes['GET /works/bear'] = failure('unauthorized', 401);
    await expect(api.getWork('bear')).rejects.toMatchObject({ code: 'unauthorized' });
    await hasNothing();
  });

  it('ログインし直す前に送った要求の 401 では、新しい控えを消さない', async () => {
    const { api, fake } = await signedIn();
    const slow = fake.hold('GET /works/bear');
    const reading = api.getWork('bear');
    await slow.arrived;
    const again = await signInAgain();
    slow.answer(failure('unauthorized', 401)());
    await expect(reading).rejects.toMatchObject({ code: 'unauthorized' });
    expect(await again.store.work(again.hold, 'bear')).not.toBeNull();
  });
});

describe('読み込みと変更が重なったとき', () => {
  const edited = { ...bear, name: '直したくま', version: 2, updatedAt: 2 };
  const saved = () =>
    vi.waitFor(async () => {
      expect(await everything()).toContain('直したくま');
    });

  it('遅い読み込みが直した後に届いても、古い内容に戻らない', async () => {
    const { api, connection, fake } = await signedIn();
    const slow = fake.hold('GET /works/bear');
    const reading = api.getWork('bear');
    await slow.arrived;
    await vi.advanceTimersByTimeAsync(5_000);
    await reading;
    fake.routes['PUT /works/bear'] = () => json(edited);
    await api.updateWork('bear', {} as never);
    await saved();
    const { round } = connection.get();
    slow.answer(json(bear));
    await vi.waitFor(() => {
      expect(connection.get().round).toBe(round + 1);
    });
    fake.routes['GET /works/bear'] = () => json(edited);
    expect((await api.getWork('bear')).name).toBe('直したくま');
    expect(await everything()).toContain('直したくま');
  });

  it('裏の読み込みが直した後に届いたら、残さずに次の回に回す', async () => {
    const { api, fake } = await signedIn();
    const slow = fake.hold('GET /works/bear');
    const reading = api.background.work('bear');
    await slow.arrived;
    fake.routes['PUT /works/bear'] = () => json(edited);
    await api.updateWork('bear', {} as never);
    slow.answer(json(bear));
    await expect(reading).rejects.toMatchObject({ code: 'conflict' });
  });

  it('別のタブが直した後に、直す前の作品を残そうとしても、古い内容に戻らない', async () => {
    const { api } = await signedIn();
    const hold = await api.currentHold();
    if (!hold) throw new Error('控えを使えない');
    await api.store.saveWork(hold, edited, true);
    expect(await createStore().saveWork(hold, bear, false)).toBe(true);
    expect((await api.store.work(hold, 'bear'))?.value.name).toBe('直したくま');
    expect((await api.store.list(hold))?.value[0]?.name).toBe('直したくま');
  });

  it('控えを見せた後に 404 が届いたら、控えから消す', async () => {
    const { api, fake } = await signedIn();
    const slow = fake.hold('GET /works/bear');
    const reading = api.getWork('bear');
    await slow.arrived;
    await vi.advanceTimersByTimeAsync(5_000);
    await reading;
    slow.answer(failure('not_found', 404)());
    await vi.waitFor(async () => {
      expect(await everything()).not.toContain('work/bear');
    });
  });

  it('遅れて届いた一覧を、登録の後には使わない', async () => {
    const { api, connection, fake } = await signedIn();
    const slow = fake.hold('GET /works');
    const reading = api.listWorks();
    await slow.arrived;
    await vi.advanceTimersByTimeAsync(5_000);
    await reading;
    const { round } = connection.get();
    slow.answer(json({ works: [summary(bear)] }));
    await vi.waitFor(() => {
      expect(connection.get().round).toBe(round + 1);
    });
    const cat = work('cat', { updatedAt: 5 });
    fake.routes['POST /works'] = () => json(cat);
    fake.routes['GET /works'] = () => json({ works: [summary(cat), summary(bear)] });
    await api.createWork({} as never);
    expect((await api.listWorks()).map(({ id }) => id)).toEqual(['cat', 'bear']);
  });

  it('固まった要求を待ち続けず、時間がたったら送り直す', async () => {
    const { api, fake } = await signedIn();
    const stuck = fake.hold('GET /works/bear');
    const reading = api.getWork('bear');
    await stuck.arrived;
    await vi.advanceTimersByTimeAsync(30_000);
    await reading;
    fake.routes['GET /works/bear'] = () => json(edited);
    expect((await api.getWork('bear')).name).toBe('直したくま');
  });

  it('いつも遅い回線でも、2 つ読む画面の読み直しは止まる', async () => {
    const { api, connection, fake } = await signedIn();
    const { subscribeConnection } = await import('../src/offline/connection.ts');
    const slowly = (content: unknown) => () =>
      new Promise<Response>((resolve) => {
        setTimeout(() => {
          resolve(json(content));
        }, 6_000);
      });
    fake.routes['GET /works/bear'] = slowly(bear);
    fake.routes['GET /works'] = slowly({ works: [summary(bear)] });
    const show = () => void Promise.all([api.getWork('bear'), api.listWorks()]);
    let { round } = connection.get();
    const stop = subscribeConnection(() => {
      if (connection.get().round === round) return;
      ({ round } = connection.get());
      show();
    });
    show();
    for (let second = 0; second < 60; second += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      await everything();
    }
    stop();
    expect(fake.sent().toSorted()).toEqual(['GET /works', 'GET /works/bear']);
    expect(connection.get().copyAt).toBeNull();
  });
});
