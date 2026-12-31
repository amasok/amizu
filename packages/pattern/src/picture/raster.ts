import type { Quaternion, Vec3 } from '../shape3d/vector.ts';
import { FACE, type Mesh } from './mesh.ts';

/** 見る向き。`right` と `up` は絵の右と上、`toward` は見る人の側 */
export type Camera = { right: Vec3; up: Vec3; toward: Vec3 };

export type Paper = {
  /** 1 行の長さ。絵の幅より 1 大きい (行の先頭に、PNG のフィルタの番号の 0 が入る) */
  stride: number;
  rows: Uint8Array;
  /** 色ごとの明るさの段階。色 `c` の明るさ `l` は、番号 `first + c * levels + l` */
  levels: number;
  first: number;
};

/** 光の向き。絵の左上の手前から */
const LIGHT = { right: -0.42, up: 0.55, toward: 0.72 } as const;
/** 段の下の端を暗くする割合。段の筋になる */
const GROOVE = 0.24;
/** 段がこれより細かければ、筋を付けない (ピクセル) */
const GROOVE_FROM = 2.5;
/** 内側の面の明るさ */
const INSIDE = 0.45;

export const grooveOf = (roundMm: number, scale: number) =>
  roundMm * scale >= GROOVE_FROM ? GROOVE : 0;

/** 作品全体の座標に置いた面 */
export type Placed = {
  mesh: Mesh;
  points: Float32Array;
  normals: Float32Array;
  min: [number, number, number];
  max: [number, number, number];
};

/** 点を `size` 倍して、回して、動かす */
export const place = (mesh: Mesh, position: Vec3, q: Quaternion, size: number): Placed => {
  const [x, y, z, w] = q;
  const [m00, m01, m02] = [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)];
  const [m10, m11, m12] = [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)];
  const [m20, m21, m22] = [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
  const [px, py, pz] = position;
  const points = new Float32Array(mesh.points.length);
  const normals = new Float32Array(mesh.points.length);
  let [x0, y0, z0, x1, y1, z1] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i += 3) {
    const a = (mesh.points[i] as number) * size;
    const b = (mesh.points[i + 1] as number) * size;
    const c = (mesh.points[i + 2] as number) * size;
    const u = m00 * a + m01 * b + m02 * c + px;
    const v = m10 * a + m11 * b + m12 * c + py;
    const t = m20 * a + m21 * b + m22 * c + pz;
    points[i] = u;
    points[i + 1] = v;
    points[i + 2] = t;
    if (u < x0) x0 = u;
    if (u > x1) x1 = u;
    if (v < y0) y0 = v;
    if (v > y1) y1 = v;
    if (t < z0) z0 = t;
    if (t > z1) z1 = t;
    const d = mesh.normals[i] as number;
    const e = mesh.normals[i + 1] as number;
    const f = mesh.normals[i + 2] as number;
    normals[i] = m00 * d + m01 * e + m02 * f;
    normals[i + 1] = m10 * d + m11 * e + m12 * f;
    normals[i + 2] = m20 * d + m21 * e + m22 * f;
  }
  return { mesh, points, normals, min: [x0, y0, z0], max: [x1, y1, z1] };
};

/** 1 こまずつ描く。奥行きの控えは、こまの間で使い回す */
export const createPainter = (paper: Paper, cell: number, most: number) => {
  const { rows, stride, levels, first } = paper;
  const depths = new Float32Array(cell * cell);
  const owners = new Uint16Array(cell * cell);
  const xs = new Float32Array(most);
  const ys = new Float32Array(most);
  const zs = new Float32Array(most);
  const lights = new Float32Array(most);
  let origin = 0;
  let owner = 0;
  /** このこまで、描いた物が入る範囲 */
  let [west, east, north, south] = [cell, 0, cell, 0];

  /**
   * 四角 1 つ (`a`・`b` が下の輪、`c`・`d` が上の輪の点の番号)。横の線ごとに塗る。
   * 奥行きと明るさは、2 本の対角線から決めた傾きで、面の上をまっすぐに変わるとみなす
   */
  const fill = (
    a: number,
    b: number,
    c: number,
    d: number,
    area: number,
    base: number,
    dim: number,
    drop: number,
  ) => {
    const ay = ys[a] as number;
    const by = ys[b] as number;
    const cy = ys[c] as number;
    const dy = ys[d] as number;
    const low = Math.max(0, Math.ceil(Math.min(ay, by, cy, dy)));
    const high = Math.min(cell - 1, Math.ceil(Math.max(ay, by, cy, dy)) - 1);
    if (low > high) return;
    const ax = xs[a] as number;
    const bx = xs[b] as number;
    const cx = xs[c] as number;
    const dx = xs[d] as number;
    const az = zs[a] as number;
    const bz = zs[b] as number;
    const cz = zs[c] as number;
    const dz = zs[d] as number;
    const al = (lights[a] as number) * dim - drop;
    const bl = (lights[b] as number) * dim - drop;
    const cl = (lights[c] as number) * dim;
    const dl = (lights[d] as number) * dim;
    const adx = dx - ax;
    const ady = dy - ay;
    const bcx = cx - bx;
    const bcy = cy - by;
    const zx = ((dz - az) * bcy - (cz - bz) * ady) / area;
    const zy = ((cz - bz) * adx - (dz - az) * bcx) / area;
    const lx = ((dl - al) * bcy - (cl - bl) * ady) / area;
    const ly = ((cl - bl) * adx - (dl - al) * bcx) / area;
    const mx = (ax + bx + cx + dx) / 4;
    const my = (ay + by + cy + dy) / 4;
    const mz = (az + bz + cz + dz) / 4;
    const ml = (al + bl + cl + dl) / 4;
    const ab = (bx - ax) / (by - ay);
    const bd = (dx - bx) / (dy - by);
    const dc = (cx - dx) / (cy - dy);
    const ca = (ax - cx) / (ay - cy);
    for (let y = low; y <= high; y += 1) {
      let from = cell;
      let to = 0;
      if (ay <= y !== by <= y) {
        const x = ax + (y - ay) * ab;
        if (x < from) from = x;
        if (x > to) to = x;
      }
      if (by <= y !== dy <= y) {
        const x = bx + (y - by) * bd;
        if (x < from) from = x;
        if (x > to) to = x;
      }
      if (dy <= y !== cy <= y) {
        const x = dx + (y - dy) * dc;
        if (x < from) from = x;
        if (x > to) to = x;
      }
      if (cy <= y !== ay <= y) {
        const x = cx + (y - cy) * ca;
        if (x < from) from = x;
        if (x > to) to = x;
      }
      const start = from > 0 ? Math.ceil(from) : 0;
      const end = to < cell ? Math.ceil(to) : cell;
      let z = mz + (start - mx) * zx + (y - my) * zy;
      let light = ml + (start - mx) * lx + (y - my) * ly;
      let at = y * cell + start;
      const shift = origin + y * stride - y * cell;
      for (const stop = y * cell + end; at < stop; at += 1) {
        if (z > (depths[at] as number)) {
          depths[at] = z;
          owners[at] = owner;
          const level = light | 0;
          rows[shift + at] = base + (level < 0 ? 0 : level >= levels ? levels - 1 : level);
        }
        z += zx;
        light += lx;
      }
    }
  };

  const draw = (
    { mesh, points, normals }: Placed,
    { right, up, toward }: Camera,
    scale: number,
    centerX: number,
    centerY: number,
    /** 段の筋の濃さ */
    groove: number,
  ) => {
    const { loops, around, colors, kinds } = mesh;
    const [rx, ry, rz] = right;
    const [ux, uy, uz] = up;
    const [tx, ty, tz] = toward;
    const nx = LIGHT.right * rx + LIGHT.up * ux + LIGHT.toward * tx;
    const ny = LIGHT.right * ry + LIGHT.up * uy + LIGHT.toward * ty;
    const nz = LIGHT.right * rz + LIGHT.up * uz + LIGHT.toward * tz;
    const middle = cell / 2;
    const count = loops * around;
    for (let i = 0, k = 0; i < count; i += 1, k += 3) {
      const x = points[k] as number;
      const y = points[k + 1] as number;
      const z = points[k + 2] as number;
      const sx = middle + (rx * x + ry * y + rz * z - centerX) * scale;
      const sy = middle - (ux * x + uy * y + uz * z - centerY) * scale;
      xs[i] = sx;
      ys[i] = sy;
      if (sx < west) west = sx;
      if (sx > east) east = sx;
      if (sy < north) north = sy;
      if (sy > south) south = sy;
      zs[i] = tx * x + ty * y + tz * z;
      const facing =
        nx * (normals[k] as number) +
        ny * (normals[k + 1] as number) +
        nz * (normals[k + 2] as number);
      lights[i] = (0.28 + 0.72 * (facing > 0 ? facing : 0)) * levels;
    }
    for (let i = 0; i + 1 < loops; i += 1) {
      const kind = kinds[i] as number;
      if (kind === FACE.hidden) continue;
      const drop = kind === FACE.round ? groove * levels : 0;
      const dim = kind === FACE.inside ? INSIDE : 1;
      const row = i * around;
      for (let j = 0; j < around; j += 1) {
        const next = j + 1 === around ? 0 : j + 1;
        const a = row + j;
        const b = row + next;
        const c = a + around;
        const d = b + around;
        // 裏を向いた面は描かない
        const area =
          ((xs[d] as number) - (xs[a] as number)) * ((ys[c] as number) - (ys[b] as number)) -
          ((xs[c] as number) - (xs[b] as number)) * ((ys[d] as number) - (ys[a] as number));
        if (area > 0.01) {
          fill(a, b, c, d, area, first + (colors[row + j] as number) * levels, dim, drop);
        }
      }
    }
  };

  return {
    /** いまのこまの点ごとの、見えている物の番号 (描いた順に 1 から。何もなければ 0) と、その奥行き */
    owners,
    depths,
    /** 新しいこまを始める */
    begin: (left: number, top: number) => {
      depths.fill(-Infinity);
      owners.fill(0);
      origin = top * stride + left + 1;
      owner = 0;
      [west, east, north, south] = [cell, 0, cell, 0];
    },
    draw: (...given: Parameters<typeof draw>) => {
      owner += 1;
      draw(...given);
    },
    /** 部品と部品、部品と背景の境目に線を引く。同じ色の部品が重なっても、見分けられるように */
    outline: (ink: number) => {
      const left = Math.max(0, Math.floor(west) - 1);
      const right = Math.min(cell - 1, Math.ceil(east) + 1);
      const bottom = Math.min(cell - 1, Math.ceil(south) + 1);
      for (let y = Math.max(0, Math.floor(north) - 1); y < bottom; y += 1) {
        let d = y * cell + left;
        let p = origin + y * stride + left;
        for (let x = left; x < right; x += 1, d += 1, p += 1) {
          const own = owners[d];
          if (own !== owners[d + 1] || own !== owners[d + cell]) rows[p] = ink;
        }
      }
    },
  };
};
