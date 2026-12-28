import { rowPoint, type PartShape } from './part.ts';
import type { Ring } from './profile.ts';
import { add, normalize, radians, scale, type Vec3 } from './vector.ts';

/** 部品の面の上の 1 点。どれも部品の中の座標 */
export type Contact = {
  point: Vec3;
  /** 面の外の向き */
  normal: Vec3;
};

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mixRing = (a: Ring, b: Ring, t: number): Ring => ({
  y: mix(a.y, b.y, t),
  radius: mix(a.radius, b.radius, t),
  straight: mix(a.straight, b.straight, t),
});

/** 断面の中心から `direction` (x と z) へ進んで、輪に当たる点と、外の向き */
const onRing = ({ radius, straight }: Ring, [dx, dz]: readonly [number, number]) => {
  const half = straight / 2;
  const flat = Math.abs(dz) > 1e-9 ? radius / Math.abs(dz) : Infinity;
  if (half > 0 && flat * Math.abs(dx) <= half) {
    return { x: flat * dx, z: flat * dz, out: [0, 0, Math.sign(dz)] as Vec3 };
  }
  const along = half * Math.abs(dx);
  const reach = along + Math.sqrt(Math.max(0, along * along - half * half + radius * radius));
  const [x, z] = [reach * dx, reach * dz];
  const center = half * Math.sign(dx);
  return { x, z, out: normalize([x - center, 0, z], [dx, 0, dz]) };
};

/**
 * `round` 段目の真ん中の、`angle` 度の所。正面 (z) が 0 度で、`side` が 1 なら x の向きが正。
 * 平らな部品では、角度の sin を横の位置にする。90 度を超えると裏の面
 */
export const contactAt = (
  shape: PartShape,
  round: number,
  angle: number,
  side: 1 | -1,
): Contact => {
  const direction = [Math.sin(radians(angle)) * side, Math.cos(radians(angle))] as const;
  if (shape.form === 'sheet') {
    const [below, above] = [shape.rows[round - 1], shape.rows[round]];
    if (below === undefined || above === undefined) return { point: [0, 0, 0], normal: [0, 0, 1] };
    const back = direction[1] < -1e-9;
    const [x, y] = rowPoint({ ...above, y: mix(below.y, above.y, 0.5) }, direction[0] / 2);
    const front = shape.thickness / 2;
    return { point: [x, y, back ? -front : front], normal: [0, 0, back ? -1 : 1] };
  }
  const [below, above] = [shape.rings[round - 1], shape.rings[round]];
  if (below === undefined || above === undefined) return { point: [0, 0, 0], normal: [0, -1, 0] };
  const middle = mixRing(below, above, 0.5);
  const { x, z, out } = onRing(middle, direction);
  const dr = above.radius - below.radius;
  const dy = above.y - below.y;
  const normal = normalize(add(scale(out, dy), [0, -dr, 0]), out);
  return { point: [x, middle.y, z], normal };
};

/** 部品の中 (綿の側) にある点か */
export const contains = (shape: PartShape, [x, y, z]: Vec3): boolean => {
  if (shape.form === 'sheet') return false;
  const { rings } = shape;
  const last = rings.length - 1;
  if (y < (rings[0]?.y ?? 0) || y > (rings[last]?.y ?? 0)) return false;
  let low = 0;
  let high = last;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if ((rings[middle]?.y ?? 0) <= y) low = middle;
    else high = middle;
  }
  const [below, above] = [rings[low], rings[high]];
  if (below === undefined || above === undefined) return false;
  const rise = above.y - below.y;
  const ring = mixRing(below, above, rise > 1e-9 ? (y - below.y) / rise : 0);
  const side = Math.max(0, Math.abs(x) - ring.straight / 2);
  return side * side + z * z < ring.radius * ring.radius;
};

/** 断面を円とみなしたときの半径 */
export const meanRadius = ({ radius, straight }: Ring) => radius + straight / Math.PI;

export type End = 'start' | 'finish';
/** 部品の端から、断面の半径が初めて `radius` になる所。届かなければ、いちばん太い所 */
export const levelFrom = (rings: readonly Ring[], end: End, radius: number) => {
  const ordered = end === 'start' ? rings : rings.toReversed();
  const base = ordered[0]?.y ?? 0;
  let before = ordered[0];
  let widest = { depth: 0, ring: before };
  for (const ring of ordered) {
    const size = meanRadius(ring);
    if (before !== undefined && size >= radius) {
      const from = meanRadius(before);
      const t = size > from ? Math.min(1, Math.max(0, (radius - from) / (size - from))) : 1;
      const hit = mixRing(before, ring, t);
      return { depth: Math.abs(hit.y - base), ring: hit };
    }
    if (widest.ring === undefined || size > meanRadius(widest.ring)) {
      widest = { depth: Math.abs(ring.y - base), ring };
    }
    before = ring;
  }
  return { depth: widest.depth, ring: widest.ring ?? { y: 0, radius: 0, straight: 0 } };
};
