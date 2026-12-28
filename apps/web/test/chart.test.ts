import {
  type ExpandedPart,
  expandPart,
  parsePattern,
  PATTERN_LIMITS,
  STITCHES,
} from '@amizu/pattern';
import { describe, expect, it } from 'vitest';
import { bear, motif, single } from '../../../packages/pattern/test/samples.ts';
import { ovalFrame, spread } from '../src/chart-frame.ts';
import {
  CHART_LIMITS,
  type ChartLayout,
  chartRanges,
  type Glyph,
  layoutChart,
  roundAt,
  takeRounds,
} from '../src/chart-layout.ts';
import { marksOf } from '../src/chart-text.ts';
import { bandPath, glyphPath } from '../src/chart-paths.ts';
import { labelled, labelStep } from '../src/chart.tsx';
import { clampZoom, wholeOf, zoomAt } from '../src/zoom.ts';

function expandAll(input: unknown): ExpandedPart[] {
  const result = parsePattern(input);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.pattern.parts.map(({ id }) => {
    const expanded = expandPart(result.pattern, id);
    if (!expanded) throw new Error('部品がない');
    return expanded;
  });
}
const expand = (input: unknown): ExpandedPart => {
  const [first] = expandAll(input);
  if (!first) throw new Error('部品がない');
  return first;
};
const glyphsOf = ({ chains, rounds }: ChartLayout): Glyph[] => [
  ...chains,
  ...rounds.flatMap(({ glyphs, turning }) => [...glyphs, ...turning]),
];
const sc = (n: number) => ({ st: 'sc', n });
const dc = (n: number) => ({ st: 'dc', n });

/** 目の数が合い、線にも帯にも、数でないものと図の外の記号がない */
function expectSound(part: ExpandedPart, layout = layoutChart(part)) {
  for (const round of layout.rounds) {
    const made = round.glyphs.reduce((sum, { stitches }) => sum + stitches, 0);
    expect(made).toBe(part.rounds[round.round - 1]?.stitches.length);
    expect(bandPath(layout.frame, round)).not.toMatch(/NaN|Infinity/);
    for (const { points } of round.strips) {
      expect(points.every(({ x, y }) => Number.isFinite(x + y))).toBe(true);
    }
  }
  const { x, y, width, height } = layout.box;
  for (const glyph of glyphsOf(layout)) {
    const path = glyphPath(glyph);
    if (/NaN|Infinity/.test(path) || path === '') throw new Error(`描けない: ${path}`);
    const { at } = glyph;
    if (at.x < x || at.x > x + width || at.y < y || at.y > y + height) {
      throw new Error(`図の外にある: ${JSON.stringify(at)}`);
    }
  }
}

describe('記号図の配置', () => {
  it.each([
    ['くま', bear],
    ['花のモチーフ', motif],
  ])('%s の、すべての目を描く', (_name, input) => {
    for (const part of expandAll(input)) expectSound(part);
  });

  it.each([
    ['わ', { type: 'ring' }],
    ['鎖の輪', { type: 'chain-ring', count: 6 }],
    ['鎖', { type: 'chain', count: 1 }],
    ['長い鎖', { type: 'chain', count: 9 }],
  ] as const)('%s から、3 つの編み方のどれでも描ける', (_name, start) => {
    for (const mode of ['spiral', 'joined', 'flat'] as const) {
      const count = start.type === 'chain' ? start.count * (mode === 'flat' ? 1 : 2) : 7;
      const rounds = [[sc(count)], [dc(count)], [{ st: 'ch', n: 2 }, sc(count)]];
      expectSound(expand(single({ start, mode, rounds })));
    }
  });

  it('目の種類ごとに、決まった記号になる', () => {
    const rounds = [
      [sc(12)],
      [
        ...['sl', 'sc', 'hdc', 'dc', 'tr', 'popcorn'].map((st) => ({ st, n: 1 })),
        { st: 'ch', n: 1 },
        { st: 'inc' },
        { st: 'dec' },
        { together: 2, st: 'dc' },
        { skip: 1 },
      ],
    ];
    const layout = layoutChart(expand(single({ rounds })));
    expect(layout.rounds[1]?.glyphs.map(({ mark, stitches }) => [mark, stitches])).toEqual([
      ...['sl', 'sc', 'hdc', 'dc', 'tr', 'popcorn', 'ch'].map((mark) => [mark, 1]),
      ['inc', 2],
      ['dec', 1],
      ['dc', 1],
    ]);
    expect(marksOf([layout])).toEqual([...STITCHES, 'inc', 'dec']);
    // どの記号も、ほかと違う形になる
    const shapes = layout.rounds[1]?.glyphs.map((glyph) =>
      glyphPath({
        ...glyph,
        at: { x: 0, y: 0 },
        turn: 0,
        feet: glyph.feet.map((_, i) => ({ x: i, y: 2 })),
      }),
    );
    expect(new Set(shapes).size).toBe(10);
  });

  it('2 目以上の増し目と減らし目は、枝の数で分かる', () => {
    const rounds = [[sc(6)], [{ same: [sc(3)] }, { together: 4, st: 'sc' }, sc(1)]];
    const glyphs = layoutChart(expand(single({ rounds }))).rounds[1]?.glyphs ?? [];
    expect(glyphs.map(({ mark, size }) => [mark, size])).toEqual([
      ['inc', 3],
      ['dec', 4],
      ['sc', 1],
    ]);
    expect(glyphs.map((glyph) => glyphPath(glyph).match(/M/g)?.length)).toEqual([3, 4, 2]);
  });

  it('モチーフの扇は、編み入れる 1 つの目から開く', () => {
    const layout = layoutChart(expand(motif));
    expect(layout.kind).toBe('motif');
    const [, second, third] = layout.rounds;
    const fan = third?.glyphs.slice(0, 5) ?? [];
    expect(new Set(fan.map(({ feet }) => JSON.stringify(feet))).size).toBe(1);
    expect(new Set(fan.map(({ turn }) => turn.toFixed(3))).size).toBe(5);
    // 拾うのは、前の段の 2 つ目 (鎖)
    const chain = second?.glyphs[1];
    const foot = fan[0]?.feet[0];
    expect(chain?.mark).toBe('ch');
    expect(
      Math.hypot((chain?.at.x ?? 9) - (foot?.x ?? 0), (chain?.at.y ?? 9) - (foot?.y ?? 0)),
    ).toBeLessThan(0.5);
  });

  it('1 目に何目編み入れても、図からはみ出さない', () => {
    for (const count of [5, 9, 12, 20]) {
      const rounds = [[sc(6)], [{ same: [dc(count)] }, sc(5)]];
      expectSound(expand(single({ rounds })));
      const start = { type: 'chain', count: 6 } as const;
      expectSound(expand(single({ start, mode: 'flat', rounds })));
    }
  });

  it('となり合う細編みは、重ならない', () => {
    for (const part of [...expandAll(bear), expand(motif)]) {
      for (const { glyphs } of layoutChart(part).rounds) {
        const small = glyphs.filter(({ feet }) => feet.length === 0);
        small.forEach(({ at }, i) => {
          const next = small[(i + 1) % small.length]?.at ?? at;
          if (small.length > 1)
            expect(Math.hypot(at.x - next.x, at.y - next.y)).toBeGreaterThan(0.6);
        });
      }
    }
  });

  it('丸い図は左回り、往復の図は 1 段目が右から左', () => {
    const [ring] = layoutChart(expand(bear)).rounds;
    expect(ring?.glyphs[0]?.at.x).toBeLessThan(0);
    expect(ring?.glyphs.at(-1)?.at.x).toBeGreaterThan(0);
    const start = { type: 'chain', count: 5 } as const;
    const flat = layoutChart(expand(single({ start, mode: 'flat', rounds: [[sc(5)], [sc(5)]] })));
    const across = flat.rounds.map(({ glyphs }) => glyphs.map(({ at }) => at.x + 0));
    expect(across[0]).toEqual([2, 1, 0, -1, -2]);
    expect(across[1]).toEqual([-2, -1, 0, 1, 2]);
    expect(flat.rounds.map(({ label }) => label.x > 0)).toEqual([true, false]);
  });

  it('立ち上がりとつなぎは、目数に入れずに描く', () => {
    const [first, second] = layoutChart(expand(motif)).rounds;
    expect(first?.turning.map(({ mark }) => mark)).toEqual(['ch', 'sl']);
    // 長編みの段は、鎖 3 目
    expect(second?.turning.map(({ mark }) => mark)).toEqual(['ch', 'ch', 'ch', 'sl']);
    expect(second?.turning.every(({ stitches }) => stitches === 0)).toBe(true);
    expect(layoutChart(expand(bear)).rounds[0]?.turning).toEqual([]);
  });

  it('糸を替えた所にだけ、帯を付ける', () => {
    const body = expandAll(bear)[1];
    if (!body) throw new Error('胴がない');
    const strips = layoutChart(body).rounds.map((round) => round.strips.map(({ yarn }) => yarn));
    expect(strips.flatMap((yarns, i) => (yarns.length > 0 ? [i + 1] : []))).toEqual([6, 7]);
    const rounds = [[sc(2), { st: 'sc', n: 1, yarn: 'B' }, sc(2), { st: 'sc', n: 1, yarn: 'B' }]];
    expect(layoutChart(expand(single({ rounds }))).rounds[0]?.strips).toHaveLength(2);
  });

  it('途中の段からでも、初めの段だけでも描ける', () => {
    for (const part of [...expandAll(bear), expand(motif)]) {
      for (let from = 1; from <= part.rounds.length; from += 1) {
        expectSound(part, layoutChart(part, { from, to: part.rounds.length }));
      }
      const whole = layoutChart(part);
      const one = takeRounds(whole, 1);
      expect(one.rounds).toHaveLength(1);
      expect(one.box.width).toBeLessThan(whole.box.width);
    }
  });

  it('押した所の段が分かる', () => {
    const layout = layoutChart(expand(bear));
    for (const { round, glyphs } of layout.rounds) {
      expect(glyphs.every(({ at }) => roundAt(layout, at) === round)).toBe(true);
    }
    expect(roundAt(layout, { x: 0, y: 0 })).toBeNull();
    expect(roundAt(layout, { x: 999, y: 0 })).toBeNull();
  });
});

describe('上限いっぱいの部品', () => {
  const { rounds: most, stitches } = PATTERN_LIMITS;
  const full = (ops: object[], first: object[] = [sc(stitches)]) =>
    single({ rounds: Array.from({ length: most }, (_, i) => (i === 0 ? first : ops)) });

  it.each([
    ['細編み', full([sc(stitches)])],
    ['長編み', full([dc(stitches)], [dc(stitches)])],
    [
      '往復',
      single({
        start: { type: 'chain', count: stitches },
        mode: 'flat',
        rounds: Array.from({ length: most }, () => [sc(stitches)]),
      }),
    ],
  ])('%s: 段の範囲に分けて、少しずつ描く', (_name, input) => {
    const part = expand(input);
    const ranges = chartRanges(part);
    expect(ranges[0]?.from).toBe(1);
    expect(ranges.at(-1)?.to).toBe(most);
    ranges.forEach(({ from, to }, i) => {
      expect(from).toBe((ranges[i - 1]?.to ?? 0) + 1);
      expect((to - from + 1) * stitches).toBeLessThanOrEqual(CHART_LIMITS.stitches);
    });
    for (const range of [ranges[0], ranges.at(-1)]) {
      if (range) expectSound(part, layoutChart(part, range));
    }
  });

  it('1 つの目に 400 目、400 目を 1 つに、でも描ける', () => {
    const rounds = [
      [dc(1)],
      [{ same: Array.from({ length: 20 }, () => dc(20)) }],
      [{ repeat: 20, ops: [{ together: 20, st: 'dc' }] }],
    ];
    expectSound(expand(single({ rounds })));
    const start = { type: 'chain', count: 1 } as const;
    expectSound(expand(single({ start, mode: 'flat', rounds })));
  });
});

describe('並べ方', () => {
  it('置きたい所に置き、近すぎる所だけを広げる', () => {
    const items = (wants: (number | null)[]) => wants.map((want) => ({ want, width: 1 }));
    expect(spread(items([1, 5, 9]), 0, 10)).toEqual([1, 5, 9]);
    expect(spread(items([5, 5, 5]), 0, 10)).toEqual([4, 5, 6]);
    expect(spread(items([0, 0, 9]), 0, 10)).toEqual([0.5, 1.5, 9]);
    expect(spread(items([2, null, 8]), 0, 10)).toEqual([2, 5, 8]);
    expect(spread(items([null, 5, null]), -Infinity, Infinity)).toEqual([4, 5, 6]);
    expect(spread(items([null, null]), 0, 4)).toEqual([1, 3]);
    expect(spread([], 0, 1)).toEqual([]);
  });

  it('長円に沿った場所は、測った長さから元に戻る', () => {
    for (const side of [0, 7]) {
      const frame = ovalFrame(side);
      const whole = frame.length(2);
      for (let arc = 0; arc < whole; arc += 0.37) {
        const q = frame.fromArc(arc, 2);
        expect(frame.toArc(q, 2)).toBeCloseTo(arc);
        expect(frame.distance(frame.place(q, 2))).toBeCloseTo(2);
      }
      expect(frame.fromArc(-1, 2)).toBeCloseTo(frame.fromArc(whole - 1, 2));
      expect(frame.length(frame.radiusFor(50))).toBeCloseTo(50);
    }
  });
});

describe('番号と拡大', () => {
  it('番号は、重ならない間隔で出し、選んだ段は必ず出す', () => {
    expect([20, 9, 4, 2, 0.1].map((unit) => labelStep(unit, 17))).toEqual([1, 2, 5, 10, 50]);
    const rounds = Array.from({ length: 12 }, (_, i) => i + 1);
    expect(labelled(rounds, 1, null)).toEqual(rounds);
    expect(labelled(rounds, 5, null)).toEqual([1, 10]);
    expect(labelled(rounds, 5, 8)).toEqual([1, 8]);
    expect(labelled(rounds, 2, 3)).toEqual([1, 3, 6, 8, 10, 12]);
  });

  it('図の外へは動かず、つまんだ点は同じ所に残る', () => {
    const box = { x: -10, y: -10, width: 20, height: 20 };
    const whole = wholeOf(box);
    expect(clampZoom({ x: 99, y: -99, scale: 0.1 }, box, 18)).toEqual({ x: 0, y: 0, scale: 1 });
    expect(clampZoom({ x: 99, y: -99, scale: 2 }, box, 18)).toEqual({ x: 5, y: -5, scale: 2 });
    const at = { x: 4, y: -2 };
    const near = zoomAt(whole, 2, at, box, 18);
    expect(near.scale).toBe(2);
    expect((at.x - near.x) * near.scale).toBeCloseTo(at.x - whole.x);
    expect((at.y - near.y) * near.scale).toBeCloseTo(at.y - whole.y);
    // 小さく見えている図ほど、大きくできる
    expect(zoomAt(whole, 1000, at, box, 18).scale).toBe(4);
    expect(zoomAt(whole, 1000, at, box, 2).scale).toBe(24);
  });
});
