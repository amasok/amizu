// 付けた後の向き・隠れる長さ・高さの差と、説明に書いた tilt の値
import type { Work } from '@amizu/contract';
import { generateRounds, parsePattern, type Pattern } from '@amizu/pattern';
import { beforeEach, describe, expect, it } from 'vitest';
import { EXAMPLE, PATTERN_GUIDE, TILTS } from '../src/mcp/guide.ts';
import { buriedParts, checkHeight, type Placed } from '../src/mcp/placed.ts';
import { measure, summarize } from '../src/mcp/summary.ts';
import { bear } from './support/agent.ts';
import { call, type Connected, connect, tokenOf } from './support/mcp.ts';
import { type Person, Server } from './support/server.ts';

const gauge = { stitchMm: 5, roundMm: 5 };
const generated = (shape: 'sphere' | 'ellipsoid' | 'cylinder' | 'disc', size: object) => {
  const made = generateRounds({ shape, gauge, yarn: 'A', ...size } as Parameters<
    typeof generateRounds
  >[0]);
  if (!made.ok) throw new Error(JSON.stringify(made.issues));
  return made.part;
};
const sc = (n: number) => ({ yarn: 'A', ops: [{ st: 'sc', n }] });
/** 先を閉じた、太さ 16 mm ほどの筒 */
const tube = (stuffing: string, rounds: number) => ({
  start: { type: 'ring' },
  mode: 'spiral',
  stuffing,
  rounds: [
    sc(6),
    {
      yarn: 'A',
      ops: [
        { repeat: 4, ops: [{ st: 'inc' }] },
        { st: 'sc', n: 2 },
      ],
    },
    ...Array.from({ length: rounds - 2 }, () => sc(10)),
  ],
});
const LONG = 10;

const BODY = generated('ellipsoid', { diameter: 50, height: 60 });
const HEAD = generated('sphere', { diameter: 57 });
/** 胴のいちばん太い段と、しっぽを付ける、背中の下のほうの段 */
const WAIST = 8;
const BACK = 4;

const patternOf = (...parts: object[]): Pattern => {
  const result = parsePattern({
    schemaVersion: 1,
    gauge,
    yarns: [{ id: 'A', name: '茶', color: '#8a5a3c' }],
    parts: parts.map((part, i) => ({ name: `部品 ${String(i)}`, ...part })),
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.pattern;
};
/** 架空のくまの頭と胴に、部品を 1 つ足したもの */
const withPart = (part: object, to: string, round: number, angles: number[], more: object = {}) =>
  patternOf(
    { id: 'body', ...BODY },
    { id: 'head', ...HEAD, placements: [{ to: 'body', round: BODY.rounds.length, angle: 0 }] },
    { id: 'x', ...part, placements: angles.map((angle) => ({ to, round, angle, ...more })) },
  );
const placedOf = (pattern: Pattern, id = 'x'): Placed[] =>
  summarize(pattern).parts.find((part) => part.id === id)?.placed ?? [];
const only = (pattern: Pattern): Placed => {
  const [one, ...others] = placedOf(pattern);
  expect(others).toEqual([]);
  if (!one) throw new Error('付いていない');
  return one;
};
const warningsOf = (pattern: Pattern) => {
  const { assembly, joints } = measure(pattern);
  return buriedParts(pattern, assembly, joints);
};

describe('説明に書いた tilt の値は、書いたとおりの向きになる', () => {
  const SIDES = [-90, 90];
  const near = ({ direction = NaN }: Placed, expected: number, within: number) => {
    expect(Math.abs(direction - expected)).toBeLessThanOrEqual(within);
  };

  it('値が説明に入っている', () => {
    const { limp, stiff } = TILTS;
    expect(PATTERN_GUIDE).toContain(`垂らす腕は ${String(limp.hang)}。横へ`);
    expect(PATTERN_GUIDE).toContain(`なら ${String(limp.out)}。`);
    expect(PATTERN_GUIDE).toContain(`しっぽは ${String(stiff.out)}、`);
    expect(PATTERN_GUIDE).toContain(`垂らす腕は ${String(stiff.hang)}。`);
    expect(PATTERN_GUIDE).toContain(`${String(stiff.up)} でほぼ真上`);
  });

  it.each(['light', 'none'])('綿が %s の細長い部品は垂れる', (stuffing) => {
    const arm = tube(stuffing, LONG);
    const arms = (tilt: number) => only(withPart(arm, 'body', WAIST, SIDES, { tilt }));
    near(arms(TILTS.limp.hang), -80, 10);
    near(arms(TILTS.limp.out), 0, 10);
    const tail = withPart(arm, 'body', BACK, [180], { tilt: TILTS.limp.out });
    near(only(tail), 0, 10);
    // 負にすると、相手の中へ入る
    expect(arms(-45).hidden).toBeGreaterThan(2 * (arms(0).hidden ?? NaN));
  });

  it('綿が firm の部品と短い部品は、付けた面からまっすぐ外を向く', () => {
    for (const part of [tube('firm', LONG), tube('light', 5)]) {
      near(only(withPart(part, 'body', WAIST, SIDES, { tilt: TILTS.stiff.out })), 0, 10);
      near(only(withPart(part, 'body', WAIST, SIDES, { tilt: TILTS.stiff.hang })), -75, 10);
      near(only(withPart(part, 'body', WAIST, [180], { tilt: TILTS.stiff.out })), 0, 10);
    }
  });

  it('頭の上の耳は、長くても垂れない', () => {
    for (const ear of [tube('none', 5), tube('none', LONG)]) {
      near(only(withPart(ear, 'head', 4, [-50, 50])), 50, 10);
      near(only(withPart(ear, 'head', 4, [-50, 50], { tilt: TILTS.stiff.up })), 85, 10);
    }
  });

  it('tilt を増やした分だけ、向きが上がる', () => {
    const at = (tilt: number) =>
      only(withPart(tube('light', LONG), 'body', WAIST, SIDES, { tilt })).direction ?? NaN;
    near({ pieces: 1, direction: at(50) - at(20) }, 30, 1);
  });

  it('真上と真下を越えても折り返さない', () => {
    const ear = (tilt: number) => only(withPart(tube('firm', 5), 'head', 3, [-50, 50], { tilt }));
    near(ear(60), (ear(0).direction ?? NaN) + 60, 1);
    expect(ear(60).direction).toBeGreaterThan(90);
    const leg = (tilt: number) => only(withPart(tube('firm', 5), 'body', 3, [-90, 90], { tilt }));
    expect(leg(-70).direction).toBeLessThan(-90);
    // 軸をそろえて付く頭も、前と後ろへの傾きを見分けられる
    const head = (tilt: number) =>
      patternOf(
        { id: 'body', ...BODY },
        {
          id: 'x',
          ...HEAD,
          placements: [{ to: 'body', round: BODY.rounds.length, angle: 0, tilt }],
        },
      );
    expect([-20, 0, 20].map((tilt) => only(head(tilt)).direction)).toEqual([70, 90, 110]);
  });

  it('肩に付けた垂れる腕は、説明の 45〜60 でほぼ水平になる', () => {
    expect(PATTERN_GUIDE).toContain('45〜60 ほど');
    const shoulder = (tilt: number) =>
      only(withPart(tube('light', LONG), 'body', BODY.rounds.length - 4, SIDES, { tilt }));
    const natural = shoulder(0).direction ?? NaN;
    expect(-natural).toBeGreaterThanOrEqual(45);
    expect(-natural).toBeLessThanOrEqual(60);
    near(shoulder(-natural), 0, 1);
  });

  it('垂れる境目は、長さが太さの 2 倍と、水平から 37 度', () => {
    expect(PATTERN_GUIDE).toContain('太さの 2 倍');
    expect(PATTERN_GUIDE).toContain('37 度');
    const direction = (rounds: number, to: string, round: number) =>
      only(withPart(tube('light', rounds), to, round, SIDES)).direction ?? NaN;
    expect(direction(7, 'body', WAIST)).toBeGreaterThan(-20);
    expect(direction(8, 'body', WAIST)).toBeLessThan(-60);
    expect(direction(LONG, 'head', 5)).toBeGreaterThan(37);
    expect(direction(LONG, 'head', 6)).toBeLessThan(0);
  });
});

describe('付けた後の長さ', () => {
  it('頭と胴が重なる分は、両方から引く。足すと、作品の高さになる', () => {
    const pattern = withPart(tube('firm', 5), 'head', 4, [-50, 50]);
    const [body] = placedOf(pattern, 'body');
    const [head] = placedOf(pattern, 'head');
    expect(body?.direction).toBeUndefined();
    expect(head?.direction).toBe(90);
    expect(body?.hidden).toBeGreaterThan(0);
    expect(head?.hidden).toBeGreaterThan(0);
    const alone = patternOf(
      { id: 'body', ...BODY },
      { id: 'head', ...HEAD, placements: [{ to: 'body', round: BODY.rounds.length, angle: 0 }] },
    );
    const visible = (body?.visible ?? NaN) + (head?.visible ?? NaN);
    expect(Math.abs(visible - (summarize(alone).size?.height ?? NaN))).toBeLessThan(2);
  });

  it('見える長さと隠れる長さを足すと、部品の長さになる', () => {
    const { parts } = summarize(withPart(tube('light', LONG), 'body', WAIST, [-90, 90]));
    for (const { size, placed = [] } of parts) {
      for (const { visible = NaN, hidden = NaN } of placed) {
        expect(visible + hidden).toBeCloseTo(size?.height ?? NaN, 0);
      }
    }
  });

  it('左右に付けたものは 1 つにまとめ、向きの違うものは分ける', () => {
    const ear = tube('none', 5);
    expect(placedOf(withPart(ear, 'head', 4, [-50, 50]))).toMatchObject([{ pieces: 2 }]);
    const uneven = patternOf(
      { id: 'body', ...BODY },
      {
        id: 'x',
        ...ear,
        placements: [
          { to: 'body', round: WAIST, angle: 90 },
          { to: 'body', round: WAIST, angle: -90, tilt: 40 },
        ],
      },
    );
    expect(placedOf(uneven).map(({ pieces }) => pieces)).toEqual([1, 1]);
  });

  it('平らな部品には長さを出さず、組み立てない大きさでは何も出さない', () => {
    const disc = placedOf(withPart(generated('disc', { diameter: 45 }), 'head', 8, [0]));
    expect(disc).toEqual([{ pieces: 1, direction: expect.any(Number) as number }]);

    const fan = { ...tube('none', 4), mode: 'flat' };
    expect(placedOf(withPart(fan, 'body', WAIST, [0]))[0]).not.toHaveProperty('visible');

    const large = patternOf(
      { id: 'body', ...BODY },
      ...[1, 2].map((n) => ({ id: `long${String(n)}`, ...tube('firm', 150) })),
    );
    const { calculated, assembly, joints } = measure(large);
    expect(calculated.size).toBeNull();
    for (const part of calculated.parts) expect(part).not.toHaveProperty('placed');
    expect(buriedParts(large, assembly, joints)).toEqual([]);
  });
});

describe('埋まったときの警告', () => {
  it('垂れる腕に負の tilt を足して、胴に埋めた。部品ごとに 1 つだけ', () => {
    const arms = withPart(tube('light', LONG), 'body', WAIST + 1, [-90, 90], { tilt: -65 });
    const [warning, ...others] = warningsOf(arms);
    expect(others).toEqual([]);
    for (const text of ['x', 'body', '%', 'tilt']) expect(warning).toContain(text);
    expect(warning).not.toContain('部品 2');
  });

  it('わざと埋める形と、ふつうの付け方では出さない', () => {
    for (const sample of [EXAMPLE, bear]) {
      const result = parsePattern(sample);
      expect(result.ok && warningsOf(result.pattern)).toEqual([]);
    }
    const cup = generated('cylinder', { diameter: 30, height: 20 });
    for (const pattern of [
      withPart(cup, 'head', 8, [0], { attach: 'start' }),
      withPart(cup, 'head', 8, [0]),
      withPart(tube('none', 5), 'head', 4, [-50, 50], { tilt: 20 }),
      withPart(generated('disc', { diameter: 25 }), 'head', 8, [0]),
      withPart(tube('light', LONG), 'body', WAIST, [-90, 90]),
      withPart(tube('firm', LONG), 'body', WAIST, [-90, 90], { tilt: TILTS.stiff.hang }),
      // 開いた裾に、平らな底を縁どうしで合わせる
      patternOf(
        { id: 'cup', ...cup },
        {
          id: 'lid',
          ...generated('disc', { diameter: 30 }),
          placements: [{ to: 'cup', round: cup.rounds.length, angle: 0 }],
        },
      ),
    ]) {
      expect(warningsOf(pattern)).toEqual([]);
    }
  });
});

describe('高さの差', () => {
  const size = { height: 104, width: 50, depth: 50 };

  it('目標を先に使い、なければ実寸。どちらもないか、寸法がなければ出さない', () => {
    expect(checkHeight({ target: 120, size: 90 }, size)?.heightCheck).toEqual({
      heightFrom: 'target',
      registered: 120,
      calculated: 104,
      difference: -16,
    });
    expect(checkHeight({ target: null, size: 90 }, size)?.heightCheck).toMatchObject({
      heightFrom: 'size',
      registered: 90,
      difference: 14,
    });
    expect(checkHeight({ target: null, size: null }, size)).toBeNull();
    expect(checkHeight({ target: 120, size: null }, null)).toBeNull();
  });

  it('1 段か 5% までの差では、知らせない', () => {
    const count = (target: number, height = 104) =>
      checkHeight({ target, size: null }, { ...size, height })?.warnings.length;
    expect([count(109), count(110), count(99), count(98)]).toEqual([0, 1, 0, 1]);
    expect([count(420, 400), count(430, 400)]).toEqual([0, 1]);
  });
});

describe('edit_pattern', () => {
  let a: Person;
  let client: Connected;
  beforeEach(async () => {
    const server = new Server();
    a = server.person('a@example.com');
    client = await connect(server, (await tokenOf(server, 'a@example.com', 'write')).secret);
  });
  const NO_SIZE = { heightMm: null, widthMm: null, depthMm: null };
  const edit = async (work: Work, base: number, more: object) =>
    (await call(client, 'edit_pattern', {
      workId: work.id,
      base,
      reason: '直した',
      changes: [{ action: 'set_pattern', pattern: bear }],
      ...more,
    })) as { heightCheck?: object; warnings: string[]; calculated: { size: { height: number } } };

  it('試し計算でも保存でも、登録の高さとの差を返す', async () => {
    const size = { ...NO_SIZE, heightMm: 150 };
    const plain = await a.create({ size });
    for (const dryRun of [true, false]) {
      const { heightCheck, warnings, calculated } = await edit(plain, 0, { dryRun });
      const { height } = calculated.size;
      expect(heightCheck).toMatchObject({
        heightFrom: 'size',
        registered: 150,
        calculated: height,
      });
      expect(warnings).toHaveLength(1);
    }

    const target = { size: { ...NO_SIZE, heightMm: 125 }, yarns: [] };
    const mascot = await a.create({ sourceKind: 'mascot', size, target });
    const { heightCheck, warnings } = await edit(mascot, 0, {});
    expect(heightCheck).toMatchObject({ heightFrom: 'target', registered: 125 });
    expect(warnings).toEqual([]);
  });

  it('登録がなければ、差を返さない', async () => {
    const work = await a.create();
    expect(await edit(work, 0, {})).not.toHaveProperty('heightCheck');
  });
});
