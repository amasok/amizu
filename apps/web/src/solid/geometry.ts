import {
  type Mark,
  type PartShape,
  type Ring,
  ringFacing,
  ringPoint,
  rowPoint,
  STITCH_HEIGHTS,
} from '@amizu/pattern';
import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

type P3 = readonly [x: number, y: number, z: number];
type P2 = readonly [x: number, y: number];

const build = (positions: number[], normals: number[], index: number[], colors?: number[]) => {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  if (colors) geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.setIndex(index);
  return geometry;
};

/** 部品を 1 つにまとめる。元のものは、もう使わないので捨てる */
export const merge = (geometries: BufferGeometry[]): BufferGeometry => {
  const merged = mergeGeometries(geometries);
  for (const geometry of geometries) geometry.dispose();
  return merged;
};

const FRONT = new Vector3(0, 0, 1);

/** 点を通る糸。断面は、横 `radius`、手前と奥 `depth` の長円で、両端は丸く閉じる */
export function strand(
  points: readonly P3[],
  radius: number,
  depth: number,
  sides: number,
): BufferGeometry {
  const path = points.map((point) => new Vector3(...point));
  const positions: number[] = [];
  const normals: number[] = [];
  const index: number[] = [];
  const ring = (center: Vector3, along: Vector3, size: number, tip: number) => {
    const side = new Vector3().crossVectors(along, FRONT).normalize();
    const out = new Vector3().crossVectors(side, along).normalize();
    for (let i = 0; i < sides; i += 1) {
      const angle = (2 * Math.PI * i) / sides;
      const [x, z] = [Math.cos(angle), Math.sin(angle)];
      const at = center
        .clone()
        .addScaledVector(side, x * radius * size)
        .addScaledVector(out, z * depth * size);
      const normal = new Vector3()
        .addScaledVector(side, (x / radius) * Math.max(size, 0.05))
        .addScaledVector(out, (z / depth) * Math.max(size, 0.05))
        .normalize()
        .addScaledVector(along, tip)
        .normalize();
      positions.push(at.x, at.y, at.z);
      normals.push(normal.x, normal.y, normal.z);
    }
  };
  const rings: { center: Vector3; along: Vector3; size: number; tip: number }[] = [];
  path.forEach((point, i) => {
    const before = path[i - 1];
    const after = path[i + 1];
    const along = new Vector3().subVectors(after ?? point, before ?? point).normalize();
    if (!before) {
      rings.push({
        center: point.clone().addScaledVector(along, -radius * 0.6),
        along,
        size: 0.35,
        tip: -2,
      });
    }
    rings.push({ center: point, along, size: 1, tip: 0 });
    if (!after) {
      rings.push({
        center: point.clone().addScaledVector(along, radius * 0.6),
        along,
        size: 0.35,
        tip: 2,
      });
    }
  });
  for (const { center, along, size, tip } of rings) ring(center, along, size, tip);
  for (let i = 0; i + 1 < rings.length; i += 1) {
    for (let j = 0; j < sides; j += 1) {
      const [a, b] = [i * sides + j, i * sides + ((j + 1) % sides)];
      index.push(a, a + sides, b, b, a + sides, b + sides);
    }
  }
  // 両端のふた
  const last = (rings.length - 1) * sides;
  for (let j = 1; j + 1 < sides; j += 1) {
    index.push(0, j, j + 1, last, last + j + 1, last + j);
  }
  return build(positions, normals, index);
}

/** `points` を、なめらかな線にして `count` 個に分ける (Catmull-Rom) */
const smooth = (points: readonly P3[], count: number): P3[] =>
  Array.from({ length: count + 1 }, (_, i) => {
    const at = (i / count) * (points.length - 1);
    const from = Math.min(Math.floor(at), points.length - 2);
    const t = at - from;
    const pick = (k: number) => points[Math.min(Math.max(k, 0), points.length - 1)] ?? [0, 0, 0];
    const [a, b, c, d] = [pick(from - 1), pick(from), pick(from + 1), pick(from + 2)];
    const on = (axis: 0 | 1 | 2) =>
      0.5 *
      (2 * b[axis] +
        (c[axis] - a[axis]) * t +
        (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis]) * t * t +
        (3 * b[axis] - a[axis] - 3 * c[axis] + d[axis]) * t * t * t);
    return [on(0), on(1), on(2)];
  });

/** 目の立体の種類。細編みは V 字、長編みなどは柱と頭、鎖と引き抜きは輪 1 つ、玉編みはふくらみ */
export type StitchForm = 'v' | 'chain' | 'hdc' | 'dc' | 'tr' | 'popcorn';
export const FORMS = {
  ch: 'chain',
  sl: 'chain',
  sc: 'v',
  hdc: 'hdc',
  dc: 'dc',
  tr: 'tr',
  popcorn: 'popcorn',
} as const;

const mirror = (points: readonly P3[]): P3[] => points.map(([x, y, z]) => [-x, y, z]);

/** 1 目。幅・高さ・厚みがどれも 1 の箱に合わせる。`fine` は、目が少なくて細かく描けるとき */
export function stitchGeometry(form: StitchForm, fine: boolean): BufferGeometry {
  const sides = fine ? 8 : 4;
  const steps = fine ? 6 : 2;
  const line = (points: readonly P3[], radius: number, depth: number, count = steps) =>
    strand(smooth(points, count), radius, depth, sides);
  const both = (points: readonly P3[], radius: number, depth: number, count = steps) => [
    line(points, radius, depth, count),
    line(mirror(points), radius, depth, count),
  ];
  if (form === 'v') {
    // 下は前の段の目にもぐり、上は隣の目と並ぶ
    const leg: P3[] = [
      [0.07, -0.6, -0.3],
      [0.17, -0.2, 0.18],
      [0.29, 0.16, 0.16],
      [0.35, 0.46, -0.32],
    ];
    return merge(both(leg, 0.165, 0.42));
  }
  if (form === 'chain') {
    const half: P3[] = [
      [-0.56, 0, -0.2],
      [-0.2, 0.34, 0.1],
      [0.25, 0.34, 0.1],
      [0.58, 0, -0.1],
    ];
    const other = half.map(([x, y, z]): P3 => [x, -y, z]);
    return merge([line(half, 0.13, 0.4), line(other, 0.13, 0.4)]);
  }
  // 高さと幅の比をそろえた寸法で作ってから、高さ 1 に縮める
  const tall = STITCH_HEIGHTS[form];
  const top = tall / 2;
  if (form === 'popcorn') {
    const [rows, around] = fine ? [10, 20] : [5, 10];
    const positions: number[] = [];
    const normals: number[] = [];
    const index: number[] = [];
    for (let i = 0; i <= rows; i += 1) {
      const up = (Math.PI * i) / rows;
      for (let j = 0; j <= around; j += 1) {
        const turn = (2 * Math.PI * j) / around;
        const ridge = 1 + 0.12 * Math.cos(turn * 5);
        const [x, z] = [Math.sin(up) * Math.cos(turn), Math.sin(up) * Math.sin(turn)];
        positions.push(x * 0.46 * ridge, -Math.cos(up) * 0.54, z * 0.9 * ridge + 0.25);
        const normal = new Vector3(x / 0.46, (-Math.cos(up) * tall) / 1.1, z / 0.9).normalize();
        normals.push(normal.x, normal.y, normal.z);
        if (i < rows && j < around) {
          const a = i * (around + 1) + j;
          index.push(a, a + around + 1, a + 1, a + 1, a + around + 1, a + around + 2);
        }
      }
    }
    return build(positions, normals, index);
  }
  const post: P3[] = [
    [0.12, -top - 0.12, -0.2],
    [0.11, -top * 0.3, 0.1],
    [0.09, top * 0.4, 0.1],
    [0.1, top - 0.12, 0],
  ];
  const head: P3[] = [
    [-0.5, top - 0.02, -0.1],
    [-0.15, top + 0.06, 0.15],
    [0.2, top + 0.06, 0.15],
    [0.52, top - 0.02, -0.05],
  ];
  const foot = head.map(([x, y, z]): P3 => [x, 2 * top - 0.2 - y, z]);
  const wraps = { hdc: [0.35], dc: [0.05], tr: [-0.5, 0.45] }[form].map((at) =>
    line(
      [
        [-0.24, at - 0.1, -0.05],
        [0, at, 0.42],
        [0.24, at + 0.1, -0.05],
      ],
      0.1,
      0.25,
    ),
  );
  const geometry = merge([
    ...both(post, 0.115, 0.36),
    line(head, 0.1, 0.38),
    line(foot, 0.1, 0.38),
    ...wraps,
  ]);
  return geometry.scale(1, 1 / tall, 1);
}

/** 立体に並べる記号。`size` は、増し目でできる目か、減らし目でまとめる目の数 */
export interface Glyph {
  mark: Mark;
  size: number;
}
export const glyphKey = ({ mark, size }: Glyph) => `${mark} ${String(size)}`;
/** 記号の高さ。細編み 1 目の幅が 1 */
export const glyphHeight = ({ mark }: Glyph) =>
  mark === 'inc' || mark === 'dec' ? 1 : STITCH_HEIGHTS[mark];

const WEIGHT = 0.13;
/** 幅のある平らな線。手前 (z) を向く */
const ribbon = (lines: readonly (readonly P2[])[]) => {
  const positions: number[] = [];
  const index: number[] = [];
  for (const points of lines) {
    points.forEach((from, i) => {
      const to = points[i + 1];
      if (to === undefined) return;
      const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
      const k = WEIGHT / 2 / Math.max(Math.hypot(dx, dy), 1e-6);
      const [ux, uy] = [dx * k, dy * k];
      const at = positions.length / 3;
      // 角がつながるように、両端を少し延ばす
      for (const [[x, y], way] of [[from, -0.6] as const, [to, 0.6] as const]) {
        positions.push(x + ux * way - uy, y + uy * way + ux, 0);
        positions.push(x + ux * way + uy, y + uy * way - ux, 0);
      }
      index.push(at, at + 1, at + 2, at + 2, at + 1, at + 3);
    });
  }
  return build(
    positions,
    positions.map((_, i) => (i % 3 === 2 ? 1 : 0)),
    index,
  );
};
const arc = (count: number, at: (t: number) => P2): P2[] =>
  Array.from({ length: count + 1 }, (_, i) => at(i / count));

/** 編み図の記号 (JIS L 0201)。平らな記号図と同じ形 */
export function glyphGeometry({ mark, size }: Glyph): BufferGeometry {
  const top = STITCH_HEIGHTS[mark === 'inc' || mark === 'dec' ? 'sc' : mark] / 2;
  const fan = (count: number, half: number) =>
    Array.from({ length: count }, (_, i) => ((2 * i) / Math.max(count - 1, 1) - 1) * half);
  switch (mark) {
    case 'sc':
      return ribbon([
        [
          [-0.3, -0.3],
          [0.3, 0.3],
        ],
        [
          [-0.3, 0.3],
          [0.3, -0.3],
        ],
      ]);
    case 'inc':
    case 'dec': {
      const up = mark === 'inc' ? 0.34 : -0.34;
      const half = Math.min(0.28 + (size - 2) * 0.08, 0.55);
      return ribbon(
        fan(size, half).map((x) => [
          [0, -up],
          [x, up],
        ]),
      );
    }
    case 'ch':
      return ribbon([
        arc(16, (t) => [0.4 * Math.cos(2 * Math.PI * t), 0.18 * Math.sin(2 * Math.PI * t)]),
      ]);
    case 'sl': {
      const rim = arc(16, (t) => [
        0.17 * Math.cos(2 * Math.PI * t),
        0.17 * Math.sin(2 * Math.PI * t),
      ]);
      const positions = [0, 0, 0, ...rim.flatMap(([x, y]) => [x, y, 0])];
      return build(
        positions,
        positions.map((_, i) => (i % 3 === 2 ? 1 : 0)),
        rim.slice(1).flatMap((_, i) => [0, i + 1, i + 2]),
      );
    }
    case 'popcorn':
      return ribbon(
        [-0.34, 0, 0.34].map((bulge) =>
          arc(10, (t) => [bulge * Math.sin(Math.PI * t), (2 * t - 1) * (top - 0.1)]),
        ),
      );
    case 'hdc':
    case 'dc':
    case 'tr': {
      const head = top - 0.08;
      const bottom = -top + 0.12;
      const lines: P2[][] = [
        [
          [-0.27, head],
          [0.27, head],
        ],
      ];
      for (const x of size > 1 ? fan(size, 0.3) : [0]) {
        lines.push([
          [x, bottom],
          [0, head],
        ]);
        for (const part of { hdc: [], dc: [0.55], tr: [0.42, 0.62] }[mark]) {
          const [cx, cy] = [x * (1 - part), bottom + (head - bottom) * part];
          lines.push([
            [cx - 0.2, cy + 0.1],
            [cx + 0.2, cy - 0.1],
          ]);
        }
      }
      return ribbon(lines);
    }
  }
}

/** 形の面に塗る色。`round` は 1 から、`place` は編み始めからの割合 (0 以上 1 未満) */
export type Paint = (round: number, place: number) => readonly [number, number, number];

/** 部品の輪を、細かく分けたときに何枚にするか。山のある部品は、輪郭の点と同じ数まで分ける */
export function finestOf(shape: PartShape): number {
  const isUneven = (ring: Ring) => ring.lobes !== undefined;
  const lobes = shape.form === 'tube' ? shape.rings.find(isUneven)?.lobes : undefined;
  return Math.max(48, lobes?.out.length ?? 0);
}

interface SurfaceOptions {
  /** 編み地の外側の面から、外へ何 mm 動かすか */
  offset: number;
  /** 1 段を、まわりに何枚に分けるか */
  around: number;
  seam: number;
  paint: Paint;
  /** 面を張らない段 */
  skip?: ReadonlySet<number>;
}

/** 部品の輪郭の面。段の境目で色がにじまないように、段ごとに点を分ける */
export function surfaceGeometry(shape: PartShape, options: SurfaceOptions): BufferGeometry {
  const { offset, around, seam, paint, skip } = options;
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];
  const put = (at: P3, normal: P3, color: readonly number[]) => {
    positions.push(...at);
    normals.push(...normal);
    colors.push(...color);
  };
  const quad = (at: number, width: number, flip = false) => {
    for (let j = 0; j < width; j += 1) {
      const [a, b, c, d] = [at + 2 * j, at + 2 * j + 1, at + 2 * j + 2, at + 2 * j + 3];
      if (flip) index.push(a, b, c, c, b, d);
      else index.push(a, c, b, b, c, d);
    }
  };

  if (shape.form === 'tube') {
    const { rings } = shape;
    /** 段の面の傾き。輪の半径と高さの変わり方 */
    const slopes = rings.slice(1).map((ring, i) => {
      const before = rings[i] ?? ring;
      const [dr, dy] = [ring.radius - before.radius, ring.y - before.y];
      const length = Math.hypot(dr, dy);
      return length > 1e-6 ? ([dr / length, dy / length] as const) : ([0, 1] as const);
    });
    const slopeAt = (i: number) => {
      const [a, b] = [slopes[i - 1] ?? slopes[i], slopes[i] ?? slopes[i - 1]];
      const [dr, dy] = [(a?.[0] ?? 0) + (b?.[0] ?? 0), (a?.[1] ?? 1) + (b?.[1] ?? 1)];
      const length = Math.hypot(dr, dy);
      return length > 1e-6 ? [dr / length, dy / length] : [0, 1];
    };
    rings.slice(1).forEach((above, i) => {
      const below = rings[i];
      if (below === undefined || skip?.has(i + 1)) return;
      const start = positions.length / 3;
      for (let j = 0; j <= around; j += 1) {
        const u = j / around;
        const color = paint(i + 1, (u - seam + 1) % 1);
        for (const [ring, at] of [[below, i] as const, [above, i + 1] as const]) {
          const { x, y, z, out } = ringPoint(ring, u);
          const [before, after] = [rings[at - 1] ?? ring, rings[at + 1] ?? ring];
          if (ring.lobes ?? before.lobes ?? after.lobes) {
            // 山や張り出しの近くは、場所ごとに面の向きが違う
            const normal = ringFacing(before, after, u).out;
            const inward = Math.max(offset, -0.9 * ring.radius);
            put(
              [x + normal[0] * inward, y + normal[1] * inward, z + normal[2] * inward],
              normal,
              color,
            );
            continue;
          }
          const [dr = 0, dy = 1] = slopeAt(at);
          const normal: P3 = [out[0] * dy, -dr, out[2] * dy];
          // 内側へ動かしても、反対の側へ突き抜けないようにする
          const inward = Math.max(offset * dy, -0.9 * ring.radius);
          put([x + out[0] * inward, ring.y - dr * offset, z + out[2] * inward], normal, color);
        }
      }
      quad(start, around, true);
    });
    return build(positions, normals, index, colors);
  }

  const { rows, thickness } = shape;
  const half = Math.max(thickness / 2 + offset, 0.05);
  rows.slice(1).forEach((above, i) => {
    const below = rows[i];
    if (below === undefined || skip?.has(i + 1)) return;
    const reversed = i % 2 === 1;
    // 編み始めの点から広がる扇の 1 段目は、下の辺が 1 点になる
    const lower = { ...above, y: below.y };
    for (const side of [1, -1] as const) {
      const start = positions.length / 3;
      for (let j = 0; j <= around; j += 1) {
        const u = j / around - 0.5;
        const place = reversed ? u + 0.5 : 0.5 - u;
        const color = paint(i + 1, Math.min(Math.max(place, 0), 0.9999));
        for (const row of [lower, above]) {
          const [x, y] = rowPoint(row, u);
          put([x, y, side * half], [0, 0, side], color);
        }
      }
      quad(start, around, side === -1);
    }
    // 左右の端の厚み
    for (const u of [-0.5, 0.5]) {
      const angle = u * above.sweep;
      const way = Math.sign(u);
      const normal: P3 = [way * Math.cos(angle), -way * Math.sin(angle), 0];
      const color = paint(i + 1, reversed === u > 0 ? 0.9999 : 0);
      const start = positions.length / 3;
      for (const z of [half, -half]) {
        for (const row of [lower, above]) {
          const [x, y] = rowPoint(row, u);
          put([x, y, z], normal, color);
        }
      }
      quad(start, 1, u < 0);
    }
  });
  return build(positions, normals, index, colors);
}
