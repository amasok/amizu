import type { Photo } from '@amizu/contract';
import type { Assembly, Pattern, Size, Vec3 } from '@amizu/pattern';
import { PHOTO_VIEWS } from '../labels.ts';

/** 立体の上に出す印 */
export interface Mark {
  key: string;
  point: Vec3;
  /** 手前にあっても、印を隠したことにしない部品。`assembly.pieces` の番号 */
  except: number | null;
  text: string;
}
export interface Spot {
  key: string;
  x: number;
  y: number;
  /** 印の文と、その左上。ほかの文と重なるときは null */
  label: { text: string; x: number; y: number; width: number } | null;
}

/** 印の数の上限。これより多いと、重なって読めない */
const MARKS = 30;

/** 付けた所の印。`part` を選んでいればその部品のすべて、なければ部品ごとに 1 つ */
export function jointsOf(pattern: Pattern, assembly: Assembly, part: string | null): Mark[] {
  const names = new Map(pattern.parts.map(({ id, name }) => [id, name]));
  const seen = new Set<string>();
  const marks = assembly.pieces.flatMap((piece, i): Mark[] => {
    const { anchor, parent, placement } = piece;
    if (anchor === null || parent === null || placement === null) return [];
    if (part === null ? seen.has(piece.part) : piece.part !== part) return [];
    seen.add(piece.part);
    const at = pattern.parts[piece.shape]?.placements[placement];
    const name = names.get(piece.part) ?? piece.part;
    const owner = names.get(assembly.pieces[parent]?.part ?? '') ?? '';
    if (at === undefined) return [];
    const round = `${String(at.round)} 段目`;
    const text =
      at.angle === 0
        ? `${name}と${owner} ${round}`
        : `${name} ${round}、${String(Math.abs(at.angle))} 度`;
    return [{ key: `joint ${String(i)}`, point: anchor, except: i, text }];
  });
  return marks.slice(0, MARKS);
}

const HEIGHT = 22;
const EDGE = 8;
/** 右下のボタンの場所 */
const TOOLS = { width: 64, height: 172 };
/** 13 px の太字で書いたときの、おおよその幅 */
const widthOf = (text: string) =>
  Array.from(text, (letter) => (letter < '\u0100' ? 7.5 : 13.2)).reduce((a, b) => a + b, 16);

/** 見えている印に文を付ける。立体を隠さないように、文は左右の端に出す。重なる文は出さない */
export function placeLabels(
  marks: readonly { key: string; text: string; x: number; y: number; isHidden: boolean }[],
  width: number,
  height: number,
): Spot[] {
  const used: { x: number; y: number; width: number }[] = [];
  return marks
    .filter(({ x, y, isHidden }) => !isHidden && x >= 0 && y >= 0 && x <= width && y <= height)
    .map(({ key, text, x, y }) => {
      const size = Math.min(widthOf(text), width - 2 * EDGE);
      const top = Math.min(Math.max(y - HEIGHT / 2, 4), height - 4 - HEIGHT);
      const inset = top + HEIGHT > height - TOOLS.height ? TOOLS.width : EDGE;
      const [left, right] = [EDGE, width - inset - size];
      // 印のある側に出す。文が印に重なるなら、反対の側にする
      const isRight = x > width * 0.55 ? right > x || left + size > x : left + size > x;
      const at = Math.max(isRight ? right : left, EDGE);
      // ほかの文と重なるなら、反対の側に出す。そこでも重なるか印を隠すなら、出さない
      const other = isRight ? (left + size < x ? [left] : []) : right > x ? [right] : [];
      const free = [at, ...other].find(
        (from) =>
          !used.some(
            (one) =>
              Math.abs(one.y - top) < HEIGHT + 2 && from < one.x + one.width && one.x < from + size,
          ),
      );
      if (free === undefined) return { key, x, y, label: null };
      used.push({ x: free, y: top, width: size });
      return { key, x, y, label: { text, x: free, y: top, width: size } };
    });
}

/** 印と文をつなぐ横の線。文が印に重なっていれば null */
export const lineOf = ({ x, label }: Spot): { x: number; width: number } | null => {
  if (label === null) return null;
  const end = label.x + label.width;
  if (end < x) return { x: end, width: x - end };
  return label.x > x ? { x, width: label.x - x } : null;
};

/** 計算した寸法。登録した寸法と同じ順に並べる */
export const calculatedText = ({ height, width, depth }: Size): string => {
  // 名前と数の間で行を分けない
  const about = (name: string, value: number) =>
    `${name}\u00a0約\u00a0${String(Math.round(value))}`;
  return `${[about('高さ', height), about('幅', width), about('奥行き', depth)].join('、')}\u00a0mm`;
};

/** 省いた所の知らせ */
export function noticesOf({ detail, omitted, groups }: Assembly): string[] {
  const left = [
    omitted.pieces > 0 && `部品 ${omitted.pieces.toLocaleString('ja-JP')} 個`,
    omitted.accessories > 0 && `付属品 ${omitted.accessories.toLocaleString('ja-JP')} 個`,
  ].filter(Boolean);
  return [
    ...(detail === 'surface'
      ? ['目が多いので、1 目ずつは描かず、輪郭だけを出しています。目は、表と記号図で見られます。']
      : []),
    ...(left.length > 0
      ? [`数が多いので、${left.join('と、')}は描いていません。編み図の数は変わりません。`]
      : []),
    ...(groups.length > 1
      ? ['つながっていない部品は、右に並べています。大きさは、いちばん大きいものだけです。']
      : []),
  ];
}

/** 写真ごとのボタンの名前。同じ方向の写真が何枚もあれば、番号を付ける */
export const photoNames = (photos: readonly Pick<Photo, 'view'>[]): string[] =>
  photos.map(({ view }, i) => {
    const same = photos.filter((one) => one.view === view).length;
    const at = photos.slice(0, i + 1).filter((one) => one.view === view).length;
    return same > 1 ? `${PHOTO_VIEWS[view]} ${String(at)}` : PHOTO_VIEWS[view];
  });

/** 正面を先に、撮った方向の順に並べる */
const ORDER = ['front', 'side', 'back', 'top', 'bottom', 'other'] as const;
export const sortPhotos = (photos: readonly Photo[]): Photo[] =>
  photos.toSorted((a, b) => ORDER.indexOf(a.view) - ORDER.indexOf(b.view));
