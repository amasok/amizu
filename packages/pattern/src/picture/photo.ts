import type { Pattern } from '../schema.ts';
import type { Assembly, PlacedAccessory } from '../shape3d/assemble.ts';
import { add, dot, radians, rotate, subtract, X, Y, Z, type Vec3 } from '../shape3d/vector.ts';
import { partMeshes } from './mesh.ts';
import { type Camera, createPainter, place, type Placed } from './raster.ts';

/** 高さが縦に写る向き。`side` は絵 (`PICTURE_VIEWS`) と同じで正面が右、`side-left` は正面が左を向く */
export const PHOTO_YAWS = { front: 0, side: -90, 'side-left': 90, back: 180 } as const;
export type UprightView = keyof typeof PHOTO_YAWS;

/** 写真を撮った所の見積もり。写真からは分からないので、よくある撮り方の真ん中に決めておく */
export const PHOTO_CAMERA = {
  /**
   * 見下ろす角度 (度)。まっすぐ前から撮ったつもりでも、机に置いた小さい物は少し上から写る。40 cm 離れて
   * 6 cm ほど高ければ 8 度で、実際が 0 度でも 15 度でも、外れは 8 度までで済む
   */
  pitch: 8,
  /**
   * カメラから作品の真ん中までの距離。作品のいちばん長い辺の何倍か。10〜20 cm の作品を、スマートフォンを
   * 持って 30〜50 cm から撮ると 2.5 倍ほど。写る形は距離だけで決まり、画角は写る大きさしか変えない
   */
  distance: 2.5,
} as const;

/** 写した絵の中の枠。右と上が正で、単位は、作品の真ん中の奥行きでの mm */
export type Frame = { left: number; right: number; bottom: number; top: number };
export type Spot = {
  x: number;
  y: number;
  /** 作品の真ん中より、どれだけ手前か (mm) */
  depth: number;
};
export type SeenPiece = {
  frame: Frame;
  /** 相手に付ける点。どこにも付けない部品は null */
  anchor: { x: number; y: number } | null;
  depth: number;
  /** 枠の左右の端と、上下の端の、奥行きの差 (mm)。大きいほど、撮った向きの違いで枠の幅と高さが変わる */
  lean: { width: number; height: number };
  /** 見えている枠の、上から `GIRTHS` の高さでの幅。ほかの部品と接していて、自分の縁が分からなければ null */
  widths: (number | null)[];
  /** 陰になる所も入れた枠の広さのうち、見えている枠の割合 */
  share: number;
};
export type Photographed = {
  /** 部品を合わせた枠。付属品は入れない */
  whole: Frame;
  /** 見えている所。`Assembly.pieces` と同じ順で、陰になって見えなければ null */
  pieces: (SeenPiece | null)[];
  /** 付属品の真ん中。`Assembly.accessories` と同じ順で、陰になって見えなければ null */
  accessories: (Spot | null)[];
  camera: Camera;
};

/** 部品の丸みを見る高さ。見えている枠の上の端を 0、下の端を 1 とする */
const GIRTHS = [0.25, 0.5, 0.75] as const;

const EFFORT = {
  /** 絵の 1 辺 (ピクセル)。1 ピクセルが、作品の 0.5% ほど */
  cell: 200,
  /** 塗る広さの見積もりの上限。大きい部品が重なるときは、縮めて描く */
  pixels: 170_000,
} as const;
/** 塗った点の端が、面の点から求めた端とこれより近ければ、隠れていないとみなして正確なほうを使う (ピクセル) */
const SNAP = 1.5;
/** 真横を向いた平らな編み地は、面が線になって塗られない。これより薄ければ、塗った点を当てにしない (ピクセル) */
const EDGE_ON = 2;

export const photoCamera = (view: UprightView, pitch: number): Camera => {
  const [y, p] = [radians(PHOTO_YAWS[view]), radians(pitch)];
  const [cy, sy, cp, sp] = [Math.cos(y), Math.sin(y), Math.cos(p), Math.sin(p)];
  return { right: [cy, 0, -sy], up: [-sy * sp, cp, -cy * sp], toward: [sy * cp, sp, cy * cp] };
};
/** 写した後の座標では、絵の右が x、上が y、手前が z */
const FLAT: Camera = { right: X, up: Y, toward: Z };

/**
 * いちばん大きい組を、遠近のあるカメラで写したときに見えている所の枠。陰になる所を除くために、絵と同じ面を小さく
 * 塗って測る。点を先に写しておくので、塗るほうは遠近を知らなくてよい。奥行きも同じ割合で伸ばすので、平らな面は
 * 平らなまま写り、前後の順も変わらない
 */
export const photograph = (
  pattern: Pattern,
  { pieces, shapes, accessories, groups }: Assembly,
  view: UprightView,
  pitch: number = PHOTO_CAMERA.pitch,
): Photographed | null => {
  const [group] = groups;
  if (group === undefined) return null;
  const { min, max } = group.bounds;
  const middle: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const longest = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 1e-3);
  const distance = PHOTO_CAMERA.distance * longest;
  const camera = photoCamera(view, pitch);
  const project = (point: Vec3): Vec3 => {
    const from = subtract(point, middle);
    const z = dot(from, camera.toward);
    const k = distance / (distance - z);
    return [dot(from, camera.right) * k, dot(from, camera.up) * k, z * k];
  };

  const meshes = partMeshes(pattern, { shapes, pieces }, () => 0);
  const drawn = pieces.flatMap((piece, index) => {
    const mesh = piece.group === 0 ? meshes[piece.shape] : undefined;
    if (mesh === undefined) return [];
    const placed = place(mesh, piece.position, piece.quaternion, 1);
    return [{ index, placed, ...projectAll(placed, project) }];
  });
  if (drawn.length === 0) return null;
  const whole: Frame = {
    left: Math.min(...drawn.map(({ frame }) => frame.left)),
    right: Math.max(...drawn.map(({ frame }) => frame.right)),
    bottom: Math.min(...drawn.map(({ frame }) => frame.bottom)),
    top: Math.max(...drawn.map(({ frame }) => frame.top)),
  };

  const cell: number = EFFORT.cell;
  const area = drawn.reduce((sum, { frame }) => sum + areaOf(frame), 0);
  const scale = Math.min(
    (cell - 4) / Math.max(widthOf(whole), heightOf(whole), 1e-3),
    Math.sqrt(EFFORT.pixels / Math.max(area, 1e-6)),
  );
  const [x, y] = [(whole.left + whole.right) / 2, (whole.bottom + whole.top) / 2];
  const stride = cell + 1;
  const paper = { stride, rows: new Uint8Array(stride * cell), levels: 1, first: 0 };
  const most = Math.max(...drawn.map(({ placed: { mesh } }) => mesh.loops * mesh.around));
  const painter = createPainter(paper, cell, most);
  painter.begin(0, 0);
  for (const { placed } of drawn) painter.draw(placed, FLAT, scale, x, y, 0);
  const { owners, depths } = painter;

  /** その点が、いちばん手前の面より手前にあるか */
  const isSeen = ([px, py, pz]: Vec3) => {
    const column = Math.round(cell / 2 + (px - x) * scale);
    const row = Math.round(cell / 2 - (py - y) * scale);
    if (column < 0 || column >= cell || row < 0 || row >= cell) return true;
    return pz >= (depths[row * cell + column] as number);
  };

  const boxes = paintedBoxes(owners, cell, drawn.length);
  const seen: (SeenPiece | null)[] = pieces.map(() => null);
  drawn.forEach(({ index, frame, depth, lean }, i) => {
    const piece = pieces[index] as Assembly['pieces'][number];
    const fixed = piece.anchor && project(piece.anchor);
    const anchor = fixed && { x: fixed[0], y: fixed[1] };
    if (Math.min(widthOf(frame), heightOf(frame)) * scale < EDGE_ON) {
      // 塗られた所があれば見えている。その縁は、自分の真ん中より手前にあることがある
      if ((boxes[i]?.east ?? -1) >= 0 || isSeen(project(piece.position)))
        seen[index] = { frame, anchor, depth, lean, widths: GIRTHS.map(() => null), share: 1 };
      return;
    }
    const box = boxes[i];
    if (box === undefined || box.east < 0) return;
    const snap = (painted: number, exact: number) =>
      Math.abs(painted - exact) * scale <= SNAP ? exact : painted;
    const visible: Frame = {
      left: snap(x + (box.west - 0.5 - cell / 2) / scale, frame.left),
      right: snap(x + (box.east + 0.5 - cell / 2) / scale, frame.right),
      bottom: snap(y - (box.south + 0.5 - cell / 2) / scale, frame.bottom),
      top: snap(y - (box.north - 0.5 - cell / 2) / scale, frame.top),
    };
    const widths = GIRTHS.map((at) => {
      const row = Math.round(box.north + at * (box.south - box.north));
      const across = openWidth(owners.subarray(row * cell, (row + 1) * cell), i + 1, box);
      return across && across / scale;
    });
    const share = areaOf(visible) / areaOf(frame);
    seen[index] = { frame: visible, anchor, depth, lean, widths, share };
  });

  return {
    whole,
    pieces: seen,
    accessories: accessories.map((accessory) => {
      if (pieces[accessory.parent]?.group !== 0) return null;
      const point = project(centerOf(accessory));
      return isSeen(point) ? { x: point[0], y: point[1], depth: point[2] } : null;
    }),
    camera,
  };
};

export const widthOf = ({ left, right }: Frame) => right - left;
export const heightOf = ({ bottom, top }: Frame) => top - bottom;
const areaOf = (frame: Frame) => widthOf(frame) * heightOf(frame);

/** 付属品の真ん中。付ける面から少し浮いている */
const centerOf = ({ position, quaternion, sizeMm }: PlacedAccessory): Vec3 =>
  add(position, rotate(quaternion, [0, 0, sizeMm / 4]));

/** 面の点を全部写して、その枠と奥行きを返す。`placed` の点を書き換える */
const projectAll = ({ points }: Placed, project: (point: Vec3) => Vec3) => {
  const frame: Frame = { left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity };
  /** 枠の端になった点の奥行き */
  const depths: Frame = { left: 0, right: 0, bottom: 0, top: 0 };
  let [near, far] = [-Infinity, Infinity];
  for (let i = 0; i < points.length; i += 3) {
    const [x, y, z] = project([
      points[i] as number,
      points[i + 1] as number,
      points[i + 2] as number,
    ]);
    points[i] = x;
    points[i + 1] = y;
    points[i + 2] = z;
    if (z > near) near = z;
    if (z < far) far = z;
    if (x < frame.left) [frame.left, depths.left] = [x, z];
    if (x > frame.right) [frame.right, depths.right] = [x, z];
    if (y < frame.bottom) [frame.bottom, depths.bottom] = [y, z];
    if (y > frame.top) [frame.top, depths.top] = [y, z];
  }
  const lean = {
    width: Math.abs(depths.right - depths.left),
    height: Math.abs(depths.top - depths.bottom),
  };
  return { frame, depth: (near + far) / 2, lean };
};

/** 横 1 行の中で、`own` の左の端から右の端まで。どちらかの端が背景でなければ、陰の縁かもしれないので null */
const openWidth = (
  row: Uint16Array,
  own: number,
  { west, east }: { west: number; east: number },
): number | null => {
  let [from, to] = [west, east];
  while (from <= to && row[from] !== own) from += 1;
  while (to >= from && row[to] !== own) to -= 1;
  return from > to || (row[from - 1] ?? 0) !== 0 || (row[to + 1] ?? 0) !== 0 ? null : to - from + 1;
};

/** 描いた順の、塗った点の範囲 */
const paintedBoxes = (owners: Uint16Array, cell: number, count: number) => {
  const boxes = Array.from({ length: count }, () => ({
    west: cell,
    east: -1,
    north: cell,
    south: -1,
  }));
  for (let row = 0; row < cell; row += 1) {
    const start = row * cell;
    for (let column = 0; column < cell;) {
      const own = owners[start + column] as number;
      const from = column;
      // 同じ物が続く間は、まとめて進める
      do column += 1;
      while (column < cell && owners[start + column] === own);
      const box = boxes[own - 1];
      if (box === undefined) continue;
      if (from < box.west) box.west = from;
      if (column - 1 > box.east) box.east = column - 1;
      if (row < box.north) box.north = row;
      box.south = row;
    }
  }
  return boxes;
};
