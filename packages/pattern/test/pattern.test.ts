import { expect, describe, it } from 'vitest';
import {
  describePart,
  describePlacements,
  expandPart,
  groupRounds,
  parsePattern,
  PATTERN_LIMITS,
  summarizeMaterials,
  type Pattern,
} from '../src/index.ts';
import { bear, motif, single } from './samples.ts';

const parsed = (input: unknown): Pattern => {
  const result = parsePattern(input);
  if (!result.ok) throw new Error(JSON.stringify(result.issues, null, 2));
  return result.pattern;
};
const table = (input: unknown, part: string) =>
  describePart(parsed(input), part)?.map(({ stitches, text }) => [stitches, text]);
const into = (input: unknown, round: number) =>
  expandPart(parsed(input), 'p')?.rounds[round - 1]?.stitches.map((made) => made.into);

describe('くま', () => {
  it.each([
    ['head', [6, 12, 18, 24, 30, 36, 36, 36, 36, 36, 36, 36, 30, 24, 18]],
    ['body', [6, 12, 18, 24, 30, 30, 30, 30, 30, 30, 24, 24, 18]],
    ['arm', [6, 8, 8, 8, 8, 8, 8, 8, 8]],
    ['leg', [6, 12, 12, 12, 12, 12]],
    ['ear', [6, 12, 12, 12]],
    ['muzzle', [6, 12]],
  ])('%s の目数は、計算と展開で同じ', (part, stitches) => {
    const pattern = parsed(bear);
    expect(describePart(pattern, part)?.map((round) => round.stitches)).toEqual(stitches);
    expect(expandPart(pattern, part)?.rounds.map((round) => round.stitches.length)).toEqual(
      stitches,
    );
  });

  it('頭の編み方と増減', () => {
    const rounds = describePart(parsed(bear), 'head') ?? [];
    expect(rounds.map(({ text }) => text)).toEqual([
      'わの中に細編み 6',
      '増し目 ×6',
      '（細編み 1、増し目 1）×6',
      '（細編み 2、増し目 1）×6',
      '（細編み 3、増し目 1）×6',
      '（細編み 4、増し目 1）×6',
      ...Array.from({ length: 6 }, () => '細編み 36'),
      '（細編み 4、減らし目 1）×6',
      '（細編み 3、減らし目 1）×6',
      '（細編み 2、減らし目 1）×6',
    ]);
    expect(rounds.map(({ change }) => change)).toEqual([
      null,
      6,
      6,
      6,
      6,
      6,
      0,
      0,
      0,
      0,
      0,
      0,
      -6,
      -6,
      -6,
    ]);
  });

  it('展開した目は、前の段のすべての目を順に使う', () => {
    const rounds = expandPart(parsed(bear), 'head')?.rounds ?? [];
    expect(rounds[0]?.stitches.every((made) => made.into.length === 0)).toBe(true);
    for (const [index, { stitches }] of rounds.entries()) {
      if (index === 0) continue;
      const used = [...new Set(stitches.flatMap((made) => made.into))];
      expect(used).toEqual(rounds[index - 1]?.stitches.map((_, i) => i));
    }
    expect(rounds[2]?.stitches.slice(0, 4).map((made) => made.into)).toEqual([[0], [1], [1], [2]]);
    expect(rounds[12]?.stitches.slice(3, 6).map((made) => made.into)).toEqual([[3], [4, 5], [6]]);
  });

  it('胴の 6 段目と 8 段目の変わり目だけに、色替えの注記が付く', () => {
    const changes = describePart(parsed(bear), 'body')?.flatMap(({ round, yarnChanges }) =>
      yarnChanges.map((change) => ({ round, ...change })),
    );
    expect(changes).toEqual([
      {
        round: 6,
        at: 'round',
        stitch: 1,
        from: 'A',
        to: 'B',
        text: 'この段から「ベージュ」。前の段の最後の引き抜きで糸を替える',
      },
      {
        round: 8,
        at: 'round',
        stitch: 1,
        from: 'B',
        to: 'A',
        text: 'この段から「茶」。前の段の最後の引き抜きで糸を替える',
      },
    ]);
  });

  it('材料は、個数を掛けて糸ごとに足す', () => {
    const { yarns, parts, accessories } = summarizeMaterials(parsed(bear));
    expect(parts.map(({ id, count }) => [id, count])).toEqual([
      ['head', 1],
      ['body', 1],
      ['arm', 2],
      ['leg', 2],
      ['ear', 2],
      ['muzzle', 1],
    ]);
    expect(accessories).toEqual([
      { id: 'eye', count: 2 },
      { id: 'nose', count: 1 },
    ]);
    // 頭 414 + 胴 246 + (腕 70 + 足 66 + 耳 42) × 2
    expect(yarns.map(({ id, stitches }) => [id, stitches])).toEqual([
      ['A', 414 + 246 + (70 + 66 + 42) * 2],
      ['B', 60 + 18],
    ]);
    expect(yarns[1]?.uses).toEqual([
      { part: 'body', rounds: [6, 7], stitches: 60 },
      { part: 'muzzle', rounds: [1, 2], stitches: 18 },
    ]);
  });
});

describe('平らなモチーフ', () => {
  it('鎖編みも 1 目に数える', () => {
    expect(table(motif, 'flower')).toEqual([
      [16, '鎖 8 目を輪にして、その中に細編み 16'],
      [32, '（長編み 1、鎖編み 1）×16'],
      [48, '（1 目とばす、1 目に長編み 5、1 目とばす、細編み 1）×8'],
    ]);
  });

  it('長編み 5 目は同じ鎖に、細編みは次の鎖に入る', () => {
    const rounds = expandPart(parsed(motif), 'flower')?.rounds ?? [];
    expect(rounds[1]?.stitches.slice(0, 3)).toEqual([
      { st: 'dc', yarn: 'A', into: [0] },
      { st: 'ch', yarn: 'A', into: [] },
      { st: 'dc', yarn: 'A', into: [1] },
    ]);
    const petal = rounds[2]?.stitches.slice(0, 7) ?? [];
    expect(petal.map((made) => made.into[0])).toEqual([1, 1, 1, 1, 1, 3, 5]);
    for (const made of petal.slice(0, 6)) {
      expect(rounds[1]?.stitches[made.into[0] ?? -1]?.st).toBe('ch');
    }
  });
});

describe('ops の種類', () => {
  it.each([
    ['st と n', [{ st: 'hdc', n: 6 }], 6, '中長編み 6', [[0], [1], [2], [3], [4], [5]]],
    [
      'ch は使わない',
      [
        { st: 'sc', n: 6 },
        { st: 'ch', n: 2 },
      ],
      8,
      '細編み 6、鎖編み 2',
      null,
    ],
    [
      'same',
      [{ skip: 5 }, { same: [{ st: 'dc', n: 2 }, { st: 'ch' }, { st: 'dc' }] }],
      4,
      '5 目とばす、1 目に［長編み 2、鎖編み 1、長編み 1］',
      [[5], [5], [], [5]],
    ],
    [
      'together',
      [
        { together: 3, st: 'dc' },
        { st: 'tr', n: 3 },
      ],
      4,
      '長編み 3 目一度、長々編み 3',
      null,
    ],
    [
      'inc と dec',
      [{ st: 'inc' }, { st: 'dec' }, { st: 'sl', n: 3 }],
      6,
      '増し目 1、減らし目 1、引き抜き編み 3',
      [[0], [0], [1, 2], [3], [4], [5]],
    ],
    [
      '入れ子の repeat',
      [{ repeat: 2, ops: [{ repeat: 2, ops: [{ st: 'inc' }] }, { st: 'popcorn' }] }],
      10,
      '（増し目 ×2、玉編み 1）×2',
      [[0], [0], [1], [1], [2], [3], [3], [4], [4], [5]],
    ],
    ['1 回の repeat', [{ repeat: 1, ops: [{ st: 'sc', n: 6 }] }], 6, '細編み 6', null],
  ] as const)('%s', (_name, ops, stitches, text, parents) => {
    const input = single({ rounds: [[{ st: 'sc', n: 6 }], ops] });
    expect(table(input, 'p')?.[1]).toEqual([stitches, text]);
    if (parents !== null) expect(into(input, 2)).toEqual(parents);
  });

  it('段の途中の糸の上書きは、目と文と注記に出る', () => {
    const input = single({
      rounds: [
        [{ st: 'sc', n: 6 }],
        [
          { st: 'sc', n: 2 },
          { st: 'inc', yarn: 'B' },
          { same: [{ st: 'sc', yarn: 'B' }, { st: 'sc' }] },
          { st: 'dec', yarn: 'A' },
        ],
        [{ repeat: 7, ops: [{ st: 'inc', yarn: 'B' }] }],
      ],
    });
    const [, second, third] = describePart(parsed(input), 'p') ?? [];
    expect(second?.text).toBe(
      '細編み 2、増し目 1（白）、1 目に［細編み 1（白）、細編み 1］、減らし目 1',
    );
    expect(second?.yarnChanges.map(({ at, stitch, to }) => [at, stitch, to])).toEqual([
      ['stitch', 3, 'B'],
      ['stitch', 6, 'A'],
    ]);
    expect(second?.yarnChanges[0]?.text).toBe(
      '3 目めから「白」。2 目めの最後の引き抜きで糸を替える',
    );
    expect(third?.text).toBe('増し目 ×7（白）');
    expect(third?.yarnChanges.map(({ at, stitch }) => [at, stitch])).toEqual([['round', 1]]);
    const { yarns } = summarizeMaterials(parsed(input));
    expect(yarns.map(({ id, stitches }) => [id, stitches])).toEqual([
      ['A', 6 + 4],
      ['B', 3 + 14],
    ]);
  });
});

it('1 目ごとに糸を替える段でも、色替えの文は上限まで', () => {
  const alternate = [{ repeat: 200, ops: [{ st: 'sc' }, { st: 'sc', yarn: 'B' }] }];
  const input = single({ rounds: [alternate, alternate] });
  const rounds = describePart(parsed(input), 'p') ?? [];
  expect(rounds.map((round) => [round.yarnChanges.length, round.moreYarnChanges])).toEqual([
    [PATTERN_LIMITS.yarnChanges, 399 - PATTERN_LIMITS.yarnChanges],
    [PATTERN_LIMITS.yarnChanges, 400 - PATTERN_LIMITS.yarnChanges],
  ]);
  expect(rounds[1]?.yarnChanges[0]).toMatchObject({ at: 'round', from: 'B', to: 'A' });
});

describe('作り目の鎖', () => {
  it('往復編みは鎖の数だけ拾い、段ごとに向きが変わる', () => {
    const input = single({
      start: { type: 'chain', count: 4 },
      mode: 'flat',
      rounds: [[{ st: 'sc', n: 4 }], [{ st: 'sc', n: 2 }, { st: 'dec' }], [{ st: 'sc', n: 3 }]],
    });
    expect(table(input, 'p')).toEqual([
      [4, '鎖 4 目の作り目に、細編み 4'],
      [3, '細編み 2、減らし目 1'],
      [3, '細編み 3'],
    ]);
    const expanded = expandPart(parsed(input), 'p');
    expect(expanded?.start).toEqual({ type: 'chain', count: 4, places: [0, 1, 2, 3] });
    expect(expanded?.rounds.map(({ reversed }) => reversed)).toEqual([false, true, false]);
    expect(into(input, 1)).toEqual([[3], [2], [1], [0]]);
    expect(into(input, 2)).toEqual([[3], [2], [1, 0]]);
  });

  it('輪に編むときは鎖の両側を拾う', () => {
    const input = single({
      start: { type: 'chain', count: 3 },
      rounds: [[{ repeat: 2, ops: [{ st: 'sc', n: 2 }, { st: 'inc' }] }]],
    });
    expect(describePart(parsed(input), 'p')?.[0]).toMatchObject({
      stitches: 8,
      change: 2,
      text: '鎖 3 目の作り目の両側に、（細編み 2、増し目 1）×2',
    });
    expect(expandPart(parsed(input), 'p')?.start).toEqual({
      type: 'chain',
      count: 3,
      places: [2, 1, 0, 0, 1, 2],
    });
    expect(into(input, 1)).toEqual([[0], [1], [2], [2], [3], [4], [5], [5]]);
  });
});

it('付ける相手が複数あれば、部品も付属品も相手の個数を掛ける', () => {
  const button = {
    id: 'button',
    kind: 'button' as const,
    name: 'ボタン',
    placements: [
      { to: 'arm', round: 1, angle: 0 },
      { to: 'body', round: 1, angle: 0 },
    ],
  };
  const hand = {
    ...bear.parts[5],
    id: 'hand',
    placements: [{ to: 'arm', round: 1, angle: 0 }],
  };
  const { parts, accessories } = summarizeMaterials(
    parsed({ ...bear, parts: [hand, ...bear.parts], accessories: [button] }),
  );
  expect(parts[0]).toEqual({ id: 'hand', count: 2 });
  expect(accessories).toEqual([{ id: 'button', count: 3 }]);
});

it('ない部品は null を返す', () => {
  expect(expandPart(parsed(bear), 'tail')).toBeNull();
  expect(describePart(parsed(bear), 'tail')).toBeNull();
});

describe('表に出す形', () => {
  const groups = (input: unknown, part: string) =>
    groupRounds(describePart(parsed(input), part) ?? []).map(({ round, last, mark }) => [
      round,
      last,
      mark,
    ]);

  it('同じ編み方の段をまとめ、色替えの段で分ける', () => {
    expect(groups(bear, 'head')).toEqual([
      [1, 1, 'sc'],
      ...[2, 3, 4, 5, 6].map((round) => [round, round, 'inc']),
      [7, 12, 'sc'],
      ...[13, 14, 15].map((round) => [round, round, 'dec']),
    ]);
    // 6・7 段目はベージュ、8〜10 段目は茶。目数と編み方は同じ
    expect(groups(bear, 'body').slice(5, 7)).toEqual([
      [6, 7, 'sc'],
      [8, 10, 'sc'],
    ]);
    // 段の途中で替える段は、毎段に注記があるのでまとめない
    const mixed = [
      { st: 'sc', n: 3 },
      { st: 'sc', n: 3, yarn: 'B' },
    ];
    expect(groups(single({ rounds: [[{ st: 'sc', n: 6 }], mixed, mixed] }), 'p')).toHaveLength(3);
  });

  it('段を代表する記号', () => {
    expect(groups(motif, 'flower').map(([, , mark]) => mark)).toEqual(['sc', 'dc', 'dc']);
    // 目数は合わなくても、記号は段ごとに決まる
    const rounds = [
      [{ st: 'ch', n: 6 }],
      [{ st: 'ch' }, { together: 2, st: 'sc' }, { skip: 4 }],
      [{ together: 2, st: 'dc' }],
      [
        { st: 'sc', n: 2 },
        { repeat: 2, ops: [{ st: 'inc' }] },
      ],
      [{ same: [{ st: 'sc', n: 3 }] }],
      [{ same: [{ st: 'dc', n: 5 }] }],
    ];
    const unchecked = { ...bear, ...single({ rounds }) } as unknown as Pattern;
    const marks = describePart(unchecked, 'p')?.map(({ mark }) => mark);
    expect(marks).toEqual(['ch', 'dec', 'dc', 'inc', 'inc', 'dc']);
  });

  it('輪にした鎖には、いくつでも編み入れられる', () => {
    const start = { type: 'chain-ring', count: 4 } as const;
    const input = single({ start, rounds: [[{ st: 'dc', n: 12 }], [{ st: 'sc', n: 12 }]] });
    const pattern = parsed(input);
    expect(expandPart(pattern, 'p')).toMatchObject({
      start,
      rounds: [{ stitches: Array.from({ length: 12 }, () => ({ st: 'dc', into: [] })) }, {}],
    });
    expect(describePart(pattern, 'p')?.[0]).toMatchObject({
      change: null,
      text: '鎖 4 目を輪にして、その中に長編み 12',
    });
    for (const op of [{ st: 'inc' }, { skip: 1 }]) {
      const result = parsePattern(single({ start, rounds: [[op]] }));
      expect(result.ok ? [] : result.issues.map(({ code }) => code)).toContain('not_in_ring');
    }
    expect(parsePattern(single({ start: { ...start, count: 1 }, rounds: [] })).ok).toBe(false);
  });

  it('付ける所は、相手と段ごとにまとめ、左右の組を 1 つにする', () => {
    const pattern = parsed(bear);
    const at = (angle: number, more: object = {}) => ({
      to: 'head',
      round: 9,
      angle,
      tilt: 0,
      note: '',
      ...more,
    });
    expect(describePlacements(pattern, [at(-22), at(22), at(0)])).toEqual([
      '頭の 9 段目、左右 22 度・正面',
    ]);
    expect(
      describePlacements(pattern, [
        at(180),
        at(-180),
        at(30, { tilt: 15 }),
        at(-30),
        at(-40, { round: 2, note: '綿を詰める前' }),
        at(0, { to: 'body' }),
      ]),
    ).toEqual([
      '頭の 9 段目、背面・背面・右 30 度、傾き 15 度・左 30 度',
      '頭の 2 段目、左 40 度（綿を詰める前）',
      '胴の 9 段目、正面',
    ]);
    expect(
      describePlacements(pattern, [
        at(-22, { attach: 'start' }),
        at(22, { attach: 'start' }),
        at(0, { attach: 'finish' }),
        at(180),
        at(0, { attach: 'start', note: '口は上' }),
      ]),
    ).toEqual([
      '頭の 9 段目、左右 22 度（編み始めの側を付ける）',
      '頭の 9 段目、正面・背面',
      '頭の 9 段目、正面（編み始めの側を付ける。口は上）',
    ]);
    expect(describePlacements(pattern, [])).toEqual([]);
  });
});
