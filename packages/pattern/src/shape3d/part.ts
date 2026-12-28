import { expandPart, findPart, type ExpandedStitch } from '../expand.ts';
import { STITCHES, type Op, type Part, type Pattern } from '../schema.ts';
import { roundSize, solveRings, STITCH_HEIGHTS, type Gauge, type Ring } from './profile.ts';
import { cross, scale, add, toQuaternion, type Vec3 } from './vector.ts';

/**
 * 往復に編む部品の、段の終わりの線。`rows[0]` は編み始め。
 * `sweep` が 0 なら、高さ `y` にある長さ `width` のまっすぐな線で、中心は `shift`。
 * わから往復に編む部品は扇になる。編み始めから `y` 離れた、角度 `sweep` (ラジアン) の弧
 */
export type Row = { y: number; width: number; shift: number; sweep: number };

/** 1 目ずつの置き方。同じ番号の値を組にして使う。位置と向きは、部品の中の座標 */
export type StitchSet = {
  count: number;
  /** 目の中心。1 目に x・y・z の 3 つ */
  positions: Float32Array;
  /** 1 目に x・y・z・w の 4 つ。目の x は横、y は目の頭の向き、z は表の向き */
  quaternions: Float32Array;
  /** 1 目に、横・高さ・厚みの 3 つ (mm) */
  sizes: Float32Array;
  /** `STITCHES` の番号 */
  kinds: Uint8Array;
  /** `pattern.yarns` の番号 */
  yarns: Uint8Array;
  /** 段。1 から数える */
  rounds: Uint16Array;
  /** 0: 1 目に 1 目、1: 増し目 (隣と同じ目に編み入れる)、2: 減らし目 */
  changes: Uint8Array;
};

export type Size = { height: number; width: number; depth: number };

type Common = {
  part: string;
  /** 目の数。`stitches` を省いたときも入る */
  stitchCount: number;
  /** 編み地の厚み。形の面は、編み地の外側 */
  thickness: number;
  /** 編み進む向きを縦にして立てたときの寸法 (mm) */
  size: Size;
  stitches: StitchSet | null;
};
/**
 * 部品 1 つの形。編み始めの中心が原点で、y の向きに編み進む。
 * `tube` は輪に編む部品、`sheet` は往復に編む平らな部品 (表は z の向き)
 */
export type PartShape =
  (Common & { form: 'tube'; rings: Ring[] }) | (Common & { form: 'sheet'; rows: Row[] });

/** 断面を一回りする長さに対する位置 `u` の点と、外の向き。u = 0 は x の端で、正面 (z)、x の反対の端の順に回る */
export const ringPoint = ({ radius, straight }: Ring, u: number) => {
  const half = straight / 2;
  const arc = Math.PI * radius;
  let left = (u - Math.floor(u)) * 2 * (straight + arc);
  const corner = (center: number, angle: number) => ({
    x: center + radius * Math.cos(angle),
    z: radius * Math.sin(angle),
    out: [Math.cos(angle), 0, Math.sin(angle)] as Vec3,
  });
  const turn = (length: number) => (arc > 0 ? (length / arc) * Math.PI : 0);
  if (left < arc / 2) return corner(half, turn(left));
  left -= arc / 2;
  if (left < straight) return { x: half - left, z: radius, out: [0, 0, 1] as Vec3 };
  left -= straight;
  if (left < arc) return corner(-half, Math.PI / 2 + turn(left));
  left -= arc;
  if (left < straight) return { x: left - half, z: -radius, out: [0, 0, -1] as Vec3 };
  return corner(half, 1.5 * Math.PI + turn(left - straight));
};

export const rowPoint = ({ y, width, shift, sweep }: Row, u: number): Vec3 =>
  sweep === 0 ? [shift + u * width, y, 0] : [y * Math.sin(u * sweep), y * Math.cos(u * sweep), 0];

type Spot = { base: Vec3; up: Vec3; out: Vec3; width: number; length: number };

const spotOnRings = (below: Ring, above: Ring, u: number, count: number): Spot => {
  const a = ringPoint(below, u);
  const b = ringPoint(above, u);
  const out = b.out;
  const spread = (b.x - a.x) * out[0] + (b.z - a.z) * out[2];
  const rise = above.y - below.y;
  const length = Math.sqrt(spread * spread + rise * rise);
  const [dr, dy] = length > 1e-9 ? [spread / length, rise / length] : [0, 1];
  const perimeter = below.straight + above.straight + Math.PI * (below.radius + above.radius);
  return {
    base: [a.x, below.y, a.z],
    up: [out[0] * dr, dy, out[2] * dr],
    out: [out[0] * dy, -dr, out[2] * dy],
    width: perimeter / count,
    length,
  };
};
const spotOnRows = (below: Row, above: Row, u: number, count: number, thickness: number): Spot => {
  const a = rowPoint(below, u);
  const b = rowPoint(above, u);
  const angle = u * above.sweep;
  return {
    // 輪郭と同じに、厚みの真ん中を z = 0 にする
    base: [above.sweep === 0 ? b[0] : a[0], a[1], thickness / 2],
    up: [Math.sin(angle), Math.cos(angle), 0],
    out: [0, 0, 1],
    width: above.width / count,
    length: above.y - below.y,
  };
};

/** 目ごとに、1: 増し目、2: 減らし目、0: ほか。間に鎖編みを挟んでも、同じ目に編み入れたら増し目 */
const changesOf = (stitches: readonly ExpandedStitch[]): number[] => {
  const changes = stitches.map(({ into }): number => (into.length > 1 ? 2 : 0));
  let before: { index: number; place: number | undefined } | null = null;
  stitches.forEach(({ into }, index) => {
    if (into.length === 0) return;
    const place = into.length === 1 ? into[0] : undefined;
    if (place !== undefined && before?.place === place) {
      changes[before.index] = 1;
      changes[index] = 1;
    }
    before = { index, place };
  });
  return changes;
};

type RoundStitches = readonly { stitches: readonly ExpandedStitch[] }[];

/** 断面を一回りする長さに対する、段の編み始めの位置。わは背中側、鎖は端から編み始める */
export const seamOf = ({ start }: Part) => (start.type === 'chain' ? 0 : 0.75);

const placeStitches = (
  rounds: RoundStitches,
  lines: { form: 'tube'; rings: Ring[] } | { form: 'sheet'; rows: Row[] },
  seam: number,
  { gauge, yarns }: Pattern,
  thickness: number,
): StitchSet => {
  const count = rounds.reduce((sum, { stitches }) => sum + stitches.length, 0);
  const set: StitchSet = {
    count,
    positions: new Float32Array(count * 3),
    quaternions: new Float32Array(count * 4),
    sizes: new Float32Array(count * 3),
    kinds: new Uint8Array(count),
    yarns: new Uint8Array(count),
    rounds: new Uint16Array(count),
    changes: new Uint8Array(count),
  };
  const yarnAt = new Map(yarns.map(({ id }, index) => [id, index]));
  let next = 0;
  rounds.forEach(({ stitches }, index) => {
    const total = stitches.length;
    const changes = changesOf(stitches);
    stitches.forEach(({ st, yarn }, i) => {
      const part = (i + 0.5) / total;
      let spot: Spot | undefined;
      if (lines.form === 'tube') {
        const [below, above] = [lines.rings[index], lines.rings[index + 1]];
        if (below && above) spot = spotOnRings(below, above, seam + part, total);
      } else {
        const [below, above] = [lines.rows[index], lines.rows[index + 1]];
        // 表から見て、奇数段は右から左へ、偶数段は左から右へ編む
        const u = index % 2 === 0 ? 0.5 - part : part - 0.5;
        if (below && above) spot = spotOnRows(below, above, u, total, thickness);
      }
      if (spot === undefined) return;
      const { base, up, out, width, length } = spot;
      const height = STITCH_HEIGHTS[st] * gauge.roundMm;
      // 鎖編みは、隣の目の頭の高さに渡る
      const middle = st === 'ch' ? Math.max(length, height) - height / 2 : height / 2;
      const center = add(add(base, scale(up, middle)), scale(out, -thickness / 2));
      set.positions.set(center, next * 3);
      set.quaternions.set(toQuaternion({ x: cross(up, out), y: up, z: out }), next * 4);
      set.sizes.set([width, height, thickness], next * 3);
      set.kinds[next] = STITCHES.indexOf(st);
      set.yarns[next] = yarnAt.get(yarn) ?? 0;
      set.rounds[next] = index + 1;
      set.changes[next] = changes[i] ?? 0;
      next += 1;
    });
  });
  return set;
};

/**
 * `ops` の中の、使う目とできる目のずれ。`drift` は、編み入れる目 (鎖編みを除く) ごとの
 * 「前の段の何番目に編むか - この段の何番目になるか」の合計。展開せずに掛け算で数える
 */
type Drift = { uses: number; makes: number; anchored: number; drift: number };
const driftOf = (op: Op): Drift => {
  if ('repeat' in op) {
    const once = driftOfAll(op.ops);
    const times = op.repeat;
    return {
      uses: times * once.uses,
      makes: times * once.makes,
      anchored: times * once.anchored,
      drift:
        times * once.drift + (once.anchored * (once.uses - once.makes) * times * (times - 1)) / 2,
    };
  }
  if ('same' in op) {
    const total = { uses: 1, makes: 0, anchored: 0, drift: 0 };
    for (const { st, n } of op.same) {
      if (st !== 'ch') {
        total.anchored += n;
        total.drift -= n * total.makes + (n * (n - 1)) / 2;
      }
      total.makes += n;
    }
    return total;
  }
  if ('skip' in op) return { uses: op.skip, makes: 0, anchored: 0, drift: 0 };
  if ('together' in op) {
    return { uses: op.together, makes: 1, anchored: 1, drift: (op.together - 1) / 2 };
  }
  if (op.st === 'inc') return { uses: 1, makes: 2, anchored: 2, drift: -1 };
  if (op.st === 'dec') return { uses: 2, makes: 1, anchored: 1, drift: 0.5 };
  if (op.st === 'ch') return { uses: 0, makes: op.n, anchored: 0, drift: 0 };
  return { uses: op.n, makes: op.n, anchored: op.n, drift: 0 };
};
const driftOfAll = (ops: readonly Op[]): Drift => {
  const total = { uses: 0, makes: 0, anchored: 0, drift: 0 };
  for (const op of ops) {
    const { uses, makes, anchored, drift } = driftOf(op);
    total.drift += drift + anchored * (total.uses - total.makes);
    total.uses += uses;
    total.makes += makes;
    total.anchored += anchored;
  }
  return total;
};

/** 往復編みの段を、編み入れた目の上にそろえる。片側だけで増減すると、斜めの端になる */
const alignRows = (rows: Row[], rounds: Part['rounds'], stitchMm: number) => {
  rounds.forEach(({ ops }, index) => {
    const [below, row] = [rows[index], rows[index + 1]];
    if (below === undefined || row === undefined) return;
    const { uses, makes, anchored, drift } = driftOfAll(ops);
    const mean = anchored > 0 ? (uses - makes) / 2 - drift / anchored : 0;
    // 奇数段は右から左へ、偶数段は左から右へ編む
    row.shift = below.shift + (index % 2 === 0 ? mean : -mean) * stitchMm;
  });
};

/** 輪にした鎖の、穴の半径。わは 0 */
const holeRadius = (start: Part['start'], { stitchMm }: Gauge) =>
  start.type === 'chain-ring' ? (start.count * stitchMm) / (2 * Math.PI) : 0;

/**
 * 部品 1 つの形。ない部品なら null。
 * `stitches: false` なら、1 目ずつに展開せず、輪郭だけを返す。輪郭と寸法は、どちらでも同じ
 */
export const shapePart = (
  pattern: Pattern,
  partId: string,
  { stitches = true }: { stitches?: boolean } = {},
): PartShape | null => {
  const part = findPart(pattern, partId);
  if (part === undefined) return null;
  const { gauge } = pattern;
  const { stitchMm } = gauge;
  const sizes = part.rounds.map(({ ops }) => roundSize(ops, gauge));
  const expanded = stitches ? expandPart(pattern, partId) : null;
  const thickness = 0.5 * Math.min(stitchMm, gauge.roundMm);
  const common = {
    part: part.id,
    stitchCount: sizes.reduce((sum, { count }) => sum + count, 0),
    thickness,
  };
  const hole = holeRadius(part.start, gauge);

  let lines: { form: 'tube'; rings: Ring[] } | { form: 'sheet'; rows: Row[] };
  if (part.mode === 'flat') {
    const chain = part.start.type === 'chain' ? part.start.count : null;
    const rows: Row[] = [{ y: hole, width: (chain ?? 0) * stitchMm, shift: 0, sweep: 0 }];
    let y = hole;
    for (const { count, height } of sizes) {
      y += height;
      const width = count * stitchMm;
      const sweep = chain === null ? Math.min(width / y, 2 * Math.PI) : 0;
      rows.push({ y, width: sweep > 0 ? sweep * y : width, shift: 0, sweep });
    }
    if (chain !== null) alignRows(rows, part.rounds, stitchMm);
    lines = { form: 'sheet', rows };
  } else {
    lines = { form: 'tube', rings: solveRings(part, sizes, gauge, hole) };
  }

  const shape: PartShape = {
    ...common,
    ...lines,
    size: { height: 0, width: 0, depth: 0 },
    stitches:
      expanded === null
        ? null
        : placeStitches(expanded.rounds, lines, seamOf(part), pattern, thickness),
  };
  const [width, height, depth] = (
    [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ] as const
  ).map((axis) => {
    const [min, max] = extent(shape, axis);
    return max - min;
  });
  return { ...shape, size: { height: height ?? 0, width: width ?? 0, depth: depth ?? 0 } };
};

const FAN_SAMPLES = 24;

/** `direction` (長さ 1) に沿って、形が占める範囲。編み地の厚みを含む */
export const extent = (shape: PartShape, direction: Vec3): [min: number, max: number] => {
  let min = Infinity;
  let max = -Infinity;
  const cover = (center: number, reach: number) => {
    min = Math.min(min, center - reach);
    max = Math.max(max, center + reach);
  };
  const [dx, dy, dz] = direction;
  if (shape.form === 'tube') {
    const across = Math.sqrt(dx * dx + dz * dz);
    const { rings, thickness } = shape;
    const at = (y: number, radius: number, straight: number) => {
      cover(dy * y, Math.abs(dx) * (straight / 2) + Math.max(0, radius) * across);
    };
    rings.forEach(({ y, radius, straight }, i) => {
      at(y, radius, straight);
      // 編み地の内側の面
      const before = rings[i - 1];
      if (before === undefined) return;
      const dr = radius - before.radius;
      const rise = y - before.y;
      const length = Math.sqrt(dr * dr + rise * rise);
      if (length < 1e-9) return;
      const [inward, upward] = [(-rise / length) * thickness, (dr / length) * thickness];
      at(before.y + upward, before.radius + inward, before.straight);
      at(y + upward, radius + inward, straight);
    });
  } else {
    const reach = Math.abs(dz) * (shape.thickness / 2);
    for (const row of shape.rows) {
      const samples = row.sweep === 0 ? 1 : FAN_SAMPLES;
      for (let i = 0; i <= samples; i += 1) {
        const [x, y] = rowPoint(row, i / samples - 0.5);
        cover(dx * x + dy * y, reach);
      }
    }
  }
  return min <= max ? [min, max] : [0, 0];
};
