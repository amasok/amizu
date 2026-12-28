// 自前の圧縮の境目と、3D の絵の URL と restore_version を、壊しにいく
import type { Work } from '@amizu/contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { deflateRows } from '../../../packages/pattern/src/picture/deflate.ts';
import { Agent, bear } from './support/agent.ts';
import { call, type Connected, connect, tokenOf } from './support/mcp.ts';
import { outcome, type Person, Server } from './support/server.ts';

const A = 'a@example.com';

interface Result {
  saved?: boolean;
  isError?: boolean;
  picture?: string | null;
  pictureNote?: string;
  version?: { number: number };
  latest?: number;
}

/** 縮めた物を、実行環境の展開で戻す。壊れていれば (Adler-32 も) 投げる */
const inflate = async (bytes: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(
    await new Response(
      new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')),
    ).arrayBuffer(),
  );
const sameAfter = async (rows: Uint8Array, stride: number) => {
  const back = await inflate(deflateRows(rows, stride));
  // 大きい配列の toEqual は遅いので、違う所だけを見る
  return back.length === rows.length && back.every((value, i) => value === rows[i]);
};

let seed = 11;
const random = (most: number) => {
  seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
  return Math.floor((seed / 2 ** 32) * most);
};

describe('圧縮の境目', () => {
  it('同じ値が 1〜600 個続いて終わる並びを戻せる (長さ 3・258 の前後)', async () => {
    const broken: number[] = [];
    for (let length = 1; length <= 600; length += 1) {
      // 144 からは 9 ビットの符号になる
      const rows = Uint8Array.from([7, ...new Array<number>(length).fill(200), 9]);
      if (!(await sameAfter(rows, rows.length))) broken.push(length);
    }
    expect(broken).toEqual([]);
  });

  it('距離の番号の境目になる行の長さでも、真上と同じ続きを戻せる', async () => {
    // 番号ごとの、いちばん短い距離 (RFC 1951 の 3.2.5) と、その前後
    const starts = Array.from({ length: 30 }, (_, code) =>
      code < 4 ? code + 1 : (2 + (code % 2)) * 2 ** ((code >> 1) - 1) + 1,
    );
    const strides = new Set(starts.flatMap((d) => [d - 1, d, d + 1]).concat(32_768));
    const broken: number[] = [];
    for (const stride of strides) {
      if (stride < 2 || stride > 32_768) continue;
      const line = Uint8Array.from({ length: stride }, () => random(256));
      const rows = new Uint8Array(stride * 3);
      for (let y = 0; y < 3; y += 1) rows.set(line, y * stride);
      if (!(await sameAfter(rows, stride))) broken.push(stride);
      // 縮んでいれば、真上の続きを使っている
      if (stride > 64) expect(deflateRows(rows, stride).length).toBeLessThan(stride * 2);
    }
    expect(broken).toEqual([]);
  });

  it('縮まない並びと、和が大きくなる長い並びを戻せる', async () => {
    expect(await sameAfter(new Uint8Array(), 4)).toBe(true);
    for (const length of [1, 5_551, 5_552, 5_553, 200_000]) {
      const noise = Uint8Array.from({ length }, () => 144 + random(112));
      expect(await sameAfter(noise, 481)).toBe(true);
      expect(await sameAfter(new Uint8Array(length).fill(255), 481)).toBe(true);
    }
  });
});

let server: Server;
let a: Person;
let work: Work;
let secret: string;
let client: Connected;

beforeEach(async () => {
  server = new Server({ PHOTO_URL_KEY: 'example-key-for-tests-0123456789abcdef' });
  a = server.person(A);
  work = await a.create();
  await new Agent(server, A).save(work, 0);
  secret = (await tokenOf(server, A, 'write')).secret;
  client = await connect(server, secret);
});

const edit = async (
  base: number,
  changes: object[],
  { from = client, workId = work.id, dryRun = false } = {},
) =>
  (await call(from, 'edit_pattern', {
    workId,
    base,
    reason: '直した',
    changes,
    dryRun,
  })) as Result;
const get = async (from = client, workId = work.id) =>
  (await call(from, 'get_pattern', { workId })) as Result;
const restore = { action: 'restore_version', version: 1 };
const removeEar = { action: 'remove_part', id: 'ear' };

describe('絵の URL', () => {
  it('個数の上限の中で重なりすぎる編み図は、URL を開くと 413 (500 にしない)', async () => {
    const [head] = bear.parts;
    const eye = bear.accessories?.[0];
    const placements = Array.from({ length: 33 }, (_, i) => ({ to: 'head', round: 9, angle: i }));
    // 付属品は 99 個で個数の上限の中だが、大きいので塗る広さの上限を超える
    const accessories = [1, 2, 3].map((i) => ({
      ...eye,
      id: `eye${String(i)}`,
      sizeMm: 900,
      placements,
    }));
    const pattern = { ...bear, parts: [{ ...head, placements: [] }], accessories };
    const written = await edit(1, [{ action: 'set_pattern', pattern }]);
    expect(written.saved).toBe(true);
    const { pathname, search } = new URL(written.picture ?? '');
    const response = await server.fetch(`${pathname}${search}`);
    expect(await outcome(response)).toEqual([413, 'payload_too_large']);
  });
});

describe('restore_version', () => {
  it('SDK を通す経路と通さない経路で、同じ結果を返す', async () => {
    const other = await a.create();
    await new Agent(server, A).save(other, 0);
    const legacy = await connect(server, secret, 'legacy');
    const run = async (from: Connected, workId: string) => {
      const results = [
        await edit(1, [removeEar], { from, workId }),
        await edit(2, [restore], { from, workId, dryRun: true }),
        await edit(2, [restore], { from, workId }),
        await edit(3, [{ ...restore, version: 9 }], { from, workId }),
        await edit(3, [removeEar, restore], { from, workId }),
        await get(from, workId),
      ];
      // 作品の ID と署名のほかは、同じになる
      return JSON.stringify(results)
        .replaceAll(workId, 'work')
        .replaceAll(/signature=[0-9a-f]+/g, 'signature=x');
    };
    expect(await run(legacy, other.id)).toBe(await run(client, work.id));
  });

  it('同時に戻しても、版は 1 つだけ増える', async () => {
    await edit(1, [removeEar]);
    const results = await Promise.all([edit(2, [restore]), edit(2, [restore])]);
    expect(results.filter(({ saved }) => saved === true)).toHaveLength(1);
    expect(results.filter(({ isError }) => isError === true)).toHaveLength(1);
    expect((await get()).latest).toBe(3);
  });

  it('古い base・dryRun・いまと同じ内容・範囲の外の番号では、版を増やさない', async () => {
    await edit(1, [removeEar]);
    expect(await edit(1, [restore])).toMatchObject({ isError: true });
    expect((await edit(2, [restore], { dryRun: true })).saved).toBe(false);
    expect(await edit(2, [{ ...restore, version: 2 }])).toMatchObject({ isError: true });
    for (const version of [0, -1, 1.5, 1_000_000]) {
      await expect(edit(2, [{ ...restore, version }]).then(({ isError }) => isError)).resolves.toBe(
        true,
      );
    }
    expect((await get()).latest).toBe(2);
  });

  it('見るだけのトークンでは戻せない', async () => {
    await edit(1, [removeEar]);
    const reader = await connect(server, (await tokenOf(server, A, 'read', '見る')).secret);
    const refused = await edit(2, [restore], { from: reader }).then(
      ({ isError }) => isError,
      () => true,
    );
    expect(refused).toBe(true);
    expect((await get()).latest).toBe(2);
  });
});
