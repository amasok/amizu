import { describe, expect, it } from 'vitest';
import { assemblePattern, parsePattern, type Pattern, ringPoint, shapePart } from '../src/index.ts';
import { solveRings } from '../src/shape3d/profile.ts';

type Gauge = readonly [stitchMm: number, roundMm: number];

const sc = (n: number) => ({ st: 'sc', n });
const both = (st: string) => ({ same: [{ st, n: 2 }] });
const times = (repeat: number, ...ops: unknown[]) => ({ repeat, ops });
/** わから、1 段に `step` 目ずつ、`count` 段まで増やす */
const widen = (step: number, count: number, st = 'sc') =>
  Array.from({ length: count }, (_, i) => {
    if (i === 0) return [{ st, n: step }];
    return [times(step, ...(i > 1 ? [{ st, n: i - 1 }] : []), both(st))];
  });
const plain = (count: number, stitches: number) =>
  Array.from({ length: count }, () => [sc(stitches)]);
/** 9 目を拾って 13 目にする山を 4 つ */
const hills = [
  times(
    4,
    sc(1),
    { st: 'hdc', n: 1 },
    both('dc'),
    both('tr'),
    both('tr'),
    both('dc'),
    { st: 'hdc', n: 1 },
    sc(2),
  ),
];
const DOME = [...widen(6, 6), ...plain(6, 36)];

const part = (id: string, rounds: unknown[][], more: object = {}) => ({
  id,
  name: id,
  start: { type: 'ring' },
  mode: 'spiral',
  stuffing: 'none',
  rounds: rounds.map((ops) => ({ yarn: 'A', ops })),
  ...more,
});
const parsed = ([stitchMm, roundMm]: Gauge, parts: object[]): Pattern => {
  const result = parsePattern({
    schemaVersion: 1,
    gauge: { stitchMm, roundMm },
    yarns: [{ id: 'A', name: '赤', color: '#d02020' }],
    parts,
    accessories: [],
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues, null, 2));
  return result.pattern;
};
const tubeOf = (gauge: Gauge, rounds: unknown[][]) => {
  const shape = shapePart(parsed(gauge, [part('p', rounds)]), 'p');
  if (shape?.form !== 'tube') throw new Error('輪に編む部品ではない');
  return shape;
};
/** 編み始めから編み終わりまでの高さ。編み地の厚みは入れない */
const riseOf = (...args: Parameters<typeof tubeOf>) => tubeOf(...args).rings.at(-1)?.y ?? NaN;

const GAUGES: Gauge[] = [
  [5, 5],
  [4.2, 4.5],
  [3.8, 3.3],
  [3.8, 4.5],
  [5, 4.8],
  [7.1, 6.9],
];

describe('平らになる増し方の円', () => {
  it.each(GAUGES)('%d × %d mm でも平らになり、半径は目数どおり', (...gauge) => {
    for (const rounds of [widen(6, 6), widen(6, 16), widen(12, 3, 'dc')]) {
      expect(riseOf(gauge, rounds)).toBeLessThan(0.01);
    }
    if (gauge[0] <= gauge[1]) {
      const radius = tubeOf(gauge, widen(6, 6)).rings.at(-1)?.radius;
      expect(radius).toBeCloseTo((36 * gauge[0]) / (2 * Math.PI), 6);
    }
  });

  it('縦長の目で 7 目ずつ増やしても、半径は 6 目ずつの円より小さくならない', () => {
    const radiusOf = (step: number) => tubeOf([4.2, 4.5], widen(step, 6)).rings.at(-1)?.radius ?? 0;
    expect(radiusOf(7)).toBeGreaterThan(radiusOf(6) + 1);
    expect(riseOf([4.2, 4.5], widen(7, 6))).toBeLessThan(0.01);
  });

  it('綿を入れたてっぺんと底も、増減の段を目の幅の高さで編んだ形とほぼ同じ丈になる', () => {
    for (const [stitchMm, roundMm] of [
      [4.2, 4.5],
      [3.8, 4.5],
    ] as const) {
      const growing = [6, 12, 18, 24, 30, 36];
      const wall = Array.from({ length: 6 }, () => 36);
      const counts = {
        円: growing,
        ドーム: [...growing, ...wall],
        球: [...growing, ...wall, 30, 24, 18, 12, 6],
      };
      for (const stuffing of ['firm', 'light'] as const) {
        for (const [name, own] of Object.entries(counts)) {
          const topOf = (changing: number) => {
            const rounds = own.map((count, i) => ({
              count,
              height: count === own[i - 1] ? roundMm : changing,
            }));
            const part = { start: { type: 'ring' }, stuffing } as const;
            return solveRings(part, rounds, { stitchMm, roundMm }).at(-1)?.y ?? NaN;
          };
          // 立ち上がりの角の段は、隣とならして緩い傾きになるので、縮まずに斜めに立つ。
          // 角 1 つにつき、1 段の半分までの差は残る。角のない円は、ほぼ同じになる
          const most = { 円: 0.5, ドーム: roundMm / 2, 球: roundMm }[name] ?? 0;
          const extra = topOf(roundMm) - topOf(stitchMm);
          expect(extra, name).toBeGreaterThan(-0.01);
          expect(extra, name).toBeLessThan(most);
        }
      }
    }
  });
});

describe('平らにならない増し方', () => {
  it.each([3, 4])('1 段に %d 目ずつの円すいは、段の高さのまま立つ', (step) => {
    for (const [stitchMm, roundMm] of GAUGES) {
      const slope = (step * stitchMm) / (2 * Math.PI * roundMm * 0.95);
      expect(riseOf([stitchMm, roundMm], widen(step, 6))).toBeCloseTo(
        6 * roundMm * Math.sqrt(1 - slope ** 2),
        6,
      );
    }
  });

  it.each(GAUGES)('%d × %d mm で増し方を増やすほど低くなり、途中で飛ばない', (...gauge) => {
    const [stitchMm, roundMm] = gauge;
    // 1 段に増やす目を、3 目から 8 目まで 0.05 目ずつ変える
    const rises = Array.from({ length: 101 }, (_, i) => {
      const rounds = Array.from({ length: 6 }, (_, k) => ({
        count: (k + 1) * (3 + i / 20),
        height: roundMm,
      }));
      const part = { start: { type: 'ring' }, stuffing: 'none' } as const;
      return solveRings(part, rounds, { stitchMm, roundMm }).at(-1)?.y ?? NaN;
    });
    rises.slice(1).forEach((rise, i) => {
      const drop = (rises[i] ?? NaN) - rise;
      // 平らな所では、高さの 0 に 1e-7 mm ほどの丸めの誤差が出る
      expect(drop).toBeGreaterThan(-1e-5);
      // 平らになる間際は、わずかな差で寝る。それでも 1 段の高さより飛ばない
      expect(drop).toBeLessThan(roundMm);
    });
    expect(rises.at(-1)).toBeLessThan(0.01);
  });

  it('1 目だけ高さを変えた増し目の段も、形はわずかしか変わらない', () => {
    // 高さの違う目があると、段の長さは、場所ごとの向きの平均から決まる
    const last = (st: string) => [times(4, sc(5), both('sc')), sc(4), both('sc'), { st, n: 1 }];
    const [even, odd] = ['sc', 'hdc'].map((st) => riseOf([4.2, 4.5], [...widen(5, 6), last(st)]));
    expect(Math.abs((even ?? NaN) - (odd ?? NaN))).toBeLessThan(1);
  });

  it('極端に縦長のゲージは、平らにしない', () => {
    expect(riseOf([3, 6], widen(6, 6))).toBeGreaterThan(20);
    expect(riseOf([3.76, 5], widen(6, 6))).toBeLessThan(0.01);
  });
});

describe('山のある縁と、縫い合わせ', () => {
  it('山のある平らな円も、縦長の目で平らなまま', () => {
    const { rings } = tubeOf([4.2, 4.5], [...widen(6, 6), hills]);
    const edge = rings.at(-1);
    if (edge?.lobes === undefined) throw new Error('山がない');
    const ys = Array.from({ length: 96 }, (_, i) => ringPoint(edge, i / 96).y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(0.5);
    expect(Math.max(...ys)).toBeLessThan(0.5);
  });

  it('縫い付けた平らな底は、作品の丈を伸ばさない', () => {
    for (const rim of [[], [hills]]) {
      const body = part('body', [...DOME, ...rim], { stuffing: 'firm', top: 'start' });
      const base = part('base', widen(6, 6), {
        placements: [{ to: 'body', round: 12 + rim.length, angle: 0 }],
      });
      const [alone, sewn] = [[body], [body, base]].map(
        (parts) => assemblePattern(parsed([4.2, 4.5], parts)).size.height,
      );
      expect(Math.abs((sewn ?? NaN) - (alone ?? NaN))).toBeLessThan(2);
    }
  });
});
