import type { Pattern } from '../schema.ts';
import type { Assembly, PlacedPart } from './assemble.ts';
import { ringPoint, rowPoint, type PartShape } from './part.ts';
import { contains, mixRing } from './surface.ts';
import {
  add,
  rotate,
  subtract,
  toLocal,
  toWorld,
  X,
  Y,
  Z,
  type Basis,
  type Vec3,
} from './vector.ts';

/** 組み立てた部品 1 個の、付いた後の向きと、隠れる長さ */
export type Joint = {
  /** 外の先が向く角度。真上が 90、水平が 0、真下が -90。どこにも付けない部品は null */
  direction: number | null;
  /** 編み進む向きの長さのうち、つながった部品 (付ける相手と、自分に付く部品) の中に入る分 (mm) */
  hidden: number;
  /** そのうち、付ける相手の中に入る割合 (0〜1) */
  buried: number;
};

/** 手間を部品の段の数によらず抑えるための、調べる細かさ */
const PROBE = {
  /** 部品の長さを分ける数 */
  slices: 12,
  /** 出入りする所を、区切りの間で半分ずつ狭める回数 */
  steps: 4,
  /** 1 つの高さで、まわりを見る点の数 */
  around: 8,
} as const;

const linesOf = (shape: PartShape) => (shape.form === 'tube' ? shape.rings : shape.rows);
/** 編み進む向きの長さ。平らに編んだ円は 0 */
const lengthOf = (shape: PartShape) => {
  const lines = linesOf(shape);
  return (lines.at(-1)?.y ?? 0) - (lines[0]?.y ?? 0);
};

/** 下から `t` (0〜1) の高さの、まわりの点。部品の中の座標 */
const pointsAt = (shape: PartShape, t: number): Vec3[] => {
  const lines = linesOf(shape);
  const y = (lines[0]?.y ?? 0) + lengthOf(shape) * t;
  const next = Math.max(
    1,
    lines.findIndex((line) => line.y > y),
  );
  const rate = (below: number, above: number) =>
    above > below ? Math.min(1, (y - below) / (above - below)) : 0;
  const places = Array.from({ length: PROBE.around }, (_, i) => i / PROBE.around);
  if (shape.form === 'tube') {
    const [below, above] = [shape.rings[next - 1], shape.rings[next]];
    if (below === undefined || above === undefined) return [];
    const ring = mixRing(below, above, rate(below.y, above.y));
    return places.map((u) => {
      const point = ringPoint(ring, u);
      return [point.x, point.y, point.z];
    });
  }
  const row = shape.rows[next - 1];
  // 端から端までの間に、等しくならべる
  return row === undefined ? [] : places.map((u) => rowPoint({ ...row, y }, u - 0.4375));
};

type Points = (t: number) => Vec3[];
/** 同じ部品がいくつあっても、点は 1 回だけ作る */
const pointsOf = (shape: PartShape): Points => {
  const known = new Map<number, Vec3[]>();
  return (t) => {
    const found = known.get(t) ?? pointsAt(shape, t);
    known.set(t, found);
    return found;
  };
};

/** 部品がすっぽり入る球。部品の中の座標 */
type Ball = { y: number; radius: number };
const ballOf = (shape: PartShape): Ball => {
  // 往復に編んだ部品には中がなく、点を調べる相手にならない
  if (shape.form === 'sheet') return { y: 0, radius: 0 };
  const { rings, skin } = shape;
  const half = lengthOf(shape) / 2 + (skin?.swing ?? 0);
  const reach = Math.max(
    skin?.reach ?? 0,
    ...rings.map(({ radius, straight }) => radius + straight / 2),
  );
  return { y: (rings[0]?.y ?? 0) + lengthOf(shape) / 2, radius: Math.hypot(half, reach) };
};

/** 部品の形 1 つと、くり返し使う計算 */
type Probe = { shape: PartShape; points: Points; ball: Ball };

/** 相手の部品と、`piece` の中の座標から相手の中の座標への直し方 */
type Cover = { shape: PartShape; basis: Basis; origin: Vec3; center: Vec3; radius: number };
const coverFor = (piece: PlacedPart, other: PlacedPart, { shape, ball }: Probe): Cover => {
  const [x, y, z, w] = other.quaternion;
  const back = (a: Vec3) => rotate([-x, -y, -z, w], a);
  const axis = (a: Vec3) => back(rotate(piece.quaternion, a));
  const basis: Basis = { x: axis(X), y: axis(Y), z: axis(Z) };
  const origin = back(subtract(piece.position, other.position));
  const center = toLocal(basis, subtract([0, ball.y, 0], origin));
  return { shape, basis, origin, center, radius: ball.radius };
};
const covers = ({ shape, basis, origin, center, radius }: Cover, point: Vec3) => {
  const [x, y, z] = [point[0] - center[0], point[1] - center[1], point[2] - center[2]];
  return (
    x * x + y * y + z * z <= radius * radius && contains(shape, add(origin, toWorld(basis, point)))
  );
};

/** 長さのうち、まわりの半分より多くが `others` のどれかに入っている割合 */
const shareInside = ({ shape, points }: Probe, others: readonly Cover[]): number => {
  if (others.length === 0 || lengthOf(shape) <= 0) return 0;
  const isInside = (t: number) => {
    const around = points(t);
    let inside = 0;
    for (const [i, point] of around.entries()) {
      if (others.some((other) => covers(other, point))) inside += 1;
      if (inside > around.length / 2) return true;
      // 残りが全部入っていても、半分を超えない
      if (inside + around.length - 1 - i <= around.length / 2) return false;
    }
    return false;
  };

  let share = 0;
  // 端は、輪が 1 点につぶれていたり、相手の面とちょうど重なったりするので、少し内側を見る
  let before = { at: 0, inside: isInside(1e-3) };
  for (let i = 1; i <= PROBE.slices; i += 1) {
    const at = i / PROBE.slices;
    const inside = isInside(Math.min(at, 1 - 1e-3));
    if (inside === before.inside) {
      if (inside) share += at - before.at;
    } else {
      let [low, high] = [before.at, at];
      for (let step = 0; step < PROBE.steps; step += 1) {
        const middle = (low + high) / 2;
        if (isInside(middle) === before.inside) low = middle;
        else high = middle;
      }
      const edge = (low + high) / 2;
      share += inside ? at - edge : edge - before.at;
    }
    before = { at, inside };
  }
  return share;
};

/** `pieces` と同じ順の、部品ごとの付き方。もう組み立てた作品から計算する */
export const jointsOf = (
  { parts }: Pattern,
  { pieces, shapes }: Pick<Assembly, 'pieces' | 'shapes'>,
): Joint[] => {
  const probes = shapes.map((shape): Probe => ({
    shape,
    points: pointsOf(shape),
    ball: ballOf(shape),
  }));
  const children = pieces.map((): PlacedPart[] => []);
  for (const piece of pieces) {
    if (piece.parent !== null) children[piece.parent]?.push(piece);
  }
  return pieces.map((piece, index) => {
    const probe = probes[piece.shape];
    if (probe === undefined) return { direction: null, hidden: 0, buried: 0 };
    const coversOf = (others: readonly PlacedPart[]) =>
      others.flatMap((other) => {
        const cover = probes[other.shape];
        return cover === undefined ? [] : [coverFor(piece, other, cover)];
      });
    const parent = piece.parent === null ? undefined : pieces[piece.parent];
    const [owners, own] = [coversOf(parent ? [parent] : []), coversOf(children[index] ?? [])];
    const buried = shareInside(probe, owners);
    const share = own.length === 0 ? buried : shareInside(probe, [...owners, ...own]);
    const hidden = share * lengthOf(probe.shape);
    if (parent === undefined) return { direction: null, hidden, buried };
    const attach = parts[piece.shape]?.placements[piece.placement ?? 0]?.attach ?? 'finish';
    const [, up] = rotate(piece.quaternion, attach === 'start' ? Y : [0, -1, 0]);
    const direction = (Math.asin(Math.min(1, Math.max(-1, up))) * 180) / Math.PI;
    return { direction, hidden, buried };
  });
};
