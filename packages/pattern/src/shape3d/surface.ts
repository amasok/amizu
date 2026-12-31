import { ringFacing, ringPlace, ringPoint, rowPoint, type PartShape } from './part.ts';
import type { Ring } from './profile.ts';
import { mixLobes, sampleAt } from './uneven.ts';
import { add, normalize, radians, scale, type Vec3 } from './vector.ts';

/** 部品の面の上の 1 点。どれも部品の中の座標 */
export type Contact = {
  point: Vec3;
  /** 面の外の向き */
  normal: Vec3;
};

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const mixRing = (a: Ring, b: Ring, t: number): Ring => {
  const lobes = mixLobes(a.lobes, b.lobes, t);
  return {
    y: mix(a.y, b.y, t),
    radius: mix(a.radius, b.radius, t),
    straight: mix(a.straight, b.straight, t),
    ...(lobes && { lobes }),
  };
};

/** `x`・`z` の点が、輪の外へどれだけ出ているか (中なら負) と、その場所の輪の高さ */
const besideRing = (ring: Ring, x: number, z: number) => {
  const { u, distance } = ringPlace(ring, x, z);
  const { lobes } = ring;
  if (lobes === undefined) return { away: distance - ring.radius, y: ring.y };
  return {
    away: distance - ring.radius - sampleAt(lobes.out, u),
    y: ring.y + sampleAt(lobes.up, u),
  };
};

/** 2 つの輪の間の断面から、点がどれだけ外へ出ているか */
const besideMixed = (below: Ring, above: Ring, t: number, x: number, z: number) => {
  const radius = mix(below.radius, above.radius, t);
  const ring = { y: 0, radius, straight: mix(below.straight, above.straight, t) };
  const { u, distance } = ringPlace(ring, x, z);
  const out = ({ lobes }: Ring) => (lobes ? sampleAt(lobes.out, u) : 0);
  return distance - radius - mix(out(below), out(above), t);
};

/** 断面の中心から `direction` へ進んで、ずれのある輪に当たる所の `u` */
const towardLobes = (ring: Ring, [dx, dz]: readonly [number, number]) => {
  // 丸い断面では、どこまで進んでも `u` は変わらない
  if (ring.straight === 0) return ringPlace(ring, dx, dz).u;
  let near = 0;
  let far = ring.straight / 2 + ring.radius + Math.max(0, ring.lobes?.most ?? 0);
  for (let i = 0; i < 24; i += 1) {
    const middle = (near + far) / 2;
    if (besideRing(ring, middle * dx, middle * dz).away < 0) near = middle;
    else far = middle;
  }
  return ringPlace(ring, far * dx, far * dz).u;
};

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
  if (middle.lobes) {
    const u = towardLobes(middle, direction);
    const { x, y, z } = ringPoint(middle, u);
    return { point: [x, y, z], normal: ringFacing(below, above, u).out };
  }
  const { x, z, out } = onRing(middle, direction);
  const dr = above.radius - below.radius;
  const dy = above.y - below.y;
  const normal = normalize(add(scale(out, dy), [0, -dr, 0]), out);
  return { point: [x, middle.y, z], normal };
};

/**
 * ずれのある部品で、点から真横へ外に進むと、面を奇数回越えるか。
 * 張り出しの先が折り返していると、同じ高さで何度も越える
 */
const containsBetweenLobes = (rings: readonly Ring[], swing: number, [x, y, z]: Vec3): boolean => {
  let crossed = false;
  // 輪の高さの平均は下がらないので、ずれても届かない輪は見ない
  let low = 0;
  let high = rings.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((rings[middle] as Ring).y + swing < y) low = middle + 1;
    else high = middle;
  }
  for (let i = Math.max(1, low); i < rings.length; i += 1) {
    const [below, above] = [rings[i - 1] as Ring, rings[i] as Ring];
    if (below.y - swing > y) break;
    const [a, b] = [below.lobes, above.lobes];
    if (y < below.y + (a?.low ?? 0) && y < above.y + (b?.low ?? 0)) continue;
    if (y > below.y + (a?.high ?? 0) && y > above.y + (b?.high ?? 0)) continue;
    const [from, to] = [besideRing(below, x, z), besideRing(above, x, z)];
    if (from.y <= y === to.y <= y) continue;
    const t = (y - from.y) / (to.y - from.y);
    // まっすぐな所の長さが変わる間では、丸みの中心も動くので、その高さの断面で測り直す
    const away =
      below.straight === above.straight
        ? mix(from.away, to.away, t)
        : besideMixed(below, above, t, x, z);
    if (away < 0) crossed = !crossed;
  }
  return crossed;
};

/** 部品の中 (綿の側) にある点か */
export const contains = (shape: PartShape, [x, y, z]: Vec3): boolean => {
  if (shape.form === 'sheet') return false;
  const { rings, skin } = shape;
  // 山の始まる所より編み始めの側は、むらのない部品と同じに、高さだけで輪を選べる
  if (skin !== undefined && y >= (rings[skin.first]?.y ?? 0) - skin.swing) {
    if (x * x + z * z > skin.reach * skin.reach) return false;
    return containsBetweenLobes(rings, skin.swing, [x, y, z]);
  }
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
