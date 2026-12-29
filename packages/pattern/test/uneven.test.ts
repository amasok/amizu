import { describe, expect, it } from 'vitest';
import {
  assemblePattern,
  drawPattern,
  parsePattern,
  type PartShape,
  type Pattern,
  ringPoint,
  shapePart,
  STITCHES,
} from '../src/index.ts';
import { finenessOf } from '../src/picture/mesh.ts';
import { contactAt, contains } from '../src/shape3d/surface.ts';

const sc = (n: number) => ({ st: 'sc', n });
const one = (st: string) => ({ st, n: 1 });
const both = (st: string) => ({ same: [{ st, n: 2 }] });
const times = (repeat: number, ...ops: unknown[]) => ({ repeat, ops });
const inc = { st: 'inc' };
const dec = { st: 'dec' };

/** 6 目を拾って 10 目にする山。真ん中の 4 目がいちばん高い */
const hill = [
  one('sl'),
  one('hdc'),
  { same: [one('dc'), { st: 'tr', n: 2 }] },
  { same: [{ st: 'tr', n: 2 }, one('dc')] },
  one('hdc'),
  sc(1),
];
const grow = (count: number) => [
  [sc(6)],
  ...Array.from({ length: count - 1 }, (_, i) => [times(6, ...(i > 0 ? [sc(i)] : []), inc)]),
];
const plain = (count: number, stitches: number) =>
  Array.from({ length: count }, () => [sc(stitches)]);

type Extra = { stuffing?: string; top?: string; start?: object; placements?: object[] };
const part = (id: string, rounds: unknown[][], more: Extra = {}) => ({
  id,
  name: id,
  start: { type: 'ring' },
  mode: 'spiral',
  stuffing: 'firm',
  rounds: rounds.map((ops) => ({ yarn: 'A', ops })),
  ...more,
});
const parsed = (parts: object[], accessories: object[] = []): Pattern => {
  const result = parsePattern({
    schemaVersion: 1,
    gauge: { stitchMm: 5, roundMm: 5 },
    yarns: [{ id: 'A', name: '赤', color: '#d02020' }],
    parts,
    accessories,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues, null, 2));
  return result.pattern;
};
const tubeOf = (rounds: unknown[][], more?: Extra): PartShape & { form: 'tube' } => {
  const shape = shapePart(parsed([part('p', rounds, more)]), 'p');
  if (shape?.form !== 'tube') throw new Error('輪に編む部品ではない');
  return shape;
};
const DISC = [...grow(5), [times(5, ...hill)]];
const DOME = [...grow(5), ...plain(7, 30), [times(5, ...hill)]];

/** 輪の終わりから `back` 番目の、編み始めからの割合ごとの、軸からの距離と高さ */
const outline = ({ rings }: PartShape & { form: 'tube' }, steps = 200, back = 1) => {
  const ring = rings.at(-back);
  if (ring === undefined) throw new Error('輪がない');
  return Array.from({ length: steps }, (_, i) => {
    const { x, y, z } = ringPoint(ring, 0.75 + i / steps);
    return { away: Math.hypot(x, z), y };
  });
};
/** まわりより遠い所の数。`least` より浅い凹みは数えない */
const hillsIn = (values: readonly number[], least = 0.5) => {
  const from = values.indexOf(Math.min(...values));
  let [count, low, high, isUp] = [0, Infinity, -Infinity, true];
  for (let i = 0; i <= values.length; i += 1) {
    const value = values[(from + i) % values.length] ?? 0;
    if (isUp) {
      high = Math.max(high, value);
      if (value < high - least) [count, isUp, low] = [count + 1, false, value];
    } else {
      low = Math.min(low, value);
      if (value > low + least) [isUp, high] = [true, value];
    }
  }
  return count;
};
const awaysOf = (shape: PartShape & { form: 'tube' }, back?: number) =>
  outline(shape, 200, back).map(({ away }) => away);

describe('高さと増減が偏る段', () => {
  it('平らな円の縁は、5 つの山のある形になる', () => {
    const disc = tubeOf(DISC, { stuffing: 'none' });
    const aways = awaysOf(disc);
    expect(hillsIn(aways)).toBe(5);
    // 引き抜き編みの所は 1 段も広がらず、長々編みの所は 2 段分より外へ出る
    const before = disc.rings.at(-2)?.radius ?? 0;
    expect(Math.min(...aways) - before).toBeLessThan(5);
    expect(Math.max(...aways) - before).toBeGreaterThan(12);
    expect(disc.size.height).toBeCloseTo(disc.thickness, 1);
  });

  it('山の頂点は、編み入れた高い目の所に来る', () => {
    const aways = awaysOf(tubeOf(DISC, { stuffing: 'none' }));
    for (const hillAt of [0, 1, 2, 3, 4]) {
      const own = aways.slice(hillAt * 40, (hillAt + 1) * 40);
      const top = (own.indexOf(Math.max(...own)) / 40) * 10;
      // 10 目のうち、4〜7 目めが長々編み
      expect(top).toBeGreaterThanOrEqual(3);
      expect(top).toBeLessThanOrEqual(7);
    }
  });

  it('山の数は、くり返しの数で決まる', () => {
    const petals = (count: number) => {
      const rounds = [
        [sc(count)],
        [times(count, inc)],
        [times(count, one('sl'), { same: [one('hdc'), one('dc'), one('dc'), one('hdc')] })],
      ];
      return hillsIn(awaysOf(tubeOf(rounds, { stuffing: 'none' })));
    };
    expect([3, 5, 6, 8].map(petals)).toEqual([3, 5, 6, 8]);
  });

  it('ドームの裾は、5 か所だけが外と、編み進む向きへ張り出す', () => {
    const dome = tubeOf(DOME);
    const edge = outline(dome);
    expect(hillsIn(edge.map(({ away }) => away))).toBe(5);
    expect(hillsIn(edge.map(({ y }) => y))).toBe(5);
    const wall = dome.rings.at(-3)?.radius ?? 0;
    const [far, near] = [Math.max, Math.min].map((pick) => pick(...edge.map(({ away }) => away)));
    expect((far ?? 0) - wall).toBeGreaterThan(8);
    expect(Math.abs((near ?? 0) - wall)).toBeLessThan(3);
    // いちばん外の所は、いちばん内の所より先まで伸びる
    const at = (away: number | undefined) => edge.find((point) => point.away === away)?.y ?? 0;
    expect(at(far) - at(near)).toBeGreaterThan(4);
  });

  it('増し目を片側に集めると、その側だけがふくらむ', () => {
    const rounds = [...grow(4), ...plain(2, 24), [sc(9), times(6, inc), sc(9)]];
    const shape = tubeOf(rounds);
    const [below, above] = [shape.rings.at(-2), shape.rings.at(-1)];
    if (!below || !above) throw new Error();
    // 編み始めは背中側なので、段の真ん中は正面
    const grown = (u: number) => {
      const [a, b] = [ringPoint(below, u), ringPoint(above, u)];
      return Math.hypot(b.x, b.z) - Math.hypot(a.x, a.z);
    };
    expect(grown(0.25)).toBeGreaterThan(grown(0.75) + 2);
  });

  it('前の段の増し目で目の番号がずれても、山は同じ目の上に残る', () => {
    // 山の後の段は、段の前半だけで増やす
    const after = [...DISC, [times(5, sc(3), inc), sc(30)]];
    const first = awaysOf(tubeOf(DISC, { stuffing: 'none' }));
    const next = awaysOf(tubeOf(after, { stuffing: 'none' }));
    const lowest = (values: number[], from: number, to: number) => {
      const own = values.slice(from * values.length, to * values.length);
      return from + own.indexOf(Math.min(...own)) / values.length;
    };
    // 3 つ目の山の前 (50 目の 21 目め) は、増し目の後は 55 目の 26 目めになる
    expect(Math.abs(lowest(first, 0.3, 0.5) * 50 - 20.5)).toBeLessThan(1.5);
    expect(Math.abs(lowest(next, 0.35, 0.55) * 55 - 25.5)).toBeLessThan(1.5);
  });
});

describe('むらのない段', () => {
  const lobesIn = (rounds: unknown[][], more?: Extra) =>
    tubeOf(rounds, more).rings.filter(({ lobes }) => lobes).length;

  it.each([
    ['球', [...grow(6), ...plain(5, 36), [times(6, sc(4), dec)], [times(6, sc(3), dec)]]],
    ['始まりをずらした増し目', [...grow(5), [sc(2), inc, times(5, sc(4), inc), sc(2)]]],
    ['3 か所の増し目', [[sc(6)], [times(3, sc(1), inc)], [times(3, sc(2), inc)]]],
    ['どの目も増やす段', [[sc(6)], [times(6, inc)], [times(12, inc)]]],
    ['そろった長編み', [...grow(3), [times(18, one('dc'), one('ch'))]]],
    ['玉編みを混ぜた段', [...grow(4), [times(6, sc(3), one('popcorn'))]]],
    ['細かい交互の段', [...grow(4), [times(12, sc(1), one('dc'))]]],
  ])('%s は、どこも同じ丸さのまま', (_, rounds) => {
    expect(lobesIn(rounds)).toBe(0);
  });

  it('鎖の両側に編む長円の、両端の増し目では、形を変えない', () => {
    const start = { type: 'chain', count: 10 };
    const rounds = [
      [sc(9), { same: [sc(3)] }, sc(9), both('sc')],
      [sc(9), times(3, inc), sc(9), times(2, inc)],
    ];
    expect(lobesIn(rounds, { start, stuffing: 'none' })).toBe(0);
  });

  it('球と長円の寸法は、山を付ける前と同じ', () => {
    const ball = [...grow(6), ...plain(6, 36), ...[4, 3, 2, 1].map((n) => [times(6, sc(n), dec)])];
    const oval = [
      [sc(16)],
      [sc(7), inc, sc(7), inc],
      [sc(6), times(3, inc), sc(6), times(3, inc)],
      ...plain(2, 24),
      [sc(8), times(4, dec), sc(8)],
    ];
    const start = { type: 'chain', count: 8 };
    const sizes = [tubeOf(ball).size, tubeOf(oval, { start }).size];
    expect(sizes.map(({ width, height }) => [width, height])).toEqual([
      [expect.closeTo(57.78, 1), expect.closeTo(60.64, 1)],
      [expect.closeTo(47.37, 1), expect.closeTo(23.64, 1)],
    ]);
  });

  it('1 目だけ高さを変えても、形はわずかしか変わらない', () => {
    const [even, odd] = [[sc(36)], [sc(17), one('hdc'), sc(18)]].map((last) =>
      tubeOf([...grow(6), ...plain(6, 36), last]),
    );
    if (!even || !odd) throw new Error();
    expect(Math.abs(odd.size.height - even.size.height)).toBeLessThan(2);
    expect(Math.abs(odd.size.width - even.size.width)).toBeLessThan(1);
  });

  it('増し目を少しずつ集めても、形が飛ばない', () => {
    // 6 つの増し目の間を、1 目ずつ詰める
    const widths = [5, 4, 3, 2, 1, 0].map((gap) => {
      const packed = times(6, ...(gap > 0 ? [sc(gap)] : []), inc);
      const rest = 36 - 6 * (gap + 1);
      const round = rest > 0 ? [packed, sc(rest)] : [packed];
      return Math.max(...awaysOf(tubeOf([...grow(6), ...plain(4, 36), round])));
    });
    widths.slice(1).forEach((width, i) => {
      expect(Math.abs(width - (widths[i] ?? 0))).toBeLessThan(3);
    });
  });
});

describe('張り出しの後と、付けるもの', () => {
  it('後に続く段では、だんだん丸に戻る', () => {
    const rangeAt = (count: number) => {
      const aways = awaysOf(tubeOf([...DOME, ...plain(count, 50)]));
      return Math.max(...aways) - Math.min(...aways);
    };
    const ranges = [0, 2, 5, 10].map(rangeAt);
    expect(ranges).toEqual(ranges.toSorted((a, b) => b - a));
    expect(ranges.at(-1)).toBeLessThan(1.5);
  });

  it('山の後に減らして閉じると、ずれも小さくなり、底が割れない', () => {
    const closing = [[times(25, dec)], [times(12, dec), sc(1)], [times(6, dec), sc(1)]];
    const { rings } = tubeOf([...DOME, ...closing, [times(3, dec), sc(1)]]);
    const last = rings.at(-1);
    const { low, high } = last?.lobes ?? { low: 0, high: 0 };
    expect(high - low).toBeLessThan(0.5 * (last?.radius ?? 0));
  });

  it('まっすぐな所が縮む長円でも、付ける点の内と外が合う', () => {
    const start = { type: 'chain', count: 20 };
    const rounds = [
      ...plain(3, 40),
      [times(20, dec)],
      [times(10, dec)],
      ...plain(2, 10),
      [sc(2), { st: 'tr', n: 6 }, sc(2)],
    ];
    const shape = tubeOf(rounds, { start });
    for (const round of [3, 4, 5]) {
      for (const angle of [0, 45, 70, 90, 110]) {
        const { point, normal } = contactAt(shape, round, angle, 1);
        const isInside = (by: number) =>
          contains(shape, [
            point[0] + normal[0] * by,
            point[1] + normal[1] * by,
            point[2] + normal[2] * by,
          ]);
        expect([isInside(-1), isInside(1)], `${String(round)} 段 ${String(angle)} 度`).toEqual([
          true,
          false,
        ]);
      }
    }
  });

  it('面の上の点は、新しい輪郭の上にある。その内と外を見分ける', () => {
    const shape = tubeOf([...DOME, ...plain(3, 50)]);
    for (const round of [12, 13, 14, 15]) {
      for (const angle of [0, 20, 45, 90, 135, 179]) {
        const { point, normal } = contactAt(shape, round, angle, 1);
        const move = (by: number) =>
          [
            point[0] + normal[0] * by,
            point[1] + normal[1] * by,
            point[2] + normal[2] * by,
          ] as const;
        expect(Math.hypot(...normal)).toBeCloseTo(1, 6);
        expect(contains(shape, move(-0.6)), `${String(round)} 段 ${String(angle)} 度`).toBe(true);
        expect(contains(shape, move(0.6)), `${String(round)} 段 ${String(angle)} 度`).toBe(false);
        expect(Math.atan2(point[0], point[2])).toBeCloseTo((angle * Math.PI) / 180, 6);
      }
    }
  });

  it('長円の部品でも、付ける点は角度の向きにある', () => {
    const rounds = [[sc(40)], [sc(40)], [times(4, sc(3), both('tr'), both('tr'), sc(5))]];
    const shape = tubeOf(rounds, { start: { type: 'chain', count: 20 }, stuffing: 'none' });
    expect(shape.rings.at(-1)?.lobes).toBeDefined();
    expect(shape.rings.at(-1)?.straight).toBeGreaterThan(0);
    for (const angle of [0, 30, 60, 90, 150]) {
      const { point } = contactAt(shape, 3, angle, 1);
      expect(Math.atan2(point[0], point[2])).toBeCloseTo((angle * Math.PI) / 180, 2);
    }
  });

  it.each([DISC, DOME, [...DOME, ...plain(4, 50)]])(
    '寸法と床の高さが、輪郭と目の位置に合う',
    (...rounds) => {
      const pattern = parsed([part('p', rounds, { top: 'start' })]);
      const [light, full] = [false, true].map((stitches) => assemblePattern(pattern, { stitches }));
      if (!light || !full) throw new Error();
      expect(light.size).toEqual(full.size);
      expect(light.bounds.min[1]).toBeCloseTo(0, 6);
      const [shape] = full.shapes;
      if (shape?.form !== 'tube' || !shape.stitches) throw new Error();
      const xs = shape.rings.flatMap((ring) =>
        Array.from({ length: 96 }, (_, i) => ringPoint(ring, i / 96).x),
      );
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(shape.size.width, 0);
      const farthest = Math.max(...shape.rings.flatMap((_, i) => awaysOf(shape, i + 1)));
      const { positions, sizes, count } = shape.stitches;
      for (let i = 0; i < count; i += 1) {
        const [x = 0, , z = 0] = positions.subarray(3 * i, 3 * i + 3);
        expect(Math.hypot(x, z)).toBeLessThan(farthest + 0.5);
        expect(sizes[3 * i]).toBeGreaterThan(0);
      }
    },
  );

  it('高い目ほど、軸から遠くに置く', () => {
    const { stitches } = tubeOf(DISC, { stuffing: 'none' });
    if (!stitches) throw new Error();
    const tipsOf = (st: (typeof STITCHES)[number]) =>
      Array.from(stitches.kinds.keys())
        .filter((i) => stitches.rounds[i] === 6 && STITCHES[stitches.kinds[i] ?? 0] === st)
        .map((i) => {
          const [x = 0, , z = 0] = stitches.positions.subarray(3 * i, 3 * i + 3);
          return Math.hypot(x, z) + (stitches.sizes[3 * i + 1] ?? 0) / 2;
        });
    expect(Math.min(...tipsOf('tr'))).toBeGreaterThan(Math.max(...tipsOf('hdc')));
    expect(Math.min(...tipsOf('hdc'))).toBeGreaterThan(Math.max(...tipsOf('sl')));
  });

  it('張り出した段に部品と付属品を付けても、数がそろい、値が決まる', () => {
    const pattern = parsed(
      [
        part('p', DOME, { top: 'start' }),
        part('base', DISC, { stuffing: 'none', placements: [{ to: 'p', round: 13, angle: 0 }] }),
        part('arm', [[sc(6)], ...plain(6, 6)], {
          stuffing: 'light',
          placements: [0, 45, 90].map((angle) => ({ to: 'p', round: 13, angle })),
        }),
        part('petal', DISC, { placements: [{ to: 'p', round: 8, angle: 0 }] }),
      ],
      [
        {
          id: 'eye',
          kind: 'safety-eye',
          name: '目',
          sizeMm: 6,
          placements: [{ to: 'p', round: 13, angle: 45 }],
        },
      ],
    );
    const { shapes, pieces, accessories, size, bounds } = assemblePattern(pattern);
    expect(pieces).toHaveLength(6);
    expect(accessories).toHaveLength(1);
    // 付ける点は、段の始めと終わりの輪の間にある
    const [shape] = shapes;
    if (shape?.form !== 'tube') throw new Error();
    const place = accessories[0]?.position ?? [0, 0, 0];
    const ways = shape.rings.slice(12, 14).map((ring) => {
      const { x, z } = ringPoint(ring, 0.125);
      return Math.hypot(x, z);
    });
    expect(Math.hypot(place[0], place[2])).toBeCloseTo(((ways[0] ?? 0) + (ways[1] ?? 0)) / 2, 0);
    const numbers = [
      ...pieces.flatMap(({ position, quaternion }) => [...position, ...quaternion]),
      ...accessories.flatMap(({ position, quaternion }) => [...position, ...quaternion]),
      ...Object.values(size),
    ];
    expect(numbers.every(Number.isFinite)).toBe(true);
    expect(bounds.min[1]).toBeCloseTo(0, 6);
  });
});

describe('絵', () => {
  it('山のある段が続く部品は、輪を粗く分けて、点の数を抑える', () => {
    const scallops = [times(6, { skip: 2 }, { same: [{ st: 'dc', n: 5 }] }, { skip: 2 }, sc(1))];
    const samplesIn = (count: number) =>
      tubeOf([...grow(6), ...Array.from({ length: count }, () => scallops)]).rings.at(-1)?.lobes
        ?.out.length;
    expect(samplesIn(2)).toBe(48);
    expect(samplesIn(150)).toBe(24);
  });

  it('山のある部品だけ、輪を細かく分ける', () => {
    expect(finenessOf(tubeOf(DISC))).toBe(2);
    expect(finenessOf(tubeOf(grow(6)))).toBe(1);
  });

  it('平らな円の絵に、山が出る', () => {
    const picture = drawPattern(parsed([part('p', DISC, { stuffing: 'none' })]));
    if (picture === null) throw new Error();
    const cell = picture.width / 3;
    const isDrawn = (x: number, y: number) =>
      picture.rows[Math.round(y) * (picture.width + 1) + Math.round(x) + 1] !== 0;
    // 見出しの文字に掛からない、正面のこまの下半分で、縁までの距離を測る
    const reach = (degrees: number) => {
      const angle = (degrees * Math.PI) / 180;
      let r = 0;
      while (r < cell / 2 - 2) {
        if (!isDrawn(cell / 2 + r * Math.cos(angle), cell / 2 + r * Math.sin(angle))) break;
        r += 0.5;
      }
      return r;
    };
    const reaches = Array.from({ length: 37 }, (_, i) => reach(i * 5));
    expect(Math.max(...reaches) / Math.min(...reaches)).toBeGreaterThan(1.25);
  });
});
