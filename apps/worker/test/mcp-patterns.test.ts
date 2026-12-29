// エージェントが MCP で編み図を読み書きするところ。本物のクライアントで通す
import { VERSION_LIMITS, versionListSchema, type Work, workSchema } from '@amizu/contract';
import { PATTERN_LIMITS, parsePattern, type PatternIssue } from '@amizu/pattern';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EXAMPLE, PATTERN_GUIDE } from '../src/mcp/guide.ts';
import { EDIT_BYTES } from '../src/mcp/pattern-tools.ts';
import type { summarize } from '../src/mcp/summary.ts';
import { bear } from './support/agent.ts';
import { gated } from './support/gated.ts';
import { call, type Connected, connect, MISSING, tokenOf } from './support/mcp.ts';
import { metered } from './support/metered.ts';
import { count, type Person, Server } from './support/server.ts';

const A = 'a@example.com';
const B = 'b@example.com';
const WRITERS = ['edit_pattern', 'set_status'];

type Calculated = ReturnType<typeof summarize>;
interface Edited {
  saved: boolean;
  version?: { number: number };
  calculated: Calculated;
  warnings: string[];
}
interface Read {
  status: string;
  latest: number;
  version: { number: number; agentName: string | null };
  note?: string;
  pattern: typeof bear;
  calculated: Calculated;
}
interface Failure {
  isError: true;
  first: { type: 'text'; text: string };
}

let server: Server;
let a: Person;
let work: Work;
let client: Connected;

beforeEach(async () => {
  server = new Server();
  a = server.person(A);
  work = await a.create();
  client = await connect(server, (await tokenOf(server, A, 'write', '編む係')).secret);
});

const SET_BEAR = [{ action: 'set_pattern', pattern: bear }];
const edit = (base: number, changes: unknown, more: object = {}, from = client) =>
  call(from, 'edit_pattern', { workId: work.id, base, reason: '直した', changes, ...more });
const get = async (args: object = {}) =>
  (await call(client, 'get_pattern', { workId: work.id, ...args })) as Read;
const textOf = (result: unknown) => {
  const { isError, first } = result as Failure;
  expect(isError).toBe(true);
  return first.text;
};
const errorOf = (result: unknown) =>
  JSON.parse(textOf(result)) as { error: string; message?: string; issues?: PatternIssue[] };
const current = async () => workSchema.parse(await (await a.send('GET', `/${work.id}`)).json());
const versions = async () =>
  versionListSchema.parse(await (await a.send('GET', `/${work.id}/versions`)).json()).versions;
const sc = (n: number) => ({ yarn: 'A', ops: [{ st: 'sc', n }] });

describe('許可', () => {
  it('read のトークンには、書くツールを一覧にも出さず、呼んでも断る', async () => {
    const reader = await connect(server, (await tokenOf(server, A)).secret);
    const names = async (from: Connected) => (await from.listTools()).tools.map(({ name }) => name);
    const readable = ['list_works', 'get_work', 'get_photo', 'get_pattern', 'generate_rounds'];
    expect(await names(reader)).toEqual(readable);
    expect(await names(client)).toEqual([...readable, ...WRITERS]);
    expect(reader.getInstructions()).toContain('見るだけ');

    await expect(edit(0, SET_BEAR, {}, reader)).rejects.toThrow('not found');
    await expect(
      call(reader, 'set_status', { workId: work.id, status: 'reviewing' }),
    ).rejects.toThrow('not found');
    expect(await count('pattern_versions')).toBe(0);
    // 読むことはできる
    await edit(0, SET_BEAR);
    expect(await call(reader, 'get_pattern', { workId: work.id })).toMatchObject({ latest: 1 });
  });

  it('許可は要求のたびに確かめる。つないだ後に read に変わるか、止めると、書けない', async () => {
    await edit(0, SET_BEAR);
    await env.DB.prepare(`UPDATE tokens SET scope = 'read'`).run();
    await expect(edit(1, [{ action: 'remove_accessory', id: 'eye' }])).rejects.toThrow();
    await env.DB.prepare('DELETE FROM tokens').run();
    await expect(edit(1, [{ action: 'remove_accessory', id: 'eye' }])).rejects.toThrow();
    expect(await count('pattern_versions')).toBe(1);
  });

  it('見えない作品は、ない作品と同じ。「全員」の作品には書ける', async () => {
    await edit(0, SET_BEAR);
    const other = await connect(server, (await tokenOf(server, B, 'write')).secret);
    for (const workId of [work.id, crypto.randomUUID()]) {
      expect(await call(other, 'get_pattern', { workId })).toEqual(MISSING);
      expect(await call(other, 'get_pattern', { workId, version: 1 })).toEqual(MISSING);
      expect(await call(other, 'set_status', { workId, status: 'reviewing' })).toEqual(MISSING);
      for (const dryRun of [true, false]) {
        expect(await edit(1, SET_BEAR, { workId, dryRun }, other)).toEqual(MISSING);
      }
    }
    await a.share(work);
    const eye = [{ action: 'remove_accessory', id: 'eye' }];
    expect(await edit(1, eye, {}, other)).toMatchObject({ saved: true });
    expect((await versions()).map(({ agentName }) => agentName)).toEqual(['ためし用', '編む係']);
  });

  it('トークンを消した後も、版と、書いたトークンの名前が読める', async () => {
    await edit(0, SET_BEAR, { reason: '写真から作った' });
    await env.DB.prepare('DELETE FROM tokens').run();
    expect(await versions()).toMatchObject([
      { number: 1, by: 'agent', agentName: '編む係', reason: '写真から作った' },
    ]);
  });
});

it('くまを、何もない所から、標準の段 → 試し計算 → 保存 → 一部の直し → 読むまで通す', async () => {
  expect(textOf(await call(client, 'get_pattern', { workId: work.id }))).toContain('base: 0');
  const gauge = { stitchMm: 5, roundMm: 5 };
  const rounds = async (args: object) =>
    (await call(client, 'generate_rounds', { gauge, ...args })) as {
      part: object;
      stitches: number[];
      size: { diameter: number };
      difference: { diameter: number; height: number };
    };
  const head = await rounds({ shape: 'sphere', diameter: 57 });
  expect(head.stitches[0]).toBe(6);
  expect(Math.abs(head.difference.diameter)).toBeLessThan(3);
  expect(head.size.diameter).toBeCloseTo(57 + head.difference.diameter, 1);
  const body = await rounds({ shape: 'ellipsoid', diameter: 48, height: 55 });
  const pattern = {
    schemaVersion: 1,
    gauge,
    yarns: [{ id: 'A', name: '茶', color: '#8a5a3c' }],
    parts: [
      {
        id: 'head',
        name: '頭',
        ...head.part,
        placements: [{ to: 'body', round: body.stitches.length, angle: 0 }],
      },
      { id: 'body', name: '胴', ...body.part },
    ],
  };
  const changes = [
    { action: 'set_pattern', pattern },
    {
      action: 'add_accessory',
      value: {
        id: 'eye',
        kind: 'safety-eye',
        name: 'さし目',
        placements: [{ to: 'head', round: 9, angle: 22 }],
      },
    },
  ];
  const tried = (await edit(0, changes, { dryRun: true })) as Edited;
  expect(tried).toMatchObject({ saved: false, warnings: [] });
  expect(tried.calculated.parts[0]).toMatchObject({ id: 'head', stitches: head.stitches });
  expect(tried.calculated.size?.height).toBeGreaterThan(80);
  expect(await current()).toEqual(work);

  const written = (await edit(0, changes)) as Edited;
  expect(written).toMatchObject({ saved: true, version: { number: 1 } });
  expect(written.calculated).toEqual(tried.calculated);
  expect(await current()).toMatchObject({ status: 'reviewing', latestVersion: { number: 1 } });

  // 1 段目の後に 1 段足し、目を付け直す
  const fixed = (await edit(1, [
    { action: 'insert_rounds', part: 'head', after: 1, rounds: [sc(6)] },
    { action: 'update_part', part: 'head', set: { stuffing: 'light' } },
  ])) as Edited;
  expect(fixed.version?.number).toBe(2);
  expect(fixed.warnings).toHaveLength(1);
  expect(fixed.warnings[0]).toContain('eye');

  const read = await get();
  expect(read).toMatchObject({
    status: 'reviewing',
    latest: 2,
    version: { number: 2, by: 'agent', agentName: '編む係', reason: '直した' },
  });
  expect(read.calculated.parts[0]?.stitches).toEqual([6, ...head.stitches]);
  expect(read.pattern.parts[0]).toMatchObject({ id: 'head', name: '頭', stuffing: 'light' });
  expect(parsePattern(read.pattern).ok).toBe(true);
  expect(await get({ version: 1 })).toMatchObject({ latest: 2, version: { number: 1 } });
  const ear = await call(client, 'get_pattern', { workId: work.id, part: 'body' });
  expect(ear).toMatchObject({
    part: { id: 'body', rounds: (body.part as { rounds: unknown[] }).rounds },
    calculated: { id: 'body', pieces: 1, stitches: body.stitches },
  });
  expect(ear).not.toHaveProperty('pattern');
  expect(textOf(await get({ version: 3 }))).toContain('1〜2');
  expect(textOf(await get({ part: 'nose' }))).toContain('head / body');
});

describe('変更', () => {
  beforeEach(async () => {
    await edit(0, SET_BEAR);
  });
  const partOf = async (id: string) => (await get()).pattern.parts.find((part) => part.id === id);

  it('糸・部品・付属品・ゲージを、足す・置き換える・消す', async () => {
    const eye = { ...bear.accessories?.[0], sizeMm: 10 };
    const tail = {
      ...EXAMPLE.parts[1],
      id: 'tail',
      placements: [{ to: 'body', round: 3, angle: 180 }],
    };
    const muzzle = { ...bear.parts[5], name: '鼻先', placements: bear.parts[5]?.placements };
    expect(
      await edit(1, [
        { action: 'set_gauge', gauge: { stitchMm: 4, roundMm: 4.5 } },
        { action: 'add_yarn', value: { id: 'C', name: '白', color: '#ffffff' } },
        { action: 'replace_yarn', value: { id: 'A', name: 'こげ茶', color: '#442200' } },
        { action: 'add_part', value: tail },
        { action: 'replace_part', value: muzzle },
        { action: 'replace_accessory', value: eye },
        { action: 'remove_accessory', id: 'nose' },
        { action: 'remove_yarn', id: 'C' },
        { action: 'remove_part', id: 'ear' },
      ]),
    ).toMatchObject({ saved: true, version: { number: 2 } });
    const { pattern } = await get();
    expect(pattern.gauge).toEqual({ stitchMm: 4, roundMm: 4.5 });
    expect(pattern.yarns.map(({ id, name }) => [id, name])).toEqual([
      ['A', 'こげ茶'],
      ['B', 'ベージュ'],
    ]);
    expect(pattern.parts.map(({ id }) => id)).toEqual([
      ...['head', 'body', 'arm', 'leg', 'muzzle', 'tail'],
    ]);
    expect(pattern.parts[4]?.name).toBe('鼻先');
    expect(pattern.accessories).toMatchObject([{ id: 'eye', sizeMm: 10 }]);
    // 前の版は変わらない
    expect((await get({ version: 1 })).pattern.accessories).toHaveLength(2);
  });

  it('土台の上下と、付ける端を書ける。付属品には書けない', async () => {
    const ear = { to: 'head', round: 3, angle: 40, attach: 'start' };
    expect(
      await edit(1, [
        { action: 'update_part', part: 'body', set: { top: 'start' } },
        { action: 'update_part', part: 'ear', set: { placements: [ear] } },
      ]),
    ).toMatchObject({ saved: true });
    expect(await partOf('body')).toMatchObject({ top: 'start' });
    expect((await partOf('ear'))?.placements).toMatchObject([ear]);
    const eye = { ...bear.accessories?.[0], placements: [ear] };
    const { issues } = errorOf(await edit(2, [{ action: 'replace_accessory', value: eye }]));
    expect(issues?.map(({ code }) => code)).toEqual(['unknown_key']);
  });

  it('段を、置き換える・差し込む・消す。番号は、前の変更を当てた後のもの', async () => {
    await edit(1, [
      { action: 'remove_rounds', part: 'arm', from: 8, to: 9 },
      { action: 'insert_rounds', part: 'arm', after: 7, rounds: [sc(8), sc(8), sc(8)] },
      {
        action: 'replace_rounds',
        ...{ part: 'arm', from: 10, to: 10 },
        rounds: [{ yarn: 'B', ops: [{ repeat: 4, ops: [{ st: 'dec' }] }] }],
      },
    ]);
    const arm = await partOf('arm');
    expect(arm?.rounds).toHaveLength(10);
    expect(arm?.rounds.at(-1)?.yarn).toBe('B');
    expect((await get()).calculated.parts[2]).toMatchObject({
      pieces: 2,
      stitches: [6, 8, 8, 8, 8, 8, 8, 8, 8, 4],
    });
  });

  it('当てられない変更は、番号と、あるものを付けて断り、何も書かない', async () => {
    const cases: [object, string][] = [
      [{ action: 'replace_rounds', part: 'hed', from: 1, to: 1, rounds: [sc(6)] }, 'head / body'],
      [{ action: 'replace_rounds', part: 'leg', from: 2, to: 7, rounds: [sc(6)] }, '6 段まで'],
      [{ action: 'remove_rounds', part: 'leg', from: 3, to: 2 }, '小さい順'],
      [{ action: 'insert_rounds', part: 'leg', after: 7, rounds: [sc(6)] }, '0〜6'],
      [{ action: 'add_part', value: bear.parts[0] }, 'もうあります'],
      [{ action: 'add_part', value: { name: 'x' } }, 'value の id'],
      [{ action: 'replace_yarn', value: { id: 'Z', name: 'x', color: '#000000' } }, 'A / B'],
      [{ action: 'remove_accessory', id: 'ring' }, 'あるのは nose です'],
      [{ action: 'update_part', part: 'leg', set: { id: 'foot' } }, 'id を変えられません'],
      [{ action: 'update_part', part: 'leg', set: { rounds: [] } }, 'rounds を変えられません'],
      [SET_BEAR[0] ?? {}, '先頭'],
    ];
    for (const [change, text] of cases) {
      const { error, message } = errorOf(
        await edit(1, [{ action: 'remove_accessory', id: 'eye' }, change]),
      );
      expect(error).toBe('invalid_change');
      expect(message).toContain('changes[1]');
      expect(message).toContain(text);
    }
    // set_pattern の中身が壊れていても、次の変更で例外にならない
    for (const pattern of [{}, { parts: 'x' }, { parts: [null, { id: 'p', rounds: 1 }] }]) {
      const next = { action: 'remove_rounds', part: 'p', from: 1, to: 1 };
      const result = await edit(1, [{ action: 'set_pattern', pattern }, next]);
      expect(errorOf(result).error).toBe('invalid_change');
    }
    expect(await count('pattern_versions')).toBe(1);
  });

  it('壊れた編み図は、部品・段・期待・実際を付けて断る', async () => {
    const before = await count('pattern_versions');
    const wrong = await edit(1, [
      { action: 'replace_rounds', part: 'head', from: 7, to: 7, rounds: [sc(35)] },
    ]);
    const { error, issues } = errorOf(wrong);
    expect(error).toBe('invalid_pattern');
    expect(
      issues?.map(({ part, round, expected, actual }) => [part, round, expected, actual]),
    ).toEqual([
      ['head', 7, 36, 35],
      ['head', 8, 35, 36],
    ]);
    expect(issues?.[0]?.message).toContain('部品 head の 7 段目');
    for (const change of [
      // 付けている相手がなくなる
      { action: 'remove_part', id: 'body' },
      { action: 'update_part', part: 'leg', set: { color: 'x' } },
      { action: 'set_gauge', gauge: { stitchMm: 0, roundMm: 5 } },
      { action: 'remove_yarn', id: 'B' },
    ]) {
      expect(errorOf(await edit(1, [change])).error).toBe('invalid_pattern');
    }
    for (const url of [
      'javascript:alert(1)',
      'http://shop.example/',
      'https://a:b@shop.example/',
    ]) {
      const value = { ...bear.accessories?.[0], url };
      const { issues } = errorOf(await edit(1, [{ action: 'replace_accessory', value }]));
      expect(issues?.[0]?.path).toEqual(['accessories', 0, 'url']);
      expect(JSON.stringify(issues)).not.toContain(url);
    }
    expect(await count('pattern_versions')).toBe(before);
  });

  it('形の違う引数は断る', async () => {
    for (const args of [
      { reason: '' },
      { reason: ' \u3000' },
      { reason: undefined },
      { reason: 'a\nb' },
      { reason: 'あ'.repeat(VERSION_LIMITS.reason + 1) },
      { base: -1 },
      { base: undefined },
      { base: '1' },
      { dryRun: 'true' },
      // 書き間違えた試し計算を、本当に保存しない
      { dry_run: true },
      { changes: [] },
      { changes: [{ action: 'confirm' }] },
      { changes: [{ action: 'remove_part', id: 'ear', extra: 1 }] },
      { changes: [{ action: 'remove_part', id: '../x' }] },
      { changes: Array.from({ length: 51 }, () => ({ action: 'remove_part', id: 'ear' })) },
      { workId: "x' OR 1=1" },
    ]) {
      textOf(await edit(1, [{ action: 'remove_part', id: 'ear' }], args));
    }
    expect(await count('pattern_versions')).toBe(1);
  });

  it('元の版が違えば、いまの番号を付けて断る。同じ内容なら版を増やさない', async () => {
    const change = [{ action: 'remove_accessory', id: 'eye' }];
    for (const [base, dryRun] of [
      [0, false],
      [2, false],
      [0, true],
    ] as const) {
      expect(textOf(await edit(base, change, { dryRun }))).toContain('いまの版は 1 です');
    }
    expect(textOf(await edit(1, SET_BEAR))).toContain('同じ内容');
    expect(await count('pattern_versions')).toBe(1);
  });

  it('同時に書いても、片方だけが通り、もう片方には新しい番号を返す', async () => {
    const { DB, reached, open } = gated(env.DB, /INSERT INTO pattern_versions/);
    server.env.DB = DB;
    const late = edit(1, [{ action: 'remove_accessory', id: 'eye' }]);
    await reached;
    server.env.DB = env.DB;
    expect(await edit(1, [{ action: 'remove_accessory', id: 'nose' }])).toMatchObject({
      saved: true,
    });
    open();
    expect(textOf(await late)).toContain('いまの版は 2 です');
    expect((await get()).pattern.accessories).toMatchObject([{ id: 'eye' }]);
  });
});

it('初めての版は set_pattern から書く', async () => {
  const add = [{ action: 'add_part', value: EXAMPLE.parts[0] }];
  expect(errorOf(await edit(0, add)).message).toContain('set_pattern');
  expect(textOf(await edit(1, SET_BEAR))).toContain('いまの版は 0 です');
  expect(await count('pattern_versions')).toBe(0);
});

it('dryRun は、通っても断っても、D1 に何も書かない', async () => {
  await edit(0, SET_BEAR);
  const { DB, written } = metered(env.DB);
  server.env.DB = DB;
  const before = await current();
  server.time += 1000;
  const dryRun = { dryRun: true };
  const change = [{ action: 'remove_accessory', id: 'eye' }];
  expect(await edit(1, change, dryRun)).toMatchObject({ saved: false });
  textOf(await edit(1, [{ action: 'remove_part', id: 'body' }], dryRun));
  textOf(await edit(0, change, dryRun));
  await get();
  await call(client, 'set_status', { workId: work.id, status: 'reviewing' });
  expect(written()).toBe(0);
  expect(await current()).toEqual(before);
});

describe('状態', () => {
  const setStatus = (status: string) => call(client, 'set_status', { workId: work.id, status });

  it('編み図のない作品は断り、版を書くと「確認中」になる', async () => {
    expect(textOf(await setStatus('reviewing'))).toContain('まだ編み図がありません');
    expect((await current()).status).toBe('waiting');
    await edit(0, SET_BEAR);
    expect(await setStatus('reviewing')).toEqual({ status: 'reviewing' });
  });

  it('確定することも、「編み図案待ち」に戻すことも、確定を外すこともできない', async () => {
    await edit(0, SET_BEAR);
    for (const status of ['confirmed', 'waiting', '']) textOf(await setStatus(status));
    expect((await current()).status).toBe('reviewing');
    expect((await a.send('PUT', `/${work.id}/confirmation`, { number: 1 })).status).toBe(200);
    expect(textOf(await setStatus('reviewing'))).toContain('確定した作品');
    expect((await current()).status).toBe('confirmed');
    // 新しい版を書けば「確認中」に戻り、確定した印は残る
    await edit(1, [{ action: 'remove_accessory', id: 'eye' }]);
    expect((await current()).status).toBe('reviewing');
    expect((await versions()).map(({ confirmedAt }) => confirmedAt !== null)).toEqual([
      false,
      true,
    ]);
  });
});

describe('上限', () => {
  it('1 時間の版の数と、1 日の行の枠を超えると、わけを返して断る', async () => {
    await edit(0, SET_BEAR);
    const swap = (base: number) =>
      edit(base, [{ action: 'update_part', part: 'leg', set: { name: `足 ${String(base)}` } }]);
    for (let base = 1; base < VERSION_LIMITS.perHour; base += 1) {
      expect(await swap(base)).toMatchObject({ saved: true });
    }
    expect(textOf(await swap(VERSION_LIMITS.perHour))).toContain('1 時間に');
    server.time += 60 * 60 * 1000;
    expect(await swap(VERSION_LIMITS.perHour)).toMatchObject({ saved: true });
  });

  it('エージェントが使えるのは 1 日の行の 4 分の 3 まで。残りで人が登録できる', async () => {
    // 作品の登録で 2 行、版で 4 行
    server.env.DAILY_ROW_LIMIT = '12';
    await edit(0, SET_BEAR);
    const change = [{ action: 'remove_accessory', id: 'eye' }];
    expect(textOf(await edit(1, change))).toContain('使い切りました');
    expect(await count('pattern_versions')).toBe(1);
    await a.create();
    expect(await count('works')).toBe(2);
  });

  it('大きすぎる編み図は断る。大きい編み図は、段を省いて部品ごとに返す', async () => {
    const part = (id: string) => ({
      ...{ id, name: id, start: { type: 'ring' }, mode: 'spiral', stuffing: 'firm' },
      rounds: Array.from({ length: PATTERN_LIMITS.rounds }, () => ({
        yarn: 'A',
        ops: [
          { st: 'sc', n: 15 },
          { st: 'sc', n: 15 },
        ],
      })),
    });
    const pattern = { ...EXAMPLE, parts: [part('p1'), part('p2')], accessories: [] };
    const written = (await edit(0, [{ action: 'set_pattern', pattern }])) as Edited;
    expect(written).toMatchObject({ saved: true, calculated: { size: null } });
    const { error, issues } = errorOf(await edit(1, [{ action: 'add_part', value: part('p3') }]));
    expect([error, issues?.[0]?.code, issues?.[0]?.expected]).toEqual([
      ...['invalid_pattern', 'too_large'],
      EDIT_BYTES,
    ]);

    const read = await get();
    expect(read.note).toContain('part を指定');
    expect(read.pattern.parts[1]).toMatchObject({ id: 'p2', roundCount: PATTERN_LIMITS.rounds });
    expect(read.pattern.parts[1]).not.toHaveProperty('rounds');
    expect(read.calculated.note).toBeTruthy();
    // 指定した部品の寸法は、必ず計算する
    for (const id of ['p1', 'p2']) {
      const one = (await get({ part: id })) as unknown as {
        part: { rounds: unknown[] };
        calculated: { size: object | null };
      };
      expect(one.part.rounds).toHaveLength(PATTERN_LIMITS.rounds);
      expect(one.calculated.size).not.toBeNull();
    }
    // 直した部品の寸法を先に計算する
    const fixed = (await edit(1, [
      { action: 'remove_rounds', part: 'p2', from: 200, to: 200 },
    ])) as Edited;
    expect(fixed.calculated.parts.map(({ size }) => size === null)).toEqual([true, false]);
  });
});

it('垂れる部品が多い作品は、全体の寸法を計算しない', async () => {
  const withArms = (count: number) => ({
    ...bear,
    accessories: [],
    parts: bear.parts
      .filter(({ id }) => ['body', 'arm'].includes(id))
      .map((part) =>
        part.id === 'body'
          ? part
          : {
              ...part,
              placements: Array.from({ length: count }, (_, i) => ({
                ...{ to: 'body', round: 11, angle: i * 10 },
              })),
            },
      ),
  });
  const sizeOf = async (count: number) => {
    const changes = [{ action: 'set_pattern', pattern: withArms(count) }];
    return ((await edit(0, changes, { dryRun: true })) as Edited).calculated;
  };
  expect((await sizeOf(8)).size).not.toBeNull();
  const many = await sizeOf(9);
  expect(many.size).toBeNull();
  expect(many.parts.every(({ size }) => size !== null)).toBe(true);
});

describe('標準の段', () => {
  it('作れない形は、直す欄を付けて断る', async () => {
    const gauge = { stitchMm: 5, roundMm: 5 };
    const failure = async (args: object) =>
      textOf(await call(client, 'generate_rounds', { gauge, ...args }));
    expect(await failure({ shape: 'cylinder', diameter: 50 })).toContain('"field":"height"');
    expect(await failure({ shape: 'sphere', diameter: 900 })).toContain('too_many_rounds');
    expect(await failure({ shape: 'sphere', diameter: 3 })).toContain('too_small');
    for (const args of [
      { shape: 'cube', diameter: 50 },
      { shape: 'sphere', diameter: 0 },
      { shape: 'sphere', diameter: 1e9 },
      { shape: 'sphere', diameter: 50, gauge: { stitchMm: 0, roundMm: 5 } },
    ]) {
      await failure(args);
    }
    expect(await count('pattern_versions')).toBe(0);
  });
});

it('説明にある見本は、そのまま書ける', async () => {
  const { tools } = await client.listTools();
  const description = tools.find(({ name }) => name === 'edit_pattern')?.description ?? '';
  expect(description).toContain(PATTERN_GUIDE);
  expect(description).toContain(JSON.stringify(EXAMPLE));
  expect(await edit(0, [{ action: 'set_pattern', pattern: EXAMPLE }])).toMatchObject({
    saved: true,
  });
});

it('失敗しても、入力・名前・トークンを、応答にもログにも出さない', async () => {
  const logs = (['error', 'warn', 'log', 'info', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  );
  const marker = 'example-input-marker';
  await edit(0, SET_BEAR);
  const results = [
    await edit(1, [{ action: marker }]),
    await edit(1, [{ action: 'remove_part', id: 'ear', [marker]: 1 }]),
    await edit(1, [{ action: 'remove_part', id: 'ear' }], { [marker]: 1 }),
    await get({ [marker]: 1 }),
    await edit(1, [{ action: 'remove_part', id: `${marker} x` }]),
    await edit(1, [{ action: 'update_part', part: 'leg', set: { name: 1, note: marker } }]),
    await edit(1, [{ action: 'update_part', part: 'leg', set: { mode: marker } }]),
    await edit(1, [{ action: 'add_part', value: { id: `${marker} x` } }]),
    await get({ part: marker }),
  ];
  await env.DB.prepare('DROP TABLE pattern_storage').run();
  results.push(await edit(1, [{ action: 'update_part', part: 'leg', set: { name: marker } }]));
  for (const result of results) expect(textOf(result)).not.toContain(marker);
  expect(logs.flatMap(({ mock }) => mock.calls)).toEqual([['mcp_tool_failed']]);
});

it('段の数が変わっても、付ける段を同じ書き込みで直したものは、警告に出さない', async () => {
  await edit(0, SET_BEAR);
  const insert = { action: 'insert_rounds', part: 'head', after: 1, rounds: [sc(6)] };
  const tried = async (...changes: object[]) =>
    ((await edit(1, [insert, ...changes], { dryRun: true })) as Edited).warnings;
  const [before] = await tried();
  for (const id of ['eye', 'ear']) expect(before).toContain(id);

  const moved = (
    item: { placements?: readonly object[] | undefined } | undefined,
    by: (i: number) => number,
  ) => ({
    ...item,
    placements: item?.placements?.map((one, i) => ({
      ...one,
      round: (one as { round: number }).round + by(i),
    })),
  });
  const eye = bear.accessories?.find(({ id }) => id === 'eye');
  const ear = bear.parts.find(({ id }) => id === 'ear');
  const fixEye = { action: 'replace_accessory', value: moved(eye, () => 1) };
  const fixEar = { action: 'replace_part', value: moved(ear, () => 1) };
  expect((await tried(fixEye))[0]).not.toContain('eye');
  const [rest] = await tried(fixEar);
  expect(rest).toContain('eye');
  expect(rest).not.toContain('ear');
  // 片方の目だけを直したら、もう片方が残っている
  const half = { action: 'replace_accessory', value: moved(eye, (i) => (i === 0 ? 1 : 0)) };
  expect((await tried(half, fixEar))[0]).toContain('eye');
  // 同じ書き込みで足したものは、新しい段に合わせてある
  const added = { action: 'add_accessory', value: { ...eye, id: 'extra' } };
  expect((await tried(added))[0]).not.toContain('extra');
});

it('底を裏返しに付けると、試し計算でも保存でも警告し、attach を消すと出さない', async () => {
  const round = (...ops: object[]) => ({ yarn: 'A', ops });
  const flat = [sc(6), round({ repeat: 6, ops: [{ st: 'inc' }] })];
  const tube = [...flat, ...Array.from({ length: 6 }, () => sc(12))];
  const part = (id: string, rounds: object[], more: object) => ({
    ...EXAMPLE.parts[0],
    id,
    rounds,
    ...more,
  });
  const placement = { to: 'tube', round: tube.length, angle: 0 };
  const sole = (more: object) => part('sole', flat, { placements: [{ ...placement, ...more }] });
  const parts = [part('tube', tube, { top: 'start' }), sole({ attach: 'start' })];
  const changes = [{ action: 'set_pattern', pattern: { ...EXAMPLE, parts, accessories: [] } }];
  for (const dryRun of [true, false]) {
    const { warnings } = (await edit(0, changes, { dryRun })) as Edited;
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('sole');
  }
  const fixed = await edit(1, [{ action: 'replace_part', value: sole({}) }]);
  expect(fixed).toMatchObject({ saved: true, warnings: [] });
});
