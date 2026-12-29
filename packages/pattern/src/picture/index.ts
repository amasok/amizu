import type { Accessory, Pattern } from '../schema.ts';
import { assemblePattern, type Assembly } from '../shape3d/assemble.ts';
import { dot, radians, type Vec3 } from '../shape3d/vector.ts';
import { write } from './label.ts';
import { accessoryMesh, finenessOf, openEnds, partMesh } from './mesh.ts';
import { type Camera, createPainter, grooveOf, type Paper, place, type Placed } from './raster.ts';

/** 色の番号で描いた絵 */
export type Picture = {
  width: number;
  height: number;
  /** 上の行から順に、色の番号を並べたもの。行の先頭に 0 が 1 つ入る (PNG に入れるときの並べ方) */
  rows: Uint8Array;
  /** 1 色に赤・緑・青の 3 つ */
  palette: Uint8Array;
};

/**
 * 絵のこま。`yaw` は見る人が右へ回った角度、`pitch` は上から見下ろす角度で、Web の 3D と同じ。
 * 横は、正面が絵の右を向く。上は正面が絵の下、下は正面が絵の上
 */
export const PICTURE_VIEWS = [
  { name: 'front', label: 'FRONT', yaw: 0, pitch: 0 },
  { name: 'side', label: 'SIDE FRONT>', yaw: -90, pitch: 0 },
  { name: 'back', label: 'BACK', yaw: 180, pitch: 0 },
  { name: 'top', label: 'TOP FRONTv', yaw: 0, pitch: 90 },
  { name: 'bottom', label: 'BOTTOM FRONT^', yaw: 0, pitch: -90 },
  { name: 'angle', label: 'ANGLE', yaw: 35, pitch: 25 },
] as const;
export type PictureView = (typeof PICTURE_VIEWS)[number]['name'];
export const isPictureView = (name: string): name is PictureView =>
  PICTURE_VIEWS.some((view) => view.name === name);
const COLUMNS = 3;

/**
 * 1 枚にかける手間。Workers の Free プランの CPU 時間 (1 回 10 ms) に、組み立てと圧縮も合わせて収めるため。
 * 超えそうなら、細かさを落とす
 */
const EFFORT = {
  /** 部品の輪を何角形で描くか。面の数が `faces` を超えなければ、細かいほうを使う */
  around: [24, 16, 12, 8],
  faces: 6_000,
  /** いちばん粗い輪でもこれを超えるなら、段をまとめる */
  mostFaces: 10_000,
  /**
   * 1 こまの大きさ (ピクセル)。塗る広さの見積もりが `pixels` を超えたら、小さいほうにする。
   * それでも超えるなら描かない。ふつうの作品は 10〜20 万ほど
   */
  cell: { fine: 160, coarse: 100 },
  /**
   * 1 つの向きだけを描くときのこま。塗る広さが 6 こまの絵か `alonePixels` を超えない、いちばん大きいもの。
   * 点を回す手間と線を引く手間が 1 こま分で済むので、ここまでなら 6 こまの絵より軽い
   */
  alone: [360, 300, 240],
  alonePixels: 170_000,
  pixels: 600_000,
} as const;
/** 1 色の明るさの段階。色が多ければ減らす (PNG のパレットは 256 色まで) */
const LEVELS = 10;

/** 色の決まっていない付属品の色。Web の 3D と同じ */
const ACCESSORY_COLORS: Record<Accessory['kind'], string> = {
  'safety-eye': '#23202b',
  button: '#d8c3a0',
  nose: '#23202b',
  embroidery: '#23202b',
  ring: '#a9adbb',
  other: '#b8a9d6',
};

/** パレットの先頭。順に、背景・線と文字・こまの境目。背景は、白い糸でも黒い糸でも見える色にする */
const FIXED = [
  [206, 214, 226],
  [52, 50, 62],
  [150, 158, 174],
] as const;
const INK = 1;
const BORDER = 2;

const cameraOf = ({ yaw, pitch }: { yaw: number; pitch: number }): Camera => {
  const [y, p] = [radians(yaw), radians(pitch)];
  const [cy, sy, cp, sp] = [Math.cos(y), Math.sin(y), Math.cos(p), Math.sin(p)];
  return { right: [cy, 0, -sy], up: [-sy * sp, cp, -cy * sp], toward: [sy * cp, sp, cy * cp] };
};
const CAMERAS = PICTURE_VIEWS.map((view) => ({
  name: view.name,
  label: view.label,
  camera: cameraOf(view),
}));

/** 暗い順。黒い糸でも陰が見えるように、明るい所を少し白くする */
const shadesOf = (color: string, levels: number): number[] => {
  const rgb = [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));
  return Array.from({ length: levels }, (_, level) => level / (levels - 1)).flatMap((light) =>
    rgb.map((value) => Math.round(value * (0.42 + 0.58 * light) + (255 - value) * 0.14 * light)),
  );
};

/** 同じ色は 1 つにまとめて番号を付ける */
const numberColors = () => {
  const known = new Map<string, number>();
  const numberOf = (color: string) => {
    const key = color.toLowerCase();
    const number = known.get(key) ?? known.size;
    known.set(key, number);
    return number;
  };
  return { known, numberOf };
};

/** 組み立てた部品と付属品を、作品全体の座標に置いた面 */
const placeAll = (
  pattern: Pattern,
  { shapes, pieces, accessories }: Assembly,
  numberOf: (color: string) => number,
) => {
  const yarns = new Map(pattern.yarns.map(({ id, color }) => [id, numberOf(color)]));
  const bands = shapes.map((shape, i) => {
    const part = pattern.parts[i];
    if (part === undefined) return 0;
    const { start, finish } = openEnds(part, shape);
    return part.rounds.length * (start || finish ? 2 : 1) * finenessOf(shape);
  });
  const total = pieces.reduce((sum, { shape }) => sum + (bands[shape] ?? 0), 0);
  const around = EFFORT.around.find((sides) => sides * total <= EFFORT.faces) ?? 8;
  const stride = Math.max(1, Math.ceil((around * total) / EFFORT.mostFaces));

  const meshes = shapes.map((shape, i) => {
    const part = pattern.parts[i];
    return (
      part &&
      partMesh(
        part,
        shape,
        { around: around * finenessOf(shape), stride },
        (id) => yarns.get(id) ?? 0,
      )
    );
  });
  const placedPieces = pieces.flatMap(({ shape, position, quaternion }) => {
    const mesh = meshes[shape];
    return mesh ? [place(mesh, position, quaternion, 1)] : [];
  });
  const kinds = new Map(
    pattern.accessories.map((accessory) => {
      const color = numberOf(accessory.color ?? ACCESSORY_COLORS[accessory.kind]);
      return [accessory.id, accessoryMesh(accessory, color)];
    }),
  );
  const placedAccessories = accessories.flatMap(({ accessory, position, quaternion, sizeMm }) => {
    const mesh = kinds.get(accessory);
    return mesh ? [place(mesh, position, quaternion, sizeMm)] : [];
  });
  return { placedPieces, placedAccessories };
};

/** 軸に沿った箱を、`axis` の向きに測った長さの半分 */
const reachOf = (half: Vec3, axis: Vec3) =>
  dot(half, [Math.abs(axis[0]), Math.abs(axis[1]), Math.abs(axis[2])]);
const halfOf = ({ min, max }: { min: Vec3; max: Vec3 }): Vec3 => [
  (max[0] - min[0]) / 2,
  (max[1] - min[1]) / 2,
  (max[2] - min[2]) / 2,
];

/**
 * 組み立てた形を、6 つの向きから見た 1 枚の絵にする。1 目ずつは描かず、段の筋と、段 (と目) の糸の色を付ける。
 * 正面・横・背面・上・下の縮尺は同じ。大きい部品や付属品が重なりすぎて、手間が上限 (`EFFORT`) を超えるなら null。
 * 組み立てる手間は数えないので、呼ぶ側が先に上限を置く。`view` を指定すると、その向きだけを大きく描く
 */
export const drawPattern = (
  pattern: Pattern,
  assembly: Assembly = assemblePattern(pattern, { stitches: false }),
  view?: PictureView,
): Picture | null => {
  const cameras = CAMERAS.filter(({ name }) => view === undefined || name === view);
  const columns = Math.min(COLUMNS, cameras.length);
  const { known, numberOf } = numberColors();
  const { placedPieces, placedAccessories } = placeAll(pattern, assembly, numberOf);
  const placed: Placed[] = [...placedPieces, ...placedAccessories];

  // `bounds` は付属品の大きさを含まない
  const min = [...assembly.bounds.min] as [number, number, number];
  const max = [...assembly.bounds.max] as [number, number, number];
  for (const accessory of placedAccessories) {
    for (const i of [0, 1, 2] as const) {
      min[i] = Math.min(min[i], accessory.min[i]);
      max[i] = Math.max(max[i], accessory.max[i]);
    }
  }
  const center: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const half = halfOf({ min, max });
  // 1 つの向きだけなら、その向きの幅と高さに合わせる
  const longest = Math.max(...half, 1e-3);
  /** 1 mm が、こまの大きさの何倍か。斜めは箱の角がはみ出すので、その分だけ縮める */
  const scaleOf = ({ right, up }: Camera, least: number) =>
    0.39 / Math.max(least, reachOf(half, right), reachOf(half, up));
  const halves = placed.map(halfOf);
  /** 塗る広さの見積もり (ピクセル) */
  const paintOf = ({ right, up }: Camera, scale: number) =>
    halves.reduce((sum, own) => sum + reachOf(own, right) * reachOf(own, up), 0) * (2 * scale) ** 2;

  const { fine, coarse } = EFFORT.cell;
  const pixels = CAMERAS.reduce(
    (sum, { camera }) => sum + paintOf(camera, fine * scaleOf(camera, longest)),
    0,
  );
  let cell: number = pixels > EFFORT.pixels ? coarse : fine;
  const budget = pixels * (cell / fine) ** 2;
  if (budget > EFFORT.pixels) return null;
  let scales = cameras.map(({ camera }) => scaleOf(camera, longest));
  const [first] = cameras;
  if (view !== undefined && first !== undefined) {
    const most = Math.max(budget, EFFORT.alonePixels);
    // いちばん小さいこまでも超えるなら、こまの中で縮める
    const scale = scaleOf(first.camera, 1e-3);
    const paint = (size: number) => paintOf(first.camera, size * scale);
    cell = EFFORT.alone.find((size) => paint(size) <= most) ?? EFFORT.alone[2];
    scales = [scale * Math.min(1, Math.sqrt(most / Math.max(paint(cell), 1)))];
  }

  const levels = Math.min(LEVELS, Math.floor((256 - FIXED.length) / known.size));
  const palette = Uint8Array.from([
    ...FIXED.flat(),
    ...[...known.keys()].flatMap((color) => shadesOf(color, levels)),
  ]);
  const width = cell * columns;
  const height = cell * Math.ceil(cameras.length / columns);
  const stride = width + 1;
  const paper: Paper = {
    stride,
    rows: new Uint8Array(stride * height),
    levels,
    first: FIXED.length,
  };

  const most = Math.max(0, ...placed.map(({ mesh }) => mesh.loops * mesh.around));
  const painter = createPainter(paper, cell, most);
  const dotSize = Math.round(cell / 100);
  cameras.forEach(({ label, camera }, i) => {
    const [left, top] = [(i % columns) * cell, Math.floor(i / columns) * cell];
    const scale = cell * (scales[i] ?? 0);
    const [x, y] = [dot(center, camera.right), dot(center, camera.up)];
    const groove = grooveOf(pattern.gauge.roundMm, scale);
    painter.begin(left, top);
    for (const one of placed) painter.draw(one, camera, scale, x, y, groove);
    painter.outline(INK);
    const margin = 3;
    write(paper, label, { left: left + margin, top: top + margin, dot: dotSize, ink: INK });
  });
  for (let y = 0; y < height; y += 1) {
    for (let x = cell; x < width; x += cell) paper.rows[y * stride + x + 1] = BORDER;
  }
  for (let y = cell; y < height; y += cell) {
    paper.rows.fill(BORDER, y * stride + 1, (y + 1) * stride);
  }
  return { width, height, rows: paper.rows, palette };
};
export { encodePng } from './png.ts';
