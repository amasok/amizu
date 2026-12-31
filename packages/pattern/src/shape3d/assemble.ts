import { countPieces, countPlaced } from '../placements.ts';
import type { Accessory, Part, Pattern, Placement } from '../schema.ts';
import { roundSize } from './profile.ts';
import {
  extent,
  reshapePart,
  ringPoint,
  shapePart,
  type PartShape,
  type Sewn,
  type Size,
} from './part.ts';
import { sewRims } from './seam.ts';
import { contactAt, contains, levelFrom, meanRadius, type End } from './surface.ts';
import {
  add,
  cross,
  dot,
  normalize,
  perpendicular,
  radians,
  scale,
  subtract,
  toLocal,
  toQuaternion,
  toWorld,
  X,
  Y,
  Z,
  type Basis,
  type Quaternion,
  type Vec3,
} from './vector.ts';

export const SHAPE_LIMITS = {
  /** 1 目ずつ描く目の合計 (個数を掛けた後)。超える編み図は、目を省いて輪郭だけにする */
  stitches: 50_000,
  /** 置く部品の個数の合計。超えた分は置かない */
  pieces: 2_000,
  /** 置く付属品の個数の合計。超えた分は置かない */
  accessories: 2_000,
} as const;

type Pose = {
  /** 作品全体の座標での、部品の原点 (編み始めの中心) か、付属品を付ける点 */
  position: Vec3;
  quaternion: Quaternion;
};
export type PlacedPart = Pose & {
  part: string;
  /** `shapes` の番号 */
  shape: number;
  /** 付ける相手。`pieces` の番号。どこにも付けない部品は null */
  parent: number | null;
  /** 部品の `placements` の番号 */
  placement: number | null;
  /** 相手の面の、付ける点。接続の印を出す所 */
  anchor: Vec3 | null;
  /**
   * 外の先が向く角度。真上が 90、水平が 0、真下が -90 で、`tilt` と同じだけ動く。90 を超えるか -90 を下回れば、
   * 真上か真下を越えて反対側へ倒れている。どこにも付けない部品は null
   */
  direction: number | null;
  /** つながった部品の組。`groups` の番号 */
  group: number;
};
export type PlacedAccessory = Pose & {
  accessory: string;
  kind: Accessory['kind'];
  color: string | null;
  /** 大きさ。編み図にないときは、種類ごとの決まった値 */
  sizeMm: number;
  /** `pieces` の番号 */
  parent: number;
  placement: number;
};
export type Bounds = { min: Vec3; max: Vec3 };
export type PartGroup = {
  /** 土台の部品の ID */
  root: string;
  size: Size;
  bounds: Bounds;
};

export type Assembly = {
  /** `surface` のときは、目が多すぎるか省いたので `stitches` がどれも null。輪郭の面だけを描く */
  detail: 'stitches' | 'surface';
  /** 部品ごとの形。`pattern.parts` と同じ順。同じ部品は、個数が多くても形を分け合う */
  shapes: PartShape[];
  pieces: PlacedPart[];
  accessories: PlacedAccessory[];
  /** どこにも付けない部品ごとの組。いちばん大きい組が先頭で、ほかは右に並べる */
  groups: PartGroup[];
  /** 作品の寸法。先頭の組の、付属品を除いた大きさ */
  size: Size;
  /** 並べた全部が入る範囲。画面に収めるときに使う。付属品は、付ける点だけを含む */
  bounds: Bounds;
  /** 個数を掛けた、目の合計 */
  totalStitches: number;
  /** 上限を超えて置かなかった数 */
  omitted: { pieces: number; accessories: number };
};

/** 大きさのない付属品の、描くときの大きさ (mm) */
const ACCESSORY_SIZES: Record<Accessory['kind'], number> = {
  'safety-eye': 8,
  button: 10,
  nose: 8,
  embroidery: 6,
  ring: 15,
  other: 8,
};

/** `side` は、部品の正面 (z) を見る人から見た右が、部品の x の向きなら 1 */
type Frame = { position: Vec3; basis: Basis; side: 1 | -1 };
type Joint = { frame: Frame; anchor: Vec3; direction: number };

/** 上の向き。面が真上か真下を向く所では、正面から遠ざかる向き */
const upwardOn = (normal: Vec3, front: Vec3) =>
  perpendicular(Y, normal, perpendicular(scale(front, -1), normal, X));
const lean = (normal: Vec3, upward: Vec3, degrees: number) => {
  const angle = radians(degrees);
  return normalize(add(scale(normal, Math.cos(angle)), scale(upward, Math.sin(angle))), normal);
};

/** `normal` を `degrees` だけ起こした向きの角度。真上と真下を越えても折り返さない */
const directionOf = (normal: Vec3, degrees: number) => {
  const own = (Math.asin(Math.min(1, Math.max(-1, normal[1]))) * 180) / Math.PI;
  const total = own + degrees;
  return total > 180 ? total - 360 : total <= -180 ? total + 360 : total;
};

/** `attach` の端を相手に付け、もう一方を `outward` へ向ける。正面は、なるべく作品の正面にそろえる */
const facing = (outward: Vec3, attach: End): { basis: Basis; side: 1 | -1 } => {
  const front =
    Math.abs(outward[2]) > 0.7 ? perpendicular(Y, outward, Y) : perpendicular(Z, outward, Z);
  const y = scale(outward, attach === 'start' ? 1 : -1);
  const basis = { x: cross(y, front), y, z: front };
  // 作品を正面から見た右を正にする。真横に向く部品は、外の端を上にして見た右を正にする
  const mirrored = cross(outward, front)[0] < -0.3;
  return { basis, side: mirrored === (attach === 'finish') ? 1 : -1 };
};

const RIM_SAMPLES = 16;
const MARCH_STEPS = 24;
/** 輪の上の点を、`inward` へ何 mm 進めると相手の面に入るか。入らない点は数えない */
const gapUnder = (parent: PartShape, points: readonly Vec3[], inward: Vec3, limit: number) => {
  let gap = 0;
  for (const point of points) {
    for (let i = 0; i <= MARCH_STEPS; i += 1) {
      const moved = (limit * i) / MARCH_STEPS;
      if (contains(parent, add(point, scale(inward, moved)))) {
        gap = Math.max(gap, moved);
        break;
      }
    }
  }
  return gap;
};

const radiusOf = (shape: PartShape) =>
  shape.form === 'tube' ? Math.max(0, ...shape.rings.map(meanRadius)) : 0;
const linesOf = (shape: PartShape) => (shape.form === 'tube' ? shape.rings : shape.rows);
const heightOf = (shape: PartShape) => linesOf(shape).at(-1)?.y ?? 0;
/** 縫い合わせた底は、縁から離れた所が上がっている。端の輪の、`y` からの高さ */
const liftAt = (shape: PartShape, end: End) => {
  if (shape.form !== 'tube' || shape.sewn === undefined) return 0;
  const up = shape.rings.at(end === 'start' ? 0 : -1)?.lobes?.up;
  return up === undefined ? 0 : up.reduce((sum, value) => sum + value, 0) / up.length;
};
/** `attach` の端が、相手へ `depth` 沈むときの、付ける点から部品の原点までの距離。外へ向かって正 */
const originFrom = (shape: PartShape, attach: End, depth: number) =>
  attach === 'start' ? -((linesOf(shape)[0]?.y ?? 0) + depth) : heightOf(shape) - depth;
/** 閉じた端は、いちばん太い所のこの割合の太さまで、相手に縫い付けるとみなす */
const SEWN = 0.4;

/** 相手の端に、軸をそろえて付ける (頭と胴など) */
const joinEnds = (
  parent: PartShape & { form: 'tube' },
  child: PartShape & { form: 'tube' },
  end: End,
  placement: Placement,
  frame: Frame,
  /** 縁どうしを縫い合わせるときの、正面の向き (`Seam`) */
  seam: number | undefined,
): Joint => {
  const { attach = 'finish' } = placement;
  const [wide, wideChild] = [radiusOf(parent), radiusOf(child)];
  const rim = (rings: typeof parent.rings, at: End) => levelFrom(rings, at, 0).ring;
  // 太さがほとんど変わらない筒を、いちばん太い所まで沈めないように、少し細い所で止める
  const contact = Math.min(
    Math.max(
      meanRadius(rim(parent.rings, end)),
      meanRadius(rim(child.rings, attach)),
      SEWN * Math.min(wide, wideChild),
      // 端より手前の段なら、その段まで重ねる
      meanRadius(parent.rings[placement.round] ?? rim(parent.rings, end)),
    ),
    0.9 * wide,
    0.9 * wideChild,
  );
  const overlap = Math.min(
    levelFrom(parent.rings, end, contact).depth +
      levelFrom(child.rings, attach, contact).depth +
      // とじ合わせる分
      child.thickness,
    heightOf(child) / 2,
  );
  // 縫い合わせた縁は、同じ所を通る
  const depth = seam === undefined ? overlap : 0;
  const lifts = seam === undefined ? [liftAt(parent, end), liftAt(child, attach)] : [];
  const [lift = 0, own = 0] = lifts;
  const { basis: from, side } = frame;
  const outward = scale(from.y, end === 'finish' ? 1 : -1);
  const turn = seam ?? radians(placement.angle) * side;
  const front = toWorld(from, [Math.sin(turn), 0, Math.cos(turn)]);
  const upward = upwardOn(outward, front);
  const direction = lean(outward, upward, placement.tilt);
  // 正面も、軸と一緒に傾ける
  const across = cross(outward, upward);
  const z = add(
    scale(lean(upward, scale(outward, -1), placement.tilt), dot(front, upward)),
    scale(across, dot(front, across)),
  );
  const y = scale(direction, attach === 'start' ? 1 : -1);
  const basis = { x: cross(y, z), y, z };
  // 編み進む向きが相手と同じなら同じ、逆さなら反対
  const childSide = end === attach ? (side === 1 ? -1 : 1) : side;
  const anchor = add(
    frame.position,
    toWorld(from, [0, (end === 'finish' ? heightOf(parent) : 0) + lift, 0]),
  );
  return {
    anchor,
    direction: directionOf(outward, placement.tilt),
    frame: {
      position: add(
        anchor,
        scale(direction, originFrom(child, attach, depth) + (attach === 'start' ? -own : own)),
      ),
      basis,
      side: childSide,
    },
  };
};

/** 綿を固く詰めない細長い部品は、自分の重さで垂れる */
const HANG = { ratio: 2, step: 5 } as const;

/** 相手の面の途中に付ける */
const joinSide = (
  parent: PartShape,
  child: PartShape,
  limp: boolean,
  placement: Placement,
  frame: Frame,
): Joint => {
  const { basis: from } = frame;
  const { attach = 'finish' } = placement;
  const local = contactAt(parent, placement.round, placement.angle, frame.side);
  const normal = toWorld(from, local.normal);
  const anchor = add(frame.position, toWorld(from, local.point));
  const upward = upwardOn(normal, from.z);
  const inward = scale(local.normal, -1);
  const height = heightOf(child);
  const wide = radiusOf(child);
  const sewn =
    child.form === 'tube'
      ? levelFrom(
          child.rings,
          attach,
          Math.max(meanRadius(levelFrom(child.rings, attach, 0).ring), SEWN * wide),
        )
      : { depth: 0, ring: null };
  const visible = Math.max(0, height - sewn.depth);

  const pose = (degrees: number): Frame => {
    const outward = lean(normal, upward, degrees);
    const { basis, side } = facing(outward, attach);
    const rim: Vec3[] = [];
    if (child.form === 'tube' && sewn.ring !== null) {
      const { radius, straight, lobes } = sewn.ring;
      for (let i = 0; i < RIM_SAMPLES; i += 1) {
        if (lobes) {
          const { x, y, z } = ringPoint(sewn.ring, i / RIM_SAMPLES);
          rim.push([x, y - sewn.ring.y, z]);
          continue;
        }
        const angle = (2 * Math.PI * i) / RIM_SAMPLES;
        const x = Math.cos(angle);
        rim.push([radius * x + (Math.sign(x) * straight) / 2, 0, radius * Math.sin(angle)]);
      }
    } else if (child.form === 'sheet') {
      const row = child.rows.at(attach === 'start' ? 0 : -1);
      for (const u of [-0.5, -0.25, 0, 0.25, 0.5]) {
        rim.push([(row?.shift ?? 0) + u * (row?.width ?? 0), 0, 0]);
      }
    }
    const points = rim.map((point) => add(local.point, toLocal(from, toWorld(basis, point))));
    const reach = Math.max(
      ...points.map((point) => {
        const away = subtract(point, local.point);
        return Math.sqrt(dot(away, away));
      }),
    );
    // 平らな部品が埋もれないように、見える高さの分までしか沈めない。平らなら、厚みの分だけ浮かせる
    const limit = Math.min(1.2 * reach, 0.6 * visible);
    const gap = Math.min(gapUnder(parent, points, inward, limit), visible - child.thickness / 2);
    const base = add(anchor, scale(normal, -gap));
    return {
      position: add(base, scale(outward, originFrom(child, attach, sewn.depth))),
      basis,
      side,
    };
  };

  /** 先の半分が、相手に食い込まないか */
  const clear = ({ position, basis }: Frame) => {
    if (child.form !== 'tube') return true;
    // 相手に近い側
    const near = perpendicular(scale(normal, -1), basis.y, basis.x);
    return child.rings.every(({ y, radius, straight, lobes }) => {
      if (attach === 'start' ? y < height / 2 : y > height / 2) return true;
      const reach =
        radius + Math.max(0, lobes?.most ?? 0) + (Math.abs(dot(near, basis.x)) * straight) / 2;
      const point = add(add(position, scale(basis.y, y)), scale(near, reach));
      return !contains(parent, toLocal(from, subtract(point, frame.position)));
    });
  };

  let natural = 0;
  if (limp && child.form === 'tube' && height > HANG.ratio * 2 * wide) {
    // 真下を向く角度。上を向く面に付けた部品は、立ったままにする
    const down = (Math.acos(Math.min(1, Math.max(-1, -normal[1]))) * 180) / Math.PI;
    if (normal[1] < 0.6) {
      for (let angle = Math.floor(down / HANG.step) * HANG.step; angle > 0; angle -= HANG.step) {
        if (clear(pose(-angle))) {
          natural = -angle;
          break;
        }
      }
    }
  }
  const degrees = natural + placement.tilt;
  return { anchor, direction: directionOf(normal, degrees), frame: pose(degrees) };
};

type Link = { index: number; placement: number; at: Placement };
const linksTo = (items: readonly { placements: readonly Placement[] }[]) => {
  const links = new Map<string, Link[]>();
  items.forEach(({ placements }, index) => {
    placements.forEach((at, placement) => {
      const known = links.get(at.to);
      if (known === undefined) links.set(at.to, [{ index, placement, at }]);
      else known.push({ index, placement, at });
    });
  });
  return links;
};

/**
 * 軸をそろえて付ける端。頭と胴のように、端か、相手と同じくらい太くて端の丸みに 1 つだけ付ける部品。
 * ほかは null で、面の途中に付ける
 */
const sharedEnd = (
  parentPart: Part,
  parent: PartShape,
  childPart: Part,
  child: PartShape,
  { round }: Placement,
): End | null => {
  if (parent.form !== 'tube' || child.form !== 'tube') return null;
  const alone =
    childPart.placements.filter((other) => other.to === parentPart.id && other.round === round)
      .length === 1;
  const ring = parent.rings[round];
  if (!alone || ring === undefined) return null;
  const size = radiusOf(child);
  const edge = round === parentPart.rounds.length ? 'finish' : round === 1 ? 'start' : null;
  if (edge !== null) return size >= 0.6 * meanRadius(ring) ? edge : null;
  if (size < 0.8 * radiusOf(parent)) return null;
  const [, along] = contactAt(parent, round, 0, 1).normal;
  return Math.abs(along) < 0.5 ? null : along > 0 ? 'finish' : 'start';
};

/**
 * 土台の向き。`top` を省いた平らな円は、立てると真横からしか見えないので、表を正面に向ける。
 * 編み始めを上にするときは、正面を保ったまま上下を返すので、部品の x は見る人の左を向く
 */
const rootFrame = (shape: PartShape, { top }: Part): Frame => {
  if (top === 'start') {
    const basis = { x: scale(X, -1), y: scale(Y, -1), z: Z };
    return { position: [0, 0, 0], basis, side: -1 };
  }
  const { height, width } = shape.size;
  const plate = shape.form === 'tube' && height < width / 4;
  return {
    position: [0, 0, 0],
    basis: plate ? { x: X, y: scale(Z, -1), z: Y } : { x: X, y: Y, z: Z },
    side: 1,
  };
};

/**
 * 部品の `side` を引く。左右に付けた部品では個数ごとに違うので、1 個目の値を使う。
 * 縁を縫い合わせる前に要るのは、向きだけ。垂れる角度では左右が変わらないので、探さない
 */
const sidesOf = (parts: readonly Part[], shapes: readonly PartShape[]) => {
  const indexes = new Map(parts.map(({ id }, index) => [id, index]));
  const known = new Map<number, Frame | null>();
  const frameAt = (index: number): Frame | null => {
    const [part, shape] = [parts[index], shapes[index]];
    if (part === undefined || shape === undefined) return null;
    const [placement] = part.placements;
    if (placement === undefined) return rootFrame(shape, part);
    const to = indexes.get(placement.to) ?? -1;
    const [parentPart, parent, frame] = [parts[to], shapes[to], frameOf(to)];
    if (parentPart === undefined || parent === undefined || frame === null) return null;
    const end = sharedEnd(parentPart, parent, part, shape, placement);
    return end !== null && parent.form === 'tube' && shape.form === 'tube'
      ? joinEnds(parent, shape, end, placement, frame, undefined).frame
      : joinSide(parent, shape, false, placement, frame).frame;
  };
  const frameOf = (index: number): Frame | null => {
    const found = known.get(index);
    if (found !== undefined) return found;
    const frame = frameAt(index);
    known.set(index, frame);
    return frame;
  };
  return (index: number): 1 | -1 => frameOf(index)?.side ?? 1;
};

/**
 * 山のある開いた縁に、縁どうしで付ける部品を探し、同じ 1 本の縁に沿わせる。`turns` は、部品ごとの正面の向き。
 * 形は部品ごとに 1 つなので、1 か所だけに付ける部品に限る。1 つの縁には、初めの 1 つだけを沿わせる
 */
const sewAll = (
  pattern: Pattern,
  flat: PartShape[],
): { shapes: PartShape[]; turns: ReadonlyMap<number, number> } => {
  const turns = new Map<number, number>();
  const isHilly = (shape: PartShape | undefined) =>
    shape?.form === 'tube' && shape.rings.at(-1)?.lobes !== undefined;
  // 山は編み終わりの縁にしかできない。ふつうの作品は、ここで終わる
  if (!flat.some(isHilly)) return { shapes: flat, turns };

  const { parts } = pattern;
  type Match = { child: number; parent: number; end: End; attach: End; placement: Placement };
  const matches = parts.flatMap((part, child): Match[] => {
    const [placement, ...others] = part.placements;
    if (placement === undefined || others.length > 0 || placement.tilt !== 0) return [];
    const parent = parts.findIndex(({ id }) => id === placement.to);
    const [parentPart, own, shape] = [parts[parent], flat[parent], flat[child]];
    if (parentPart === undefined || own === undefined || shape === undefined) return [];
    if (!isHilly(own) && !isHilly(shape)) return [];
    if (placement.round !== 1 && placement.round !== parentPart.rounds.length) return [];
    const end = sharedEnd(parentPart, own, part, shape, placement);
    if (end === null) return [];
    return [{ child, parent, end, attach: placement.attach ?? 'finish', placement }];
  });

  const isUsed = (index: number, at: End) =>
    matches.some(
      ({ child, parent, end, attach }) =>
        (child === index && attach === at) || (parent === index && end === at),
    );
  const sideOf = sidesOf(parts, flat);
  /** もう縫い合わせた縁 */
  const taken = new Set<string>();
  const bent = new Map<number, PartShape & { form: 'tube' }>();
  const sewn = new Map<number, Sewn>();
  const shapeAt = (index: number) => bent.get(index) ?? flat[index];
  for (const { child, parent, end, attach, placement } of matches) {
    const rims = [`${String(parent)} ${end}`, `${String(child)} ${attach}`];
    if (rims.some((rim) => taken.has(rim))) continue;
    const [own, shape] = [shapeAt(parent), shapeAt(child)];
    if (own?.form !== 'tube' || shape?.form !== 'tube') continue;
    const angle = radians(placement.angle);
    const turn = placement.angle === 0 ? 0 : angle * sideOf(parent);
    const opposite = (at: End): End => (at === 'start' ? 'finish' : 'start');
    const isBothSewn = {
      parent: isUsed(parent, opposite(end)),
      child: isUsed(child, opposite(attach)),
    };
    const seam = sewRims(own, shape, { end, attach, turn, isBothSewn });
    if (seam === null) continue;
    turns.set(child, seam.turn);
    for (const rim of rims) taken.add(rim);
    const beyond = [hasHole(shape, opposite(attach)), hasHole(own, opposite(end))];
    for (const [index, from, rings, at, isHollow] of [
      [parent, own, seam.parent, end, beyond[0]],
      [child, shape, seam.child, attach, beyond[1]],
    ] as const) {
      bent.set(index, { ...from, rings: rings ?? from.rings });
      sewn.set(index, { ...sewn.get(index), [at]: isHollow ? 'hollow' : 'closed' });
    }
  }
  return {
    turns,
    shapes: flat.map((shape, i) => {
      const [own, ends] = [bent.get(i), sewn.get(i)];
      if (own === undefined || ends === undefined || shape.form !== 'tube') return shape;
      return own.rings === shape.rings
        ? { ...shape, sewn: ends }
        : reshapePart(pattern, shape, own.rings, ends);
    }),
  };
};

/** 端に穴が開いているか */
const hasHole = ({ rings }: PartShape & { form: 'tube' }, end: End) =>
  meanRadius(rings.at(end === 'start' ? 0 : -1) ?? { y: 0, radius: 0, straight: 0 }) > 1e-3;

type Box = { min: [number, number, number]; max: [number, number, number] };
const emptyBox = (): Box => ({
  min: [Infinity, Infinity, Infinity],
  max: [-Infinity, -Infinity, -Infinity],
});
const AXES = [X, Y, Z] as const;
const growBox = (box: Box, min: Vec3, max: Vec3) => {
  for (const i of [0, 1, 2] as const) {
    box.min[i] = Math.min(box.min[i], min[i]);
    box.max[i] = Math.max(box.max[i], max[i]);
  }
};
const coverPiece = (box: Box, shape: PartShape, { position, basis }: Frame) => {
  const ranges = AXES.map((axis) => {
    const [min, max] = extent(shape, toLocal(basis, axis));
    const at = dot(position, axis);
    return [min + at, max + at] as const;
  });
  const [x = [0, 0], y = [0, 0], z = [0, 0]] = ranges;
  growBox(box, [x[0], y[0], z[0]], [x[1], y[1], z[1]]);
};
const sizeOf = ({ min, max }: Box): Size => ({
  width: max[0] - min[0],
  height: max[1] - min[1],
  depth: max[2] - min[2],
});
const volumeOf = ({ width, height, depth }: Size) => width * height * depth;

/**
 * 部品と付属品を組み立てる。土台は、どこにも付けない部品で、`top` の端を上にして立てる。
 * 付ける部品は、`attach` の端を相手の面に付け、もう一方を外へ向ける。どちらも、省くと編み終わり。
 * 座標は mm。x が見る人から見て右、y が上、z が手前で、床の高さが 0。
 * `stitches: false` なら、目の数によらず輪郭だけを計算する。寸法は、どちらでも同じ
 */
export const assemblePattern = (
  pattern: Pattern,
  { stitches = true }: { stitches?: boolean } = {},
): Assembly => {
  const { parts, accessories } = pattern;
  const partLinks = linksTo(parts);

  // 展開する前に、個数を掛けた目の数を数える
  const queue: { index: number; parent: number | null; link: Link | null }[] = [];
  parts.forEach(({ placements }, index) => {
    if (placements.length === 0) queue.push({ index, parent: null, link: null });
  });
  const counts = countPieces(parts);
  let totalStitches = 0;
  let totalPieces = 0;
  for (const { id, rounds } of parts) {
    const pieces = counts.get(id) ?? 0;
    totalPieces += pieces;
    for (const { ops } of rounds) totalStitches += pieces * roundSize(ops, pattern.gauge).count;
  }
  const detail = stitches && totalStitches <= SHAPE_LIMITS.stitches ? 'stitches' : 'surface';
  const flat = parts.flatMap(
    ({ id }) => shapePart(pattern, id, { stitches: detail === 'stitches' }) ?? [],
  );
  const { shapes, turns } = sewAll(pattern, flat);

  type Piece = Omit<PlacedPart, 'position' | 'quaternion' | 'anchor'> &
    Omit<Joint, 'direction'> & { root: boolean };
  const placed: Piece[] = [];
  const boxes: { root: string; box: Box }[] = [];
  for (let i = 0; i < queue.length && placed.length < SHAPE_LIMITS.pieces; i += 1) {
    const item = queue[i];
    const part = item && parts[item.index];
    const shape = item && shapes[item.index];
    if (item === undefined || part === undefined || shape === undefined) continue;
    const owner = item.parent === null ? undefined : placed[item.parent];
    let joint: Joint | null = null;
    if (owner !== undefined && item.link !== null) {
      const parentPart = parts[owner.shape];
      const parent = shapes[owner.shape];
      if (parentPart === undefined || parent === undefined) continue;
      const { at } = item.link;
      const end = sharedEnd(parentPart, parent, part, shape, at);
      joint =
        end !== null && parent.form === 'tube' && shape.form === 'tube'
          ? joinEnds(parent, shape, end, at, owner.frame, turns.get(item.index))
          : joinSide(parent, shape, part.stuffing !== 'firm', at, owner.frame);
    }
    const frame = joint?.frame ?? rootFrame(flat[item.index] ?? shape, part);
    const group = owner?.group ?? boxes.length;
    if (owner === undefined) boxes.push({ root: part.id, box: emptyBox() });
    const box = boxes[group]?.box;
    if (box !== undefined) coverPiece(box, shape, frame);
    const self = placed.length;
    placed.push({
      part: part.id,
      shape: item.index,
      parent: item.parent,
      placement: item.link?.placement ?? null,
      group,
      frame,
      anchor: joint?.anchor ?? frame.position,
      direction: joint?.direction ?? null,
      root: owner === undefined,
    });
    for (const link of partLinks.get(part.id) ?? []) {
      // 置ける数より先までは並べない
      if (queue.length < SHAPE_LIMITS.pieces) queue.push({ index: link.index, parent: self, link });
    }
  }

  // いちばん大きい組を真ん中に、ほかを右へ並べる
  const order = boxes
    .map(({ root, box }, group) => ({ root, box, group, size: sizeOf(box) }))
    .toSorted((a, b) => volumeOf(b.size) - volumeOf(a.size) || a.group - b.group);
  const total = emptyBox();
  const moves = new Map<number, { to: number; by: Vec3 }>();
  const groups = order.map(({ root, box, group, size }, to): PartGroup => {
    const gap = Math.max(5, (total.max[0] - total.min[0]) * 0.1);
    const by: Vec3 = [to === 0 ? 0 : total.max[0] + gap - box.min[0], -box.min[1], 0];
    moves.set(group, { to, by });
    const bounds = { min: add(box.min, by), max: add(box.max, by) };
    growBox(total, bounds.min, bounds.max);
    return { root, size, bounds };
  });
  const moveOf = (group: number) => moves.get(group) ?? { to: 0, by: [0, 0, 0] as Vec3 };

  const placedAccessories: PlacedAccessory[] = [];
  const accessoryLinks = linksTo(accessories);
  placed.forEach(({ part, shape: shapeIndex, frame, group }, parent) => {
    const shape = shapes[shapeIndex];
    if (shape === undefined) return;
    for (const { index, placement, at } of accessoryLinks.get(part) ?? []) {
      const accessory = accessories[index];
      if (accessory === undefined || placedAccessories.length >= SHAPE_LIMITS.accessories) return;
      const contact = contactAt(shape, at.round, at.angle, frame.side);
      const normal = toWorld(frame.basis, contact.normal);
      const upward = upwardOn(normal, frame.basis.z);
      const z = lean(normal, upward, at.tilt);
      const y = perpendicular(upward, z, scale(normal, -1));
      const position = add(
        add(frame.position, toWorld(frame.basis, contact.point)),
        moveOf(group).by,
      );
      growBox(total, position, position);
      placedAccessories.push({
        accessory: accessory.id,
        kind: accessory.kind,
        color: accessory.color,
        sizeMm: accessory.sizeMm ?? ACCESSORY_SIZES[accessory.kind],
        parent,
        placement,
        position,
        quaternion: toQuaternion({ x: cross(y, z), y, z }),
      });
    }
  });
  const totalAccessories = accessories.reduce(
    (sum, { placements }) => sum + countPlaced(placements, counts),
    0,
  );

  return {
    detail,
    shapes,
    pieces: placed.map(({ frame, anchor, root, group, ...piece }) => {
      const { to, by } = moveOf(group);
      return {
        ...piece,
        group: to,
        position: add(frame.position, by),
        quaternion: toQuaternion(frame.basis),
        anchor: root ? null : add(anchor, by),
      };
    }),
    accessories: placedAccessories,
    groups,
    size: groups[0]?.size ?? { height: 0, width: 0, depth: 0 },
    bounds: { min: total.min, max: total.max },
    totalStitches,
    omitted: {
      pieces: totalPieces - placed.length,
      accessories: totalAccessories - placedAccessories.length,
    },
  };
};
