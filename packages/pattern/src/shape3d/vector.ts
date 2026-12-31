/** x は見る人から見て右、y は上、z は見る人の側。Three.js と同じ右手系で、単位は mm */
export type Vec3 = readonly [x: number, y: number, z: number];
export type Quaternion = readonly [x: number, y: number, z: number, w: number];
/** 部品の中の x・y・z の軸が、作品全体のどちらを向くか */
export type Basis = { x: Vec3; y: Vec3; z: Vec3 };

export const X: Vec3 = [1, 0, 0];
export const Y: Vec3 = [0, 1, 0];
export const Z: Vec3 = [0, 0, 1];

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const subtract = (a: Vec3, b: Vec3): Vec3 => add(a, scale(b, -1));
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** 長さを 1 にする。短すぎて向きが決まらないときは `fallback` */
export const normalize = (a: Vec3, fallback: Vec3): Vec3 => {
  const length = Math.sqrt(dot(a, a));
  return length > 1e-6 ? scale(a, 1 / length) : fallback;
};
/** `axis` に垂直な部分の向き */
export const perpendicular = (a: Vec3, axis: Vec3, fallback: Vec3): Vec3 =>
  normalize(subtract(a, scale(axis, dot(a, axis))), fallback);

export const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** 部品の中の向きを、作品全体の向きにする */
export const toWorld = ({ x, y, z }: Basis, a: Vec3): Vec3 =>
  add(add(scale(x, a[0]), scale(y, a[1])), scale(z, a[2]));
export const toLocal = ({ x, y, z }: Basis, a: Vec3): Vec3 => [dot(a, x), dot(a, y), dot(a, z)];

export const toQuaternion = ({ x, y, z }: Basis): Quaternion => {
  const [m00, m10, m20] = x;
  const [m01, m11, m21] = y;
  const [m02, m12, m22] = z;
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = 2 * Math.sqrt(trace + 1);
    return [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4];
  }
  if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    return [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  }
  if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    return [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s];
  }
  const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
  return [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s];
};

/** 部品の中の向きを、`q` で作品全体の向きにする */
export const rotate = ([x, y, z, w]: Quaternion, a: Vec3): Vec3 => {
  const turn: Vec3 = [x, y, z];
  const side = scale(cross(turn, a), 2);
  return add(add(a, scale(side, w)), cross(turn, side));
};
