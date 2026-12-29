import { describe, expect, it } from 'vitest';
import {
  type Assembly,
  assemblePattern,
  drawPattern,
  parsePattern,
  type Pattern,
  PICTURE_VIEWS,
  type Quaternion,
  ringPoint,
  shapePart,
  type Vec3,
} from '../src/index.ts';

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
  return { int, pick };
};
type Random = ReturnType<typeof random>;

const sc = (n: number): Op => ({ st: 'sc', n });
const grow = (count: number): Op[][] => [
  [sc(6)],
  ...Array.from({ length: count - 1 }, (_, i) => [
    { repeat: 6, ops: [...(i > 0 ? [sc(i)] : []), { st: 'inc' }] },
  ]),
];
const plain = (count: number, stitches: number) =>
  Array.from({ length: count }, () => [sc(stitches)]);

/** 低い目と高い目をくり返す段。ところどころ、1 目に何目も編み入れる */
const hillRound = (r: Random, stitches: number): Op[] => {
  const lobes = r.pick([1, 2, 3, 4, 5, 6].filter((n) => stitches % n === 0));
  const uses = stitches / lobes;
  const heights = ['sl', 'sc', 'hdc', 'dc', 'tr'];
  const ops = Array.from({ length: uses }, (_, i): Op => {
    const rise = Math.sin((Math.PI * (i + 0.5)) / uses);
    const st = heights[Math.round(rise * r.int(1, 4))] ?? 'sc';
    return r.int(0, 2) === 0 ? { same: [{ st, n: r.int(2, 4) }] } : { st, n: 1 };
  });
  return [{ repeat: lobes, ops }];
};

const part = (id: string, rounds: Op[][], more: object = {}) => ({
  id,
  name: id,
  start: { type: 'ring' } as object,
  mode: 'spiral',
  stuffing: 'firm',
  rounds: rounds.map((ops) => ({ yarn: 'A', ops })),
  ...more,
});
const randomPart = (r: Random, id: string, size: number, walls: number, more: object) => {
  const kind = r.pick(['ring', 'ring', 'ring', 'chain', 'chain-ring'] as const);
  const half = r.int(4, 14);
  const stitches = kind === 'chain' ? 2 * half : 6 * size;
  const rounds = kind === 'ring' ? grow(size) : [[sc(stitches)]];
  rounds.push(...plain(walls, stitches));
  if (r.int(0, 4) > 0) rounds.push(hillRound(r, stitches));
  const start =
    kind === 'ring'
      ? { type: kind }
      : { type: kind, count: kind === 'chain' ? half : Math.max(2, stitches) };
  return part(id, rounds, { start, stuffing: r.pick(['firm', 'light', 'none']), ...more });
};

const parsed = (parts: object[], gauge = { stitchMm: 5, roundMm: 5 }): Pattern => {
  const result = parsePattern({
    schemaVersion: 1,
    gauge,
    yarns: [{ id: 'A', name: '赤', color: '#d02020' }],
    parts,
    accessories: [],
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.pattern;
};

/**
 * 相手の端に部品を付けた、乱数の編み図。1 つの縁を 2 組で使う形は作らない。
 * `shape` は、胴と底、部品の鎖 A-B-C、両端に付ける筒、何個も作る部品
 */
const build = (seed: number) => {
  const r = random(seed);
  const size = r.int(2, 8);
  const near = () => (r.int(0, 2) === 0 ? Math.max(2, size + r.int(-2, 2)) : size);
  const to = (id: string, round: number, more: object = {}) => ({
    to: id,
    round,
    angle: r.pick([0, r.int(-180, 180), 90, 180, -180]),
    ...more,
  });
  const gauge = r.pick([
    { stitchMm: 5, roundMm: 5 },
    { stitchMm: 4, roundMm: 7 },
    { stitchMm: 9, roundMm: 3 },
  ]);
  const shape = r.pick(['pair', 'pair', 'chain', 'both-ends', 'counted'] as const);
  const a = randomPart(r, 'a', size, r.int(0, 10), r.pick([{}, { top: 'start' }]));
  const last = a.rounds.length;
  const b = randomPart(r, 'b', near(), r.int(0, 3) === 0 ? r.int(0, 8) : 0, {
    placements: [to('a', last)],
  });
  const parts: ReturnType<typeof part>[] = [a, b];
  if (shape === 'chain' && b.rounds.length > 1) {
    // b の編み始めは、a に付けた端とは別の縁 (1 段だけの部品は、1 段目が編み終わりになる)
    parts.push(randomPart(r, 'c', near(), r.int(0, 3), { placements: [to('b', 1)] }));
  } else if (shape === 'both-ends') {
    parts.push(randomPart(r, 'c', near(), r.int(0, 3), { placements: [to('a', 1)] }));
  } else if (shape === 'counted') {
    const hand = part('h', [...grow(3), ...plain(2, 18)]);
    Object.assign(a, {
      placements: [
        { to: 'h', round: 3, angle: 60 },
        { to: 'h', round: 3, angle: -60 },
      ],
    });
    parts.unshift(hand);
  }
  return { parts, gauge };
};

const turned = ([x, y, z, w]: Quaternion, [a, b, c]: Vec3): Vec3 => {
  const [tx, ty, tz] = [2 * (y * c - z * b), 2 * (z * a - x * c), 2 * (x * b - y * a)];
  return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx];
};
type End = 'start' | 'finish';
const rimOf = ({ shapes, pieces }: Assembly, index: number, end: End): Vec3[] => {
  const piece = pieces[index];
  const shape = shapes[piece?.shape ?? -1];
  const ring = shape?.form === 'tube' ? shape.rings.at(end === 'start' ? 0 : -1) : undefined;
  if (piece === undefined || ring === undefined) throw new Error('縁がない');
  return Array.from({ length: 360 }, (_, i): Vec3 => {
    const { x, y, z } = ringPoint(ring, i / 360);
    const [a, b, c] = turned(piece.quaternion, [x, y, z]);
    return [a + piece.position[0], b + piece.position[1], c + piece.position[2]];
  });
};
const gapOf = (a: readonly Vec3[], b: readonly Vec3[]) => {
  const far = (from: readonly Vec3[], to: readonly Vec3[]) =>
    Math.max(
      ...from.map(([x, y, z]) =>
        Math.min(...to.map(([u, v, w]) => (x - u) ** 2 + (y - v) ** 2 + (z - w) ** 2)),
      ),
    );
  return Math.sqrt(Math.max(far(a, b), far(b, a)));
};
/** 縫い合わせた組の、縁のすき間 */
const gaps = (pattern: Pattern, assembly: Assembly) =>
  assembly.pieces.flatMap((piece, index) => {
    const own = assembly.shapes[piece.shape];
    const owner = piece.parent === null ? undefined : assembly.pieces[piece.parent];
    const other = owner && assembly.shapes[owner.shape];
    const placement = pattern.parts[piece.shape]?.placements[piece.placement ?? -1];
    if (!placement || piece.parent === null || own?.form !== 'tube' || other?.form !== 'tube') {
      return [];
    }
    const attach = placement.attach ?? 'finish';
    const end =
      placement.round === pattern.parts[owner?.shape ?? -1]?.rounds.length ? 'finish' : 'start';
    if (!own.sewn?.[attach] || !other.sewn?.[end]) return [];
    return [gapOf(rimOf(assembly, index, attach), rimOf(assembly, piece.parent, end))];
  });

const broken = (value: unknown): boolean => {
  if (typeof value === 'number') return !Number.isFinite(value);
  if (ArrayBuffer.isView(value)) return !(value as Float64Array).every(Number.isFinite);
  return typeof value === 'object' && value !== null && Object.values(value).some(broken);
};

const SEEDS = Array.from({ length: 250 }, (_, i) => i + 1);

describe('乱数で作った、縁を縫い合わせる編み図', () => {
  it('NaN も例外も出ず、床は 0、寸法は輪郭を含み、縁にすき間がない', () => {
    const failures: string[] = [];
    let sewn = 0;
    for (const seed of SEEDS) {
      const { parts, gauge } = build(seed);
      const pattern = parsed(parts, gauge);
      const full = assemblePattern(pattern);
      const light = assemblePattern(pattern, { stitches: false });
      if (broken(full) || broken(light)) failures.push(`${String(seed)}: NaN`);
      expect(light.size, String(seed)).toEqual(full.size);
      expect(light.pieces, String(seed)).toEqual(full.pieces);
      expect(Math.abs(light.bounds.min[1]), String(seed)).toBeLessThan(1e-6);
      for (const shape of light.shapes) {
        if (shape.form !== 'tube' || !shape.sewn) continue;
        const points = shape.rings.flatMap((ring) =>
          Array.from({ length: 96 }, (_, i) => ringPoint(ring, i / 96)),
        );
        const sizes = [shape.size.width, shape.size.height, shape.size.depth];
        (['x', 'y', 'z'] as const).forEach((axis, i) => {
          const values = points.map((point) => point[axis]);
          if (Math.max(...values) - Math.min(...values) > (sizes[i] ?? 0) + 1) {
            failures.push(`${String(seed)}: ${shape.part} の寸法 ${axis}`);
          }
        });
      }
      for (const gap of gaps(pattern, light)) {
        sewn += 1;
        if (gap > 1.5) failures.push(`${String(seed)}: すき間 ${gap.toFixed(1)} mm`);
      }
    }
    expect(failures).toEqual([]);
    // 縫い合わせる組を、十分に試している
    expect(sewn).toBeGreaterThan(80);
  });

  it('沿わせなかった部品は、1 個だけ作った形と同じ', () => {
    for (const seed of SEEDS) {
      const { parts, gauge } = build(seed);
      const pattern = parsed(parts, gauge);
      for (const shape of assemblePattern(pattern, { stitches: false }).shapes) {
        if (shape.form === 'tube' && shape.sewn) continue;
        expect(shape, String(seed)).toEqual(shapePart(pattern, shape.part, { stitches: false }));
      }
    }
  });

  it('傾けた部品と、2 か所に付ける部品は、沿わせない', () => {
    for (const seed of SEEDS.slice(0, 120)) {
      const { parts, gauge } = build(seed);
      const [a, b] = ['a', 'b'].map((id) => parts.find((one) => one.id === id));
      if (!a || !b) throw new Error('部品がない');
      const own = { ...a, placements: [] };
      const to = { to: a.id, round: a.rounds.length, angle: 0 };
      for (const placements of [
        [{ ...to, tilt: 1 }],
        [to, { ...to, angle: 180 }],
        [to, { ...to, round: 1 }],
      ]) {
        const pattern = parsed([own, { ...b, placements }], gauge);
        const { shapes } = assemblePattern(pattern);
        expect(shapes, String(seed)).toEqual(['a', b.id].map((id) => shapePart(pattern, id)));
      }
    }
  });

  it('1 つの縁に 2 つ付けたら、後のほうは沿わせない', () => {
    for (const seed of SEEDS.slice(0, 120)) {
      const { parts, gauge } = build(seed);
      const [a, b] = ['a', 'b'].map((id) => parts.find((one) => one.id === id));
      if (!a || !b) throw new Error('部品がない');
      const second = { ...b, id: 'd', name: 'd' };
      const pattern = parsed([{ ...a, placements: [] }, b, second], gauge);
      const shape = assemblePattern(pattern).shapes[2];
      expect(shape, String(seed)).toEqual(shapePart(pattern, 'd'));
    }
  });

  it('どの向きの絵も、例外なく描ける', () => {
    for (const seed of SEEDS.slice(0, 40)) {
      const { parts, gauge } = build(seed);
      const pattern = parsed(parts, gauge);
      for (const { name } of PICTURE_VIEWS) {
        expect(drawPattern(pattern, undefined, name), String(seed)).toMatchObject({
          width: 360,
          height: 360,
        });
      }
    }
  });
});
