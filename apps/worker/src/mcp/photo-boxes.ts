import {
  type Assembly,
  type Frame,
  heightOf,
  type Pattern,
  PATTERN_LIMITS,
  type PartShape,
  photograph,
  type Photographed,
  rotate,
  type Spot,
  stitchCounts,
  widthOf,
} from '@amizu/pattern';
import { z } from 'zod';
import { STRICT } from './results.ts';

const LIMITS = {
  parts: 20,
  accessories: 20,
  /** 同じ部品か付属品の、写真に写っている個数 */
  each: 12,
  /** 見下ろす角度 (度)。これより上からの写真では、高さがほとんど写らない */
  pitch: 30,
  /** 枠の辺の、いちばん短い長さ。写真の幅か高さを 1 とする */
  side: 0.002,
  /** 部品と付属品の真ん中が、全体の枠からこれより外へ出ていれば、読み違いとして断る。全体の枠の大きさに対する割合 */
  outside: 0.15,
  /** 途中の幅が、枠の幅のこの倍を (読み取りの誤差も足して) 超えていれば、読み違いとして断る */
  widths: 1.25,
} as const;

const COMPARE = {
  /** この向きから見た 3D の幅か高さがこれより小さければ、比べない (mm) */
  flat: 2,
  /** 1 度に返す部品と付属品の数 */
  most: 5,
  /** 目分量で読んだ枠と、レンズの違いで出るずれ。作品のいちばん長い辺に対する割合 */
  base: 0.04,
  /** 許す幅の上限。部品の幅か高さに対する割合。長い耳のある作品で、短い胴まで合っていると言わないため */
  own: 0.11,
  /** 目分量で読んだ枠の、1 つの辺のずれ (0.01 ほど) に、少し余裕を足したもの。写真の高さか幅に対する割合。許す幅は、これで出る差より狭くしない */
  read: 0.011,
  /** 途中の幅は、読む高さもずれるので、`read` で出る差をこの倍に見る */
  bulge: 1.15,
  /** 付属品の点の、`base` の代わり。点は枠より読みやすい */
  point: 0.025,
  /** 点のずれに見込む、`read` の数。枠の大きさは両端で 2 つ分。点は 1 つだが、全体の枠の読み違いも乗る */
  ends: 1.5,
  /** 写真の向きは、正面のつもりでも数度ずれる。真ん中より手前か奥にあるものほど、大きくずれて写る (度) */
  yaw: 5,
  pitch: 7,
  /** 逆向きの差が 2 つそろうことは誤差では少ないので、`read` で出るいちばん大きい差のこの割合から伝える */
  opposite: 0.65,
  /** 真ん中の高さが、相手の高さのこの割合より離れていれば、縦につながっているとみなす */
  stacked: 0.4,
  /** 大部分が陰になる部品の枠は、向きが少し違うだけで大きく変わる。許すずれを、この倍まで広げる */
  covered: 3,
  /** 3D で見えている枠の割合が、これより小さければ伝え、許すずれも広げる。差が、陰のせいかもしれない */
  shown: 0.8,
  /** 縮尺が同じとみなす違い */
  alike: 0.04,
  /** 全体の高さで合わせた縮尺をやめるのに要る、部品どうしのそろい方の差 (枠の辺の長さの合計に対する割合) */
  agreed: 0.2,
  /** 縮尺を決めるときの、幅に対する高さの重み。幅は、撮った向きと目数で変わりやすい */
  tall: 1.5,
  /** 全体の縦横の比の違いが、撮り方だけでも出る範囲 */
  aspect: 0.06,
} as const;

const across = z.number().min(0).max(1);
const boxSchema = z
  .strictObject({ left: across, top: across, right: across, bottom: across }, STRICT)
  .refine(
    ({ left, top, right, bottom }) => right - left >= LIMITS.side && bottom - top >= LIMITS.side,
    { error: '枠は left < right、top < bottom にしてください (写真の左上が 0, 0、右下が 1, 1)' },
  );
type Box = z.output<typeof boxSchema>;
const pointSchema = z.strictObject({ x: across, y: across }, STRICT);
const id = z.string().max(PATTERN_LIMITS.id);
const pixels = z.int().min(1).max(100_000);

export const photoSchema = z
  .strictObject(
    {
      view: z
        .enum(['front', 'side', 'side-left', 'back'])
        .describe('写真の向き。side は作品の正面が写真の右、side-left は左を向く'),
      size: z
        .strictObject({ width: pixels, height: pixels }, STRICT)
        .describe('枠を読んだ写真の画素数。縮めた写真なら、縮めた後の数でよい'),
      pitch: z
        .number()
        .min(0)
        .max(LIMITS.pitch)
        .optional()
        .describe('見下ろす角度 (度)。水平なら 0。分からなければ省く'),
      whole: boxSchema.describe('作品全体。付属品・ひも・影は入れない'),
      parts: z
        .array(
          z.strictObject(
            {
              id,
              boxes: z.array(boxSchema).min(1).max(LIMITS.each),
              widths: z
                .array(across.nullable())
                .length(3)
                .optional()
                .describe(
                  '太い部品の丸み。boxes の 1 つ目の、上から 1/4・1/2・3/4 の高さでの、輪郭の幅 (右端 - 左端)。ほかの部品と重なって端が見えない高さは null',
                ),
            },
            STRICT,
          ),
        )
        .min(1)
        .max(LIMITS.parts)
        .describe('部品ごとの、見えている所の枠。左右にあれば 2 つ。陰の所は入れない'),
      accessories: z
        .array(z.strictObject({ id, points: z.array(pointSchema).min(1).max(LIMITS.each) }, STRICT))
        .max(LIMITS.accessories)
        .default([])
        .describe('付属品ごとの、真ん中の点'),
    },
    STRICT,
  )
  .describe(
    'ほぼ水平から撮った写真 1 枚から読んだ位置。どれも写真の左上を (0, 0)、右下を (1, 1) とした小数。人の付けた印 (marks) があれば、同じ座標なのでその位置を使う。比率や mm には直さない',
  );
export type PhotoBoxes = z.output<typeof photoSchema>;

/** 3D から写真を引いた長さ (mm)。`right`・`up` は真ん中のずれ */
interface Difference {
  right: number;
  up: number;
  width?: number;
  height?: number;
  /** 3D で、部品の枠のうち陰に隠れている割合 (%) */
  covered?: number;
}
type Size = { width: number; height: number };
type Side = { off: number; read: number; doubt: number };
/** 編み図を 1 つ変えたときの、写真の中での変わり方 (mm) */
interface Step {
  round: { right: number; up: number };
  stitch: number;
}
export interface Comparison {
  whole: { width: number; height: number };
  wholeNote?: string;
  differences: (
    | { part: string; offBy: Difference[]; widths?: (number | null)[]; step: Step }
    | { accessory: string; offBy: Difference[] }
  )[];
  /** 載せきれなかった、差のある部品と付属品の数 */
  more?: number;
  matched: { parts: string[]; accessories: string[] };
  /** `matched` の部品のうち、読み違いと写真の向きのずれで出る分より大きい差が残ったもの。1 個あたりの平均 (mm) */
  slight?: ({ part: string } & Partial<Size>)[];
  /** 縦につながる部品の、高さの差が逆向きのもの。全体の高さには出ない */
  opposite?: { short: string; long: string; height: number[] }[];
  /** 写真の `widths` を、3D と比べられなかった部品 */
  unreadWidths?: string[];
  unseen?: (({ part: string } | { accessory: string }) & { photo: number; seen: number })[];
  read: string;
}
export type Compared =
  { ok: true; comparison: Comparison | { note: string } } | { ok: false; message: string };

const READ =
  'whole は作品全体、offBy は部品 1 個ずつの、3D から写真を引いた mm。right と up が正なら 3D が写真より右と上、width と height が正なら 3D のほうが大きい。付けた相手のずれと大きさの差で一緒に動く分は、right と up から除いてある (付属品では、相手が differences にあるときだけ)。differences は土台に近い順なので、上から直す。大きさが合っていて right か up だけが大きければ、付け方 (round・angle・tilt)。大きさが違えば、まず絵で向きを見て、向きが合っていれば段と目。widths は上から 1/4・1/2・3/4 の高さでの幅の差で、増し目と減らし目の場所を直す。covered は 3D で陰に隠れている割合 (%) で、大きければ付け方を先に見る。写真でほかの部品に隠れる端も width と height の差に出るので、隠している部品の付け方が違えば、そちらを先に直す。step.round は真っすぐ編む 1 段で伸びる mm (写真の横と縦)、step.stitch はいちばん太い段の 1 目で変わる太さの mm。matched は直さない。ただし slight (matched に残る小さい差) は、枠を読み直しても同じなら直してよい。opposite は、縦につながる short が短く long が長い組で、全体の高さには出ない。height は 2 つの差。両方の枠を読み直して、同じなら matched でも一緒に直す。unreadWidths は、3D でほかの部品と接していて途中の幅を比べられなかった部品で、丸みは絵で見る。unseen は、写真にあるのに 3D では陰になるか、個数が足りないもの';
const ASPECT_NOTE =
  '全体の縦横の比の差は、撮り方だけでも出る大きさ。これを合わせるために目数や段数を変えない';
const LARGE = '段・部品・付属品が多いので、写真と比べられません。寸法だけで確かめてください';

const FLAT = '3D がこの向きからは平らで、写真と比べられません。真上からの絵で形を確かめてください';

const tenth = (value: number) => Math.round(value * 10) / 10 + 0;
const middleOf = ({ left, right, bottom, top }: Frame) => ({
  x: (left + right) / 2,
  y: (bottom + top) / 2,
});
const sine = (degrees: number) => Math.sin((degrees * Math.PI) / 180);

/** 写真の枠を、縦と横で 1 の長さが同じで、上が正の座標に直す。1 は写真の高さ */
const flatten = ({ left, top, right, bottom }: Box, aspect: number): Frame => ({
  left: left * aspect,
  right: right * aspect,
  bottom: -bottom,
  top: -top,
});

/** 近い組から順に取る */
function pairUp<A, B>(
  as: readonly A[],
  bs: readonly B[],
  distance: (a: A, b: B) => number,
): [A, B][] {
  const [left, others] = [new Set(as), new Set(bs)];
  return as
    .flatMap((a) => bs.map((b) => ({ a, b, gap: distance(a, b) })))
    .toSorted((p, q) => p.gap - q.gap)
    .flatMap(({ a, b }): [A, B][] => {
      if (!left.has(a) || !others.has(b)) return [];
      left.delete(a);
      others.delete(b);
      return [[a, b]];
    });
}

/** 写真の座標を、3D の座標 (mm) に直す */
interface Fit {
  scale: number;
  x: number;
  y: number;
}
const fitted = ({ left, right, bottom, top }: Frame, { scale, x, y }: Fit): Frame => ({
  left: left * scale + x,
  right: right * scale + x,
  bottom: bottom * scale + y,
  top: top * scale + y,
});
const edgeGap = (a: Frame, b: Frame) =>
  Math.abs(a.left - b.left) +
  Math.abs(a.right - b.right) +
  Math.abs(a.bottom - b.bottom) +
  Math.abs(a.top - b.top);
/** 真ん中どうしを合わせる */
const fitOf = (scale: number, photo: Frame, model: Frame): Fit => {
  const [from, to] = [middleOf(photo), middleOf(model)];
  return { scale, x: to.x - from.x * scale, y: to.y - from.y * scale };
};

/**
 * 写真の縮尺。ふつうは全体の高さで合わせる。付け方の違う 1 つの部品が高さを変えていると、ほかの部品が全部
 * 大きすぎるか小さすぎるように見えるので、部品どうしの大きさが別の縮尺でずっとよくそろうなら、そちらを使う
 */
function scaleOf(
  whole: number,
  parts: readonly (readonly { photo: Frame; model: Frame }[])[],
): number {
  const sides = parts.flatMap((pairs) =>
    pairs.flatMap(({ photo, model }) => {
      const [width, height] = [widthOf(photo), heightOf(photo)];
      // 細長い部品の枠は、傾きだけで変わるので軽くする。左右の 2 つは、合わせて 1 つと数える
      const weight = Math.min(width, height) ** 2 / Math.max(width, height) / pairs.length;
      return [
        { ratio: widthOf(model) / width, weight },
        { ratio: heightOf(model) / height, weight: COMPARE.tall * weight },
      ];
    }),
  );
  const near = (scale: number) =>
    sides.filter(({ ratio }) => Math.abs(Math.log(ratio / scale)) <= COMPARE.alike);
  const sum = (some: typeof sides) => some.reduce((total, { weight }) => total + weight, 0);
  let [best, most] = [whole, sum(near(whole)) + COMPARE.agreed * sum(sides)];
  for (const { ratio } of sides) {
    const agreed = near(ratio);
    const weight = sum(agreed);
    if (weight <= most) continue;
    most = weight;
    best = agreed.reduce((total, side) => total + side.ratio * side.weight, 0) / weight;
  }
  return best;
}

type Pair = [number, number];
type Carried = { x: Pair; y: Pair };
/** 範囲からはみ出した長さ。中なら 0 */
const beyond = (value: number, [low, high]: Pair) => value - Math.min(high, Math.max(low, value));

/** 写真と 3D の部品を組にして、写真の座標を 3D に合わせる */
function align(
  { pieces }: Assembly,
  seen: Photographed,
  photoWhole: Frame,
  given: PhotoBoxes['parts'],
  aspect: number,
) {
  const parts = given.map(({ id: own, boxes }) => ({
    photos: boxes.map((box) => flatten(box, aspect)),
    models: pieces.flatMap((piece, index) => {
      const one = piece.part === own ? seen.pieces[index] : null;
      return one ? [{ index, ...one }] : [];
    }),
  }));
  const pairsBy = (fit: Fit) =>
    parts.map(({ photos, models }) =>
      pairUp(photos, models, (photo, { frame }) => edgeGap(fitted(photo, fit), frame)).map(
        ([photo, { frame, ...model }]) => ({ photo, model: frame, ...model }),
      ),
    );
  const byWhole = heightOf(seen.whole) / heightOf(photoWhole);
  const pairs = pairsBy(fitOf(byWhole, photoWhole, seen.whole));
  const scale = scaleOf(byWhole, pairs);
  // 土台に合わせると、付いている部品のずれが、そのまま付け方の違いになる
  const root = pairs.flat().find(({ index }) => pieces[index]?.parent === null);
  const fit = root ? fitOf(scale, root.photo, root.model) : fitOf(scale, photoWhole, seen.whole);
  // 合わせた後で、もう一度組を決める。左右の片方しか 3D で見えないときに、大きさの違うほうと組まないように
  const matched = pairsBy(fit);
  return {
    fit,
    parts: given.map(({ id: own, boxes, widths }, i) => ({
      id: own,
      given: boxes.length,
      widths: widths?.map((width) => (width === null ? null : width * aspect * scale)),
      /** `widths` を読んだ枠 */
      measured: parts[i]?.photos[0],
      pairs: matched[i] ?? [],
    })),
  };
}

/** 1 段と 1 目が、写真の中でどの向きに何 mm になるか */
function stepOf(
  { camera }: Photographed,
  { quaternion }: Assembly['pieces'][number],
  shape: PartShape,
  stitches: readonly number[],
): Step {
  const lines = shape.form === 'tube' ? shape.rings : shape.rows;
  const rise = Math.max(...lines.slice(1).map(({ y }, i) => y - (lines[i]?.y ?? y)));
  const along = rotate(quaternion, [0, rise, 0]);
  const toward = (axis: readonly [number, number, number]) =>
    tenth(Math.abs(along[0] * axis[0] + along[1] * axis[1] + along[2] * axis[2]));
  return {
    round: { right: toward(camera.right), up: toward(camera.up) },
    stitch: tenth(shape.size.width / Math.max(1, ...stitches)),
  };
}

/** 形のほかの間違い。入力の文字列は文に入れず、場所で言う */
function wrongIn(pattern: Pattern, { whole, parts, accessories }: PhotoBoxes): string | null {
  const margin = {
    x: LIMITS.outside * (whole.right - whole.left),
    y: LIMITS.outside * (whole.bottom - whole.top),
  };
  const isOutside = (x: number, y: number) =>
    x < whole.left - margin.x ||
    x > whole.right + margin.x ||
    y < whole.top - margin.y ||
    y > whole.bottom + margin.y;
  const check = (
    name: 'parts' | 'accessories',
    given: readonly { id: string; at: readonly { x: number; y: number }[] }[],
  ) => {
    const known = new Set(pattern[name].map((item) => item.id));
    for (const [i, one] of given.entries()) {
      const place = `photo.${name}[${String(i)}]`;
      if (!known.has(one.id)) {
        return `${place} の id は、変更を当てた後の編み図の ${name} にありません`;
      }
      if (given.findIndex((other) => other.id === one.id) !== i) {
        return `${place} の id が重なっています。同じ id は 1 つにまとめて、並べて書いてください`;
      }
      if (one.at.some(({ x, y }) => isOutside(x, y))) {
        return `${place} が whole から離れています。同じ写真から、同じ座標で読んでください`;
      }
    }
    return null;
  };
  // 幅の代わりに、右の端の位置を書いたとき
  const wide = parts.findIndex(({ boxes: [box], widths }) =>
    widths?.some(
      (width) => box && (width ?? 0) > LIMITS.widths * (box.right - box.left) + 4 * COMPARE.read,
    ),
  );
  if (wide >= 0) {
    return `photo.parts[${String(wide)}] の widths が、boxes の 1 つ目の幅より大きいです。端の位置ではなく、幅 (右端 - 左端) を書いてください`;
  }
  return (
    check(
      'parts',
      parts.map(({ id: own, boxes }) => ({
        id: own,
        at: boxes.map((box) => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 })),
      })),
    ) ??
    check(
      'accessories',
      accessories.map(({ id: own, points }) => ({ id: own, at: points })),
    )
  );
}

/**
 * 写真から読んだ枠と、3D を同じように写した枠を比べる。返すのは差だけで、直し方は決めない。
 * `assembly` が null (大きい編み図) なら比べられない
 */
export function compareWithPhoto(
  pattern: Pattern,
  assembly: Assembly | null,
  boxes: PhotoBoxes,
): Compared {
  const wrong = wrongIn(pattern, boxes);
  if (wrong !== null) return { ok: false, message: wrong };
  if (assembly === null) return { ok: true, comparison: { note: LARGE } };
  const seen = photograph(pattern, assembly, boxes.view, boxes.pitch);
  if (seen === null || Math.min(widthOf(seen.whole), heightOf(seen.whole)) < COMPARE.flat) {
    return { ok: true, comparison: { note: FLAT } };
  }

  const aspect = boxes.size.width / boxes.size.height;
  const photoWhole = flatten(boxes.whole, aspect);
  const { fit, parts } = align(assembly, seen, photoWhole, boxes.parts, aspect);

  /** 部品の個数ごとの、写真の枠 (3D の座標) と 3D の枠 */
  const frames = new Map(
    parts
      .flatMap(({ pairs }) => pairs)
      .map(({ index, photo, model }) => [index, { photo: fitted(photo, fit), model }]),
  );
  /**
   * 相手に付いているだけで動く分の範囲。3D の付ける点 `at` が、相手の枠の中のどこにあるかで決まる。部品の真ん中で
   * 決めると、上のほうに付けて垂らした腕が、胴の丈の差で動いた分を除けない。段が増えたのが付ける点のどちら側かは
   * 分からないので、枠の中での割合が同じときと、近いほうの端からの長さが同じときの間とする
   */
  const carriedBy = (parent: number | null, at: { x: number; y: number }): Carried => {
    let up = parent;
    while (up !== null && !frames.has(up)) up = assembly.pieces[up]?.parent ?? null;
    const found = up === null ? undefined : frames.get(up);
    if (found === undefined) return { x: [0, 0], y: [0, 0] };
    const { photo, model } = found;
    const range = (value: number, [a, b]: Pair, [c, d]: Pair): Pair => {
      const t = Math.min(1, Math.max(0, (value - c) / Math.max(d - c, 1e-3)));
      const [low, high] = [c - a, d - b];
      const [byShare, byEdge] = [low + t * (high - low), t < 0.5 ? low : high];
      return [Math.min(byShare, byEdge), Math.max(byShare, byEdge)];
    };
    return {
      x: range(at.x, [photo.left, photo.right], [model.left, model.right]),
      y: range(at.y, [photo.bottom, photo.top], [model.bottom, model.top]),
    };
  };

  const longest = Math.max(widthOf(seen.whole), heightOf(seen.whole));
  const base = COMPARE.base * longest;
  /** 目分量で読んだだけで出る、枠の幅と高さの差 (mm)。両端が逆へずれたとき */
  const unread = {
    width: 2 * COMPARE.read * aspect * fit.scale,
    height: 2 * COMPARE.read * fit.scale,
  };
  /** 許す大きさの差 (mm)。`turned` は、写真の向きのずれで出る分 */
  const allowed = (own: number, turned: number, least: number) =>
    Math.max(Math.min(base + turned, COMPARE.own * own), Math.hypot(least, turned));
  /** ずれと、目分量で出るずれの何倍か */
  const shiftOf = (
    photo: { x: number; y: number },
    model: { x: number; y: number },
    carried: Carried,
    depth: number,
    base: number,
    { loose = 1, ends = 2 } = {},
  ) => {
    const right = beyond(model.x - photo.x, carried.x);
    const up = beyond(model.y - photo.y, carried.y);
    const size = Math.max(
      Math.abs(right) /
        (Math.max(base, (ends / 2) * unread.width) + Math.abs(depth) * sine(COMPARE.yaw)),
      Math.abs(up) /
        (Math.max(base, (ends / 2) * unread.height) + Math.abs(depth) * sine(COMPARE.pitch)),
    );
    return { right, up, size: size / loose };
  };

  /** 途中の高さの幅の差 (mm) と、許す差の何倍か。陰で縁が動いた高さは null */
  const bulgeOf = (
    given: readonly (number | null)[] | undefined,
    pair: { widths: readonly (number | null)[]; share: number } | undefined,
  ): { size: number; widths: (number | null)[] } => {
    if (!given || !pair || pair.share < COMPARE.shown) return { size: 0, widths: [] };
    const both = given.map((photo, i) => {
      const model = pair.widths[i] ?? null;
      if (photo === null || model === null) return null;
      const off = model - photo;
      return {
        off,
        size: Math.abs(off) / allowed(Math.max(model, photo), 0, COMPARE.bulge * unread.width),
      };
    });
    return {
      size: Math.max(0, ...both.map((one) => one?.size ?? 0)),
      widths: both.map((one) => one && tenth(one.off)),
    };
  };

  const depthOf = (index: number): number => {
    const parent = assembly.pieces[index]?.parent ?? null;
    return parent === null ? 0 : 1 + depthOf(parent);
  };
  const found: { level: number; size: number; item: Comparison['differences'][number] }[] = [];
  const sizes = new Map<string, Record<keyof Size, Side>>();
  const unreadWidths: string[] = [];
  const unseen: NonNullable<Comparison['unseen']> = [];
  for (const { id: own, given, widths, measured, pairs } of parts) {
    if (pairs.length < given) unseen.push({ part: own, photo: given, seen: pairs.length });
    const [first] = pairs;
    if (first === undefined) continue;
    const offs = pairs.map(({ photo: read, model: frame, index, anchor, depth, lean, share }) => {
      const photo = fitted(read, fit);
      const loose = Math.min(
        COMPARE.covered,
        share < COMPARE.shown ? 1 / Math.max(share, 1e-3) : 1,
      );
      const parent = assembly.pieces[index]?.parent ?? null;
      const shift = shiftOf(
        middleOf(photo),
        middleOf(frame),
        carriedBy(parent, anchor ?? middleOf(frame)),
        depth,
        base,
        { loose },
      );
      const [width, height] = [widthOf(frame) - widthOf(photo), heightOf(frame) - heightOf(photo)];
      const size =
        Math.max(
          Math.abs(width) / allowed(widthOf(photo), lean.width * sine(COMPARE.yaw), unread.width),
          Math.abs(height) /
            allowed(heightOf(photo), lean.height * sine(COMPARE.pitch), unread.height),
        ) / loose;
      return {
        size: Math.max(shift.size, size),
        loose,
        lean,
        offBy: {
          right: tenth(shift.right),
          up: tenth(shift.up),
          width: tenth(width),
          height: tenth(height),
          ...(share < COMPARE.shown && { covered: Math.round(100 * (1 - share)) }),
        },
      };
    });
    const mean = (value: (off: (typeof offs)[number]) => number) =>
      offs.reduce((sum, off) => sum + value(off), 0) / offs.length;
    /** 1 個あたりの差と、読み違いだけで出る分、写真の向きのずれも足した分 */
    const sideOf = (side: 'width' | 'height', angle: number): Side => ({
      off: mean(({ offBy }) => offBy[side]),
      read: mean(({ loose }) => unread[side] * loose),
      doubt: mean(({ loose, lean }) => Math.hypot(unread[side], lean[side] * sine(angle)) * loose),
    });
    sizes.set(own, {
      width: sideOf('width', COMPARE.yaw),
      height: sideOf('height', COMPARE.pitch),
    });
    const { index } = first;
    const bulge = bulgeOf(
      widths,
      pairs.find(({ photo }) => photo === measured),
    );
    if (widths && bulge.widths.every((one) => one === null)) unreadWidths.push(own);
    const piece = assembly.pieces[index];
    const shape = piece && assembly.shapes[piece.shape];
    const part = piece && pattern.parts[piece.shape];
    if (!shape || !part) continue;
    found.push({
      level: depthOf(index),
      size: Math.max(bulge.size, ...offs.map(({ size }) => size)),
      item: {
        part: own,
        offBy: offs.map(({ offBy }) => offBy),
        ...(bulge.size > 1 && { widths: bulge.widths }),
        step: stepOf(seen, piece, shape, stitchCounts(part)),
      },
    });
  }
  /** 差を返す部品。相手がこの中になければ直されないので、一緒に動いた分も付属品のずれとして返す */
  const isWrong = new Set(
    found.flatMap(({ size, item }) => (size > 1 && 'part' in item ? [item.part] : [])),
  );
  const isOnWrong = (index: number | null): boolean => {
    const piece = index === null ? undefined : assembly.pieces[index];
    return piece !== undefined && (isWrong.has(piece.part) || isOnWrong(piece.parent));
  };
  for (const { id: own, points } of boxes.accessories) {
    const photos = points.map(({ x, y }) => ({
      x: x * aspect * fit.scale + fit.x,
      y: -y * fit.scale + fit.y,
    }));
    const models = assembly.accessories.flatMap(({ accessory, parent }, i) => {
      const spot: Spot | null | undefined = accessory === own ? seen.accessories[i] : null;
      return spot ? [{ parent, ...spot }] : [];
    });
    const pairs = pairUp(photos, models, (a, b) => Math.hypot(a.x - b.x, a.y - b.y));
    if (pairs.length < photos.length) {
      unseen.push({ accessory: own, photo: photos.length, seen: pairs.length });
    }
    const [first] = pairs;
    if (first === undefined) continue;
    const offs = pairs.map(([photo, { parent, depth, ...model }]) =>
      shiftOf(
        photo,
        model,
        isOnWrong(parent) ? carriedBy(parent, model) : { x: [0, 0], y: [0, 0] },
        depth,
        COMPARE.point * longest,
        { ends: COMPARE.ends },
      ),
    );
    found.push({
      level: depthOf(first[1].parent) + 1,
      size: Math.max(...offs.map(({ size }) => size)),
      item: {
        accessory: own,
        offBy: offs.map(({ right, up }) => ({ right: tenth(right), up: tenth(up) })),
      },
    });
  }

  const [differing, same] = [
    found.filter(({ size }) => size > 1),
    found.filter(({ size }) => size <= 1),
  ];
  const slight = same.flatMap(({ item }) => {
    const size = 'part' in item ? sizes.get(item.part) : undefined;
    if (!('part' in item) || !size) return [];
    const left = (['width', 'height'] as const).flatMap((side) => {
      const { off, doubt } = size[side];
      return Math.abs(off) > doubt ? [[side, tenth(off)] as const] : [];
    });
    return left.length > 0 ? [{ part: item.part, ...Object.fromEntries(left) }] : [];
  });
  /** 相手の上か下に付いた部品。横に付けた腕などは、高さが違っても全体の高さを変えない */
  const stacked = parts.flatMap(({ id: own, pairs: [first] }) => {
    const parent = first && assembly.pieces[first.index]?.parent;
    const under = parent == null ? undefined : frames.get(parent);
    const by = parent == null ? undefined : assembly.pieces[parent]?.part;
    if (!first || !under || by === undefined) return [];
    const gap = middleOf(first.model).y - middleOf(under.model).y;
    if (Math.abs(gap) < COMPARE.stacked * heightOf(under.model)) return [];
    return [{ own, by, isAbove: gap > 0 }];
  });
  /** 縦につながる部品の組。同じ相手をはさむ上と下も入れる */
  const linked = stacked.flatMap(({ own, by, isAbove }): [string, string][] => [
    [own, by],
    ...stacked.flatMap((other): [string, string][] =>
      isAbove && !other.isAbove && other.by === by ? [[own, other.own]] : [],
    ),
  ]);
  const opposite = linked.flatMap(([one, other]) => {
    const [a, b] = [sizes.get(one)?.height, sizes.get(other)?.height];
    if (!a || !b || a.off * b.off >= 0) return [];
    if ([a, b].some(({ off, read }) => Math.abs(off) <= COMPARE.opposite * read)) return [];
    const [short, long] = a.off < 0 ? [one, other] : [other, one];
    const height = [a.off, b.off].map(tenth).toSorted((p, q) => p - q);
    return [{ short, long, height }];
  });
  const shown = differing.toSorted((a, b) => b.size - a.size).slice(0, COMPARE.most);
  const [width, height] = [widthOf(photoWhole) * fit.scale, heightOf(photoWhole) * fit.scale];
  const stretch = (widthOf(seen.whole) / heightOf(seen.whole)) * (height / width);
  const isAlike =
    Math.abs(Math.log(stretch)) <= COMPARE.aspect &&
    Math.abs(heightOf(seen.whole) - height) <= base;
  return {
    ok: true,
    comparison: {
      whole: {
        width: tenth(widthOf(seen.whole) - width),
        height: tenth(heightOf(seen.whole) - height),
      },
      ...(isAlike && { wholeNote: ASPECT_NOTE }),
      differences: shown.toSorted((a, b) => a.level - b.level).map(({ item }) => item),
      ...(differing.length > shown.length && { more: differing.length - shown.length }),
      matched: {
        parts: same.flatMap(({ item }) => ('part' in item ? [item.part] : [])),
        accessories: same.flatMap(({ item }) => ('accessory' in item ? [item.accessory] : [])),
      },
      ...(slight.length > 0 && { slight }),
      ...(opposite.length > 0 && { opposite }),
      ...(unreadWidths.length > 0 && { unreadWidths }),
      ...(unseen.length > 0 && { unseen }),
      read: READ,
    },
  };
}
