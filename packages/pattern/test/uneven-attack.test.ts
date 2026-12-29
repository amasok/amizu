import { describe, expect, it } from 'vitest';
import {
  assemblePattern,
  drawPattern,
  parsePattern,
  type PartShape,
  type Pattern,
  ringPoint,
  shapePart,
} from '../src/index.ts';
import { contactAt, contains } from '../src/shape3d/surface.ts';

type Op = Record<string, unknown>;

/** 種を固定した乱数 (mulberry32) */
const random = (seed: number) => {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]) => items[int(0, items.length - 1)] as T;
  return { next, int, pick };
};
type Random = ReturnType<typeof random>;

const KINDS = ['sl', 'sc', 'hdc', 'dc', 'tr', 'popcorn'] as const;
const JOINS = ['sc', 'hdc', 'dc', 'tr'] as const;

/** 前の段の `uses` 目をちょうど使う段 */
const roundOps = (r: Random, uses: number, depth = 0): Op[] => {
  const ops: Op[] = [];
  let left = uses;
  while (left > 0) {
    const kind = r.int(0, 9);
    if (kind === 0 && left >= 2) {
      const n = r.int(2, Math.min(left, 6));
      ops.push({ together: n, st: r.pick(JOINS) });
      left -= n;
    } else if (kind === 1) {
      const n = r.int(1, Math.min(left, 4));
      ops.push({ skip: n });
      left -= n;
    } else if (kind === 2) {
      ops.push({
        same: Array.from({ length: r.int(1, 4) }, (_, i) => ({
          st: i === 0 ? r.pick(KINDS) : r.pick([...KINDS, 'ch'] as const),
          n: r.int(1, 3),
        })),
      });
      left -= 1;
    } else if (kind === 3) {
      ops.push({ st: 'inc' });
      left -= 1;
    } else if (kind === 4 && left >= 2) {
      ops.push({ st: 'dec' });
      left -= 2;
    } else if (kind === 5) {
      ops.push({ st: 'ch', n: r.int(1, 4) });
    } else if (kind === 6 && depth < 2 && left >= 4) {
      const times = r.int(2, 4);
      const each = Math.floor(left / times);
      if (each === 0) continue;
      ops.push({ repeat: times, ops: roundOps(r, each, depth + 1) });
      left -= each * times;
    } else {
      const n = r.int(1, Math.min(left, 8));
      ops.push({ st: r.pick(KINDS), n });
      left -= n;
    }
  }
  return ops.length > 0 ? ops : [{ st: 'ch', n: 1 }];
};

const makesOf = (ops: readonly Op[]): number =>
  ops.reduce((sum: number, op) => {
    if ('repeat' in op) return sum + (op['repeat'] as number) * makesOf(op['ops'] as Op[]);
    if ('same' in op) return sum + (op['same'] as { n: number }[]).reduce((a, b) => a + b.n, 0);
    if ('skip' in op) return sum;
    if ('together' in op) return sum + 1;
    if (op['st'] === 'inc') return sum + 2;
    if (op['st'] === 'dec') return sum + 1;
    return sum + (op['n'] as number);
  }, 0);

const startOf = (r: Random) => {
  const type = r.pick(['ring', 'ring', 'chain', 'chain-ring'] as const);
  if (type === 'ring') return { type };
  return { type, count: r.int(2, 20) };
};

const randomRounds = (r: Random, start: { type: string; count?: number }) => {
  const rounds: Op[][] = [];
  const count = r.int(1, 14);
  let previous = start.type === 'chain' ? 2 * (start.count ?? 0) : null;
  for (let i = 0; i < count; i += 1) {
    let ops: Op[];
    if (previous === null) ops = [{ st: r.pick(JOINS), n: r.int(1, 16) }];
    else {
      const mood = r.int(0, 7);
      if (mood === 0) ops = [{ st: 'sc', n: previous }];
      else if (mood === 1) ops = [{ st: 'ch', n: r.int(1, 8) }, { skip: previous }];
      else if (mood === 2 && previous >= 2) ops = [{ skip: previous - 1 }, { st: 'sc', n: 1 }];
      else if (mood === 3 && previous <= 100) ops = [{ repeat: previous, ops: [{ st: 'inc' }] }];
      else if (mood === 4 && previous % 2 === 0) {
        ops = [{ repeat: previous / 2, ops: [{ st: 'dec' }] }];
      } else ops = roundOps(r, previous);
    }
    const makes = makesOf(ops);
    if (makes < 1 || makes > 400) ops = [{ st: 'sc', n: previous ?? 6 }];
    rounds.push(ops);
    previous = makesOf(ops);
  }
  return rounds;
};

const part = (id: string, rounds: Op[][], more: Record<string, unknown> = {}) => ({
  id,
  name: id,
  start: { type: 'ring' },
  mode: 'spiral',
  stuffing: 'firm',
  rounds: rounds.map((ops) => ({ yarn: 'A', ops })),
  ...more,
});
const input = (
  parts: object[],
  accessories: object[] = [],
  gauge = { stitchMm: 5, roundMm: 5 },
) => ({
  schemaVersion: 1,
  gauge,
  yarns: [{ id: 'A', name: '赤', color: '#d02020' }],
  parts,
  accessories,
});
const parsed = (...args: Parameters<typeof input>): Pattern => {
  const result = parsePattern(input(...args));
  if (!result.ok) throw new Error(JSON.stringify(result.issues, null, 2));
  return result.pattern;
};
type Tube = PartShape & { form: 'tube' };
const tube = (rounds: Op[][], more?: Record<string, unknown>): Tube => {
  const shape = shapePart(parsed([part('p', rounds, more)]), 'p', { stitches: false });
  if (shape?.form !== 'tube') throw new Error('輪に編む部品ではない');
  return shape;
};

/** 数だけでできた所に、NaN や無限大があれば、その場所 */
const broken = (value: unknown, path = ''): string[] => {
  if (typeof value === 'number') return Number.isFinite(value) ? [] : [path];
  if (ArrayBuffer.isView(value)) {
    return (value as unknown as Float64Array).every(Number.isFinite) ? [] : [path];
  }
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, one]) => broken(one, `${path}.${key}`));
};

const cases = Array.from({ length: 1500 }, (_, seed) => {
  const r = random(seed + 1);
  const start = startOf(r);
  const rounds = randomRounds(r, start);
  const stuffing = r.pick(['firm', 'light', 'none'] as const);
  return { seed, start, rounds, stuffing };
});
const patternOf = ({ start, rounds, stuffing }: (typeof cases)[number]) => {
  const result = parsePattern(input([part('p', rounds, { start, stuffing })]));
  return result.ok ? result.pattern : null;
};

describe('乱数で作った編み図', () => {
  it('生成した編み図は、ほとんどが正しく、山のある段を多く含む', () => {
    const shapes = cases.flatMap((one) => {
      const pattern = patternOf(one);
      return pattern ? [shapePart(pattern, 'p', { stitches: false })] : [];
    });
    expect(shapes.length).toBeGreaterThan(cases.length * 0.95);
    const uneven = shapes.filter((shape) => shape?.form === 'tube' && shape.skin);
    expect(uneven.length).toBeGreaterThan(cases.length / 3);
  });

  it('NaN も例外も出ず、寸法は編んだ長さを超えず、床は 0', () => {
    const failures: string[] = [];
    for (const one of cases) {
      const pattern = patternOf(one);
      if (!pattern) continue;
      try {
        const [light, full] = [false, true].map((stitches) =>
          assemblePattern(pattern, { stitches }),
        );
        if (!light || !full) throw new Error('組み立てられない');
        const where = [...broken(light), ...broken(full)];
        if (where.length > 0) failures.push(`${String(one.seed)}: ${where.slice(0, 3).join()}`);
        expect(light.size).toEqual(full.size);
        expect(Math.abs(light.bounds.min[1])).toBeLessThan(1e-6);
        const counts = one.rounds.map(makesOf);
        // 目の横幅を全部足した長さと、いちばん高い段を積んだ長さ
        const limit =
          Math.max(...counts, 2 * (one.start.count ?? 0)) * 5 + one.rounds.length * 3 * 5 * 2;
        const { width, height, depth } = light.size;
        if (Math.max(width, height, depth) > limit) {
          failures.push(`${String(one.seed)}: ${JSON.stringify(light.size)} > ${String(limit)}`);
        }
      } catch (error) {
        failures.push(`${String(one.seed)}: ${String(error).slice(0, 200)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  // 粗い点で測るので、点の間のふくらみ (1 mm まで) は許す
  it('寸法は、輪郭のどの点も含む', () => {
    const failures: number[] = [];
    for (const one of cases) {
      const pattern = patternOf(one);
      const shape = pattern && shapePart(pattern, 'p', { stitches: false });
      if (shape?.form !== 'tube') continue;
      const points = shape.rings.flatMap((ring) =>
        Array.from({ length: 96 }, (_, i) => ringPoint(ring, i / 96)),
      );
      const isOut = (['x', 'y', 'z'] as const).some((axis, i) => {
        const values = points.map((point) => point[axis]);
        const size = [shape.size.width, shape.size.height, shape.size.depth][i] ?? 0;
        return Math.max(...values) - Math.min(...values) > size + 1;
      });
      if (isOut) failures.push(one.seed);
    }
    expect(failures).toEqual([]);
  });

  it('山のある部品に部品と付属品を付けても、値が決まり、床は 0', () => {
    for (const one of cases.slice(0, 300)) {
      const r = random(one.seed + 5000);
      const other = cases[one.seed + 300] ?? one;
      const round = () => r.int(1, one.rounds.length);
      const result = parsePattern(
        input(
          [
            part('p', one.rounds, { start: one.start, stuffing: one.stuffing }),
            part('q', other.rounds, {
              start: other.start,
              stuffing: other.stuffing,
              placements: [0, 90, -135].map((angle) => ({ to: 'p', round: round(), angle })),
            }),
          ],
          [
            {
              id: 'eye',
              kind: 'safety-eye',
              name: '目',
              placements: [{ to: 'p', round: round(), angle: r.int(-180, 180) }],
            },
          ],
        ),
      );
      if (!result.ok) continue;
      const [light, full] = [false, true].map((stitches) =>
        assemblePattern(result.pattern, { stitches }),
      );
      if (!light || !full) throw new Error('組み立てられない');
      expect(broken(light), String(one.seed)).toEqual([]);
      expect(light.size, String(one.seed)).toEqual(full.size);
      expect(light.pieces).toEqual(full.pieces);
      expect(light.accessories).toEqual(full.accessories);
      expect(Math.abs(light.bounds.min[1]), String(one.seed)).toBeLessThan(1e-6);
    }
  });

  it('絵が、例外なく描ける', () => {
    for (const one of cases.slice(0, 100)) {
      const pattern = patternOf(one);
      if (pattern) expect(() => drawPattern(pattern)).not.toThrow();
    }
  });
});

const sc = (n: number) => ({ st: 'sc', n });
const times = (repeat: number, ...ops: Op[]) => ({ repeat, ops });
const inc = { st: 'inc' };
const shell = (st: string, n: number) => ({ same: [{ st, n }] });
const scallop = [times(6, { skip: 2 }, shell('dc', 5), { skip: 2 }, sc(1))];
const hill = [
  { st: 'sl', n: 1 },
  { st: 'hdc', n: 1 },
  {
    same: [
      { st: 'dc', n: 1 },
      { st: 'tr', n: 2 },
    ],
  },
  {
    same: [
      { st: 'tr', n: 2 },
      { st: 'dc', n: 1 },
    ],
  },
  { st: 'hdc', n: 1 },
  sc(1),
];
const grow = (count: number): Op[][] => [
  [sc(6)],
  ...Array.from({ length: count - 1 }, (_, i) => [times(6, ...(i > 0 ? [sc(i)] : []), inc)]),
];
const plain = (count: number, stitches: number): Op[][] =>
  Array.from({ length: count }, () => [sc(stitches)]);
/** 鎖の両側に編む長円 */
const oval = (walls: number): Op[][] => [
  [sc(9), shell('sc', 3), sc(9), shell('sc', 2)],
  [sc(9), times(3, inc), sc(9), times(2, inc)],
  ...plain(walls, 28),
];
const chain = { start: { type: 'chain', count: 10 } };

describe('面の内と外', () => {
  it.each<[string, Op[][], Record<string, unknown>?]>([
    ['途中の貝殻', [...grow(6), ...plain(4, 36), scallop, ...plain(5, 36)]],
    [
      '長円の貝殻',
      [...oval(4), [times(4, { skip: 2 }, shell('dc', 5), { skip: 2 }, sc(2))]],
      chain,
    ],
    ['長円の片寄った増し目', [...oval(4), [sc(10), times(6, inc), sc(12)], ...plain(3, 34)], chain],
    [
      '長円の片側の高い目',
      [...oval(4), [sc(10), { st: 'tr', n: 8 }, sc(10)], ...plain(3, 28)],
      chain,
    ],
    ['裾の山と続き', [...grow(5), ...plain(7, 30), [times(5, ...hill)], ...plain(4, 50)]],
  ])('%s の、付ける点のすぐ内は中、すぐ外は外', (_, rounds, more) => {
    const shape = tube(rounds, more);
    const wrong: string[] = [];
    for (let round = 1; round < shape.rings.length; round += 1) {
      const [below, above] = [shape.rings[round - 1], shape.rings[round]];
      // 立っていて、十分に太い段だけを見る
      if (!below || !above || above.y - below.y < 2) continue;
      if (Math.min(below.radius, above.radius) < 5) continue;
      for (let angle = -180; angle < 180; angle += 7) {
        const { point, normal } = contactAt(shape, round, angle, 1);
        const at = (by: number) =>
          [
            point[0] + normal[0] * by,
            point[1] + normal[1] * by,
            point[2] + normal[2] * by,
          ] as const;
        if (!contains(shape, at(-0.6)) || contains(shape, at(0.6))) {
          wrong.push(`${String(round)} 段 ${String(angle)} 度`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('1 目や 1 段の違いで、形が飛ばない', () => {
  it.each([
    ['hdc', 1.5],
    ['dc', 2],
    ['tr', 3],
    ['sl', 0.4],
    ['popcorn', 2],
  ])('%s を 1 目ずつ増やしても、寸法の変化は目の高さの差まで', (st, height) => {
    const sizes = Array.from({ length: 37 }, (_, k) => {
      const last = [...(k ? [{ st, n: k }] : []), ...(k < 36 ? [sc(36 - k)] : [])];
      return tube([...grow(6), ...plain(4, 36), last]).size;
    });
    sizes.slice(1).forEach((size, i) => {
      for (const key of ['width', 'height', 'depth'] as const) {
        const delta = Math.abs(size[key] - (sizes[i]?.[key] ?? 0));
        expect(delta, `${String(i + 1)} 目 ${key}`).toBeLessThan(Math.abs(height - 1) * 5 + 0.5);
      }
    });
  });

  it('後の段が増えて、輪を粗く分けるようになっても、寸法は飛ばない', () => {
    const widths = [30, 31, 32, 33, 34].map(
      (count) => tube([...grow(6), scallop, ...plain(count - 1, 36)]).size.width,
    );
    widths.slice(1).forEach((width, i) => {
      expect(Math.abs(width - (widths[i] ?? 0))).toBeLessThan(1);
    });
  });
});
