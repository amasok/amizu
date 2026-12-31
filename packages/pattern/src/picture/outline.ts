import type { Pattern } from '../schema.ts';
import type { Assembly, PlacedAccessory } from '../shape3d/assemble.ts';
import { contactAt } from '../shape3d/surface.ts';
import { add, dot, rotate, subtract, X, Y, Z, type Vec3 } from '../shape3d/vector.ts';
import { partMeshes } from './mesh.ts';
import { type Camera, createPainter, place, type Placed } from './raster.ts';

/** 高さが縦に写る向き。絵 (`PICTURE_VIEWS`) の同じ名前の向きと同じ */
export const OUTLINE_VIEWS = ['front', 'side', 'back'] as const;
export type OutlineView = (typeof OUTLINE_VIEWS)[number];
export const OUTLINE_CAMERAS: Record<OutlineView, Camera> = {
  front: { right: X, up: Y, toward: Z },
  side: { right: Z, up: Y, toward: [-1, 0, 0] },
  back: { right: [-1, 0, 0], up: Y, toward: [0, 0, -1] },
};

/** 見えている所の幅と高さ (mm) */
export type Seen = { width: number; height: number };
export type Outline = {
  /** 組み立てた個数ごと (`Assembly.pieces` と同じ順)。ほかの部品に隠れて見えなければ null */
  pieces: (Seen | null)[];
  /** 部品を合わせた外形。付属品は入れない */
  whole: Seen & {
    /** 下の端の高さ (作品全体の座標) */
    bottom: number;
    /** いちばん太い所と、ほとんど同じ太さの高さ。下の端から測る。上から順 */
    widest: number[];
    /** いちばん太い所の両端にある部品 (`Assembly.pieces` の番号) */
    edges: [number, number];
  };
  /** 付属品が、部品の陰にならずに見えるか */
  isSeen: (accessory: PlacedAccessory) => boolean;
};

const EFFORT = {
  /** 絵の 1 辺 (ピクセル)。1 ピクセルが、作品の 0.5% ほど */
  cell: 200,
  /** 塗る広さの見積もりの上限。大きい部品が重なるときは、縮めて描く */
  pixels: 170_000,
} as const;
/** いちばん太い所と、同じ太さとみなす割合。まっすぐな筒では、どの高さも「いちばん太い」 */
const AS_WIDE = 0.97;

/**
 * いちばん大きい組を `view` から見た外形。隠れた所を除くために、絵と同じ面を小さく塗って測る。
 * `without` の部品は、陰は作るが、`whole` には入れない。`whole` に何も残らなければ null
 */
export const outlineOf = (
  pattern: Pattern,
  assembly: Assembly,
  view: OutlineView,
  without: ReadonlySet<string> = new Set(),
): Outline | null => {
  const camera = OUTLINE_CAMERAS[view];
  const { right, up, toward } = camera;
  const main = assembly.pieces.flatMap((piece, index) => (piece.group === 0 ? [index] : []));
  const meshes = partMeshes(pattern, assembly, () => 0);
  /** 描いた順の、部品の番号と面 */
  const drawn: { index: number; placed: Placed }[] = main.flatMap((index) => {
    const piece = assembly.pieces[index];
    const mesh = piece && meshes[piece.shape];
    return mesh ? [{ index, placed: place(mesh, piece.position, piece.quaternion, 1) }] : [];
  });

  const spans = drawn.map(({ placed: { min, max } }) => {
    const [a, b] = [dot(min, right), dot(max, right)];
    return { west: Math.min(a, b), east: Math.max(a, b), south: min[1], north: max[1] };
  });
  const west = Math.min(...spans.map((span) => span.west));
  const east = Math.max(...spans.map((span) => span.east));
  const south = Math.min(...spans.map((span) => span.south));
  const north = Math.max(...spans.map((span) => span.north));
  const cell: number = EFFORT.cell;
  const longest = Math.max(east - west, north - south, 1e-3);
  const area = spans.reduce((sum, one) => sum + (one.east - one.west) * (one.north - one.south), 0);
  const scale = Math.min((cell - 4) / longest, Math.sqrt(EFFORT.pixels / Math.max(area, 1e-6)));
  const [x, y] = [(west + east) / 2, (south + north) / 2];

  const stride = cell + 1;
  const paper = { stride, rows: new Uint8Array(stride * cell), levels: 1, first: 0 };
  const most = Math.max(0, ...drawn.map(({ placed: { mesh } }) => mesh.loops * mesh.around));
  const painter = createPainter(paper, cell, most);
  painter.begin(0, 0);
  for (const { placed } of drawn) painter.draw(placed, camera, scale, x, y, 0);
  const { owners, depths } = painter;

  const boxes = drawn.map(() => ({ west: cell, east: -1, north: cell, south: -1 }));
  const isCounted = drawn.map(({ index }) => !without.has(assembly.pieces[index]?.part ?? ''));
  /** 1 行ごとの、外形の両端 */
  const lines: { row: number; west: number; east: number; edges: [number, number] }[] = [];
  for (let row = 0; row < cell; row += 1) {
    let [first, last] = [cell, -1];
    const edges: [number, number] = [0, 0];
    const start = row * cell;
    for (let column = 0; column < cell;) {
      const own = owners[start + column] as number;
      const from = column;
      // 同じ物が続く間は、まとめて進める
      do column += 1;
      while (column < cell && owners[start + column] === own);
      const box = boxes[own - 1];
      if (box === undefined) continue;
      box.west = Math.min(box.west, from);
      box.east = Math.max(box.east, column - 1);
      box.north = Math.min(box.north, row);
      box.south = row;
      if (!isCounted[own - 1]) continue;
      if (last < 0) {
        first = from;
        edges[0] = own - 1;
      }
      last = column - 1;
      edges[1] = own - 1;
    }
    if (last >= 0) lines.push({ row, west: first, east: last, edges });
  }
  const [top, base] = [lines[0], lines.at(-1)];
  if (top === undefined || base === undefined) return null;

  const pieces: (Seen | null)[] = assembly.pieces.map(() => null);
  drawn.forEach(({ index }, i) => {
    const box = boxes[i];
    if (box === undefined || box.east < 0) return;
    pieces[index] = {
      width: (box.east - box.west + 1) / scale,
      height: (box.south - box.north + 1) / scale,
    };
  });
  const wide = Math.max(...lines.map((line) => line.east - line.west + 1));
  const widest = lines.filter((line) => line.east - line.west + 1 >= AS_WIDE * wide);
  const [left = 0, other = 0] = widest[widest.length >> 1]?.edges ?? [];
  const pixelOf = (point: Vec3) => ({
    column: Math.round(cell / 2 + (dot(point, right) - x) * scale),
    row: Math.round(cell / 2 - (dot(point, up) - y) * scale),
  });
  return {
    pieces,
    whole: {
      width:
        (Math.max(...lines.map((line) => line.east)) -
          Math.min(...lines.map((line) => line.west)) +
          1) /
        scale,
      height: (base.row - top.row + 1) / scale,
      bottom: y - (base.row + 0.5 - cell / 2) / scale,
      widest: widest.map(({ row }) => (base.row + 0.5 - row) / scale),
      edges: [drawn[left]?.index ?? 0, drawn[other]?.index ?? 0],
    },
    isSeen: ({ parent, position, quaternion, sizeMm }) => {
      if (assembly.pieces[parent]?.group !== 0) return false;
      // 面から少し浮かせた点が、いちばん手前の面より手前にあるか
      const point = add(position, rotate(quaternion, [0, 0, sizeMm / 4]));
      const { column, row } = pixelOf(point);
      if (column < 0 || column >= cell || row < 0 || row >= cell) return true;
      return dot(point, toward) >= (depths[row * cell + column] as number);
    },
  };
};

/**
 * 付属品を、同じ部品の 1 段目から終わりの段までに付け替えたときの、付ける点の高さ (作品全体の座標)。
 * `angle` は変えない
 */
export const attachHeights = (
  pattern: Pattern,
  { pieces, shapes }: Assembly,
  { accessory, parent, placement, position }: PlacedAccessory,
): number[] => {
  const at = pattern.accessories.find(({ id }) => id === accessory)?.placements[placement];
  const piece = pieces[parent];
  const shape = piece && shapes[piece.shape];
  const part = piece && pattern.parts[piece.shape];
  if (!at || !shape || !part) return [];
  const pointAt = (round: number, side: 1 | -1) =>
    add(piece.position, rotate(piece.quaternion, contactAt(shape, round, at.angle, side).point));
  const missOf = (side: 1 | -1) => {
    const away = subtract(pointAt(at.round, side), position);
    return dot(away, away);
  };
  // 組み立てたときの左右は残っていないので、いまの位置に合うほうを選ぶ
  const side = missOf(1) <= missOf(-1) ? 1 : -1;
  return part.rounds.map((_, i) => pointAt(i + 1, side)[1]);
};

/** 部品の軸 (編み進む向き) と、編み地の面 (往復に編む部品の表) の向き */
export const axesOf = ({ quaternion }: Assembly['pieces'][number]) => ({
  along: rotate(quaternion, Y),
  face: rotate(quaternion, Z),
});
