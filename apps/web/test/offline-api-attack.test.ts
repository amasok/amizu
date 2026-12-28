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

  it.each([
    ['unauthorized', 401],
    ['other_user', 409],
  ])('前の人の要求が %s でも、次の人の控えは消さない', async (error, status) => {
    const { api, fake } = await signedIn();
    const taro = await taroTakesOver();
    fake.routes['GET /works/bear'] = failure(error, status);
    await expect(api.getWork('bear')).rejects.toMatchObject({ code: error });
    expect(fake.calls[0]?.headers).toMatchObject({ 'Amizu-User': 'hana' });
    expect((await taro.store.work(taro.hold, 'cat'))?.value.name).toBe('太郎のねこ');
  });
});
