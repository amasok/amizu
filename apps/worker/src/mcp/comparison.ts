import {
  type Assembly,
  attachHeights,
  axesOf,
  idSchema,
  meanRadius,
  type Outline,
  OUTLINE_CAMERAS,
  OUTLINE_VIEWS,
  outlineOf,
  type OutlineView,
  type Pattern,
  PATTERN_LIMITS,
  type PlacedAccessory,
  type PlacedPart,
  stitchCounts,
} from '@amizu/pattern';
import { z } from 'zod';
import { STRICT } from './results.ts';

const share = z.number().min(0).max(1);
const length = z.number().min(0.01).max(1);

/** 写真から読んだ比率。写真の印の比率 (photo-marks.ts) と、同じ長さを 1 とする */
export const measuredSchema = z
  .strictObject(
    {
      view: z.enum(OUTLINE_VIEWS).describe('写真の向き'),
      whole: z
        .strictObject(
          {
            width: z
              .number()
              .min(0.05)
              .max(20)
              .optional()
              .describe('幅 ÷ 高さ。印の ratiosToHeight.width'),
            widestFromBottom: share
              .optional()
              .describe('いちばん太い所の高さ。印の widestFromBottom'),
          },
          STRICT,
        )
        .optional()
        .describe('編んだ部品を全部合わせた外形。付属品は入れない'),
      without: z
        .array(idSchema)
        .max(PATTERN_LIMITS.parts)
        .optional()
        .describe('全体の幅と高さに入れずに測った部品 (ひもや飾り) の ID。印は、飾りを入れない'),
      parts: z
        .array(
          z.strictObject(
            { id: idSchema, width: length.optional(), height: length.optional() },
            STRICT,
          ),
        )
        .max(PATTERN_LIMITS.parts)
        .optional()
        .describe(
          '部品 1 個の、見えている所だけの大きさ (隠れた所は足さない)。同じ部品がいくつも見えれば、いちばん大きく見える 1 個。width は全体の幅を 1、height は全体の高さを 1 とする',
        ),
      accessories: z
        .array(
          z.strictObject(
            {
              id: idSchema,
              fromBottom: share.optional().describe('中心の高さ (平均)。印の eyesFromBottom'),
              gap: length
                .optional()
                .describe('2 つ見えるときの中心の間隔。全体の幅を 1 とする。印の eyeGapToWidth'),
            },
            STRICT,
          ),
        )
        .max(PATTERN_LIMITS.accessories)
        .optional()
        .describe('付属品。fromBottom は、全体のいちばん下が 0、いちばん上が 1'),
    },
    STRICT,
  )
  .describe(
    '写真から読んだ比率 (mm ではない)。水平に近い高さから撮った写真 1 枚で測り、分かる欄だけを書く。保存しない',
  );
export type Measured = z.output<typeof measuredSchema>;

/** 目分量の誤差とみなす差 */
const TOLERANCE = {
  /** 長さ。写真の値に対する割合 */
  length: 0.07,
  /** 小さい部品では、割合が大きくても、読み違いと見分けられない。全体を 1 とした差 */
  least: 0.02,
  /** 高さの位置。全体の高さを 1 とした差 */
  position: 0.05,
} as const;
/** 軸がこれより向きにそろっていれば、段の数が高さに、目の数が幅になるとみなす */
const ALIGNED = 0.8;

type Item = {
  item: string;
  photo: number;
  /** その向きから見えないか、比べられなければ null */
  model: number | null;
  /** 3D - 写真 */
  difference: number | null;
  hint?: string;
};
export type Comparison = { view: OutlineView; items?: Item[]; note: string };

const TOO_LARGE =
  '段か部品の個数が多く、作品全体を組み立てていないので、比べられません。部品ごとの寸法で確かめてください';
const NOTHING = '全体の外形に入れる部品が見えないので、比べられません。without を確かめてください';
const CLOSE =
  '大きな差はありません。部品の抜けと形 (裾・底・口) は、数字に出ないので絵で確かめてください';
const PREFER =
  'hint は目安です。メモの編み方や、実物で数えた目数・段数が分かっていれば、そちらを優先してください';
const WHOLE_FIRST =
  '先に whole.width を直してください (高さと幅のうち、実寸の記録と合わないほう)。高さで測る項目の差はそれで変わるので、hint は直した後に出します';
const UNSEEN = 'この向きの 3D では見えません。付ける所か、写真の向きを確かめてください';

const thousandth = (value: number) => Math.round(value * 1_000) / 1_000;
const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;
const isOffLength = (photo: number, model: number) =>
  Math.abs(model - photo) > Math.max(TOLERANCE.least, TOLERANCE.length * photo);

/**
 * 写真から読んだ比率と、組み立てた作品を同じ向きから見た比率を比べる。
 * 手がかりの文には、確かめた ID と数だけを入れる
 */
export function compareWithPhoto(
  pattern: Pattern,
  assembly: Assembly | null,
  measured: Measured,
): { ok: true; comparison: Comparison } | { ok: false; message: string } {
  const message = wrongIds(pattern, measured);
  if (message !== null) return { ok: false, message };
  const { view, whole = {}, without = [], parts = [], accessories = [] } = measured;
  if (assembly === null) return { ok: true, comparison: { view, note: TOO_LARGE } };
  const outline = outlineOf(pattern, assembly, view, new Set(without));
  if (outline === null) return { ok: true, comparison: { view, note: NOTHING } };

  const scene: Scene = { pattern, assembly, outline, view, without: new Set(without) };
  const wholeItems = compareWhole(scene, whole);
  const isFirst = wholeItems.some(({ item, hint }) => item === 'whole.width' && hint);
  const items = [
    ...wholeItems,
    ...parts.flatMap((part) => comparePart(scene, part)),
    ...accessories.flatMap((accessory) => compareAccessory(scene, accessory)),
  ].map((item) => (isFirst && isByHeight(item) ? withoutHint(item) : item));
  const note = items.some(({ hint }) => hint)
    ? [...(isFirst && items.length > 1 ? [WHOLE_FIRST] : []), PREFER].join('。')
    : CLOSE;
  return { ok: true, comparison: { view, items, note } };
}

/** 全体の高さを 1 とした項目。全体の高さが違えば、合っている部品でも差が出る */
const isByHeight = ({ item, model }: Item) =>
  model !== null && /\.(height|fromBottom|widestFromBottom)$/.test(item);
const withoutHint = ({ item, photo, model, difference }: Item): Item => ({
  item,
  photo,
  model,
  difference,
});

/** 編み図にない ID か、同じ ID が 2 つあれば、わけ */
function wrongIds({ parts, accessories }: Pattern, measured: Measured): string | null {
  const check = (field: string, ids: readonly string[], items: readonly { id: string }[]) => {
    const known = new Set(items.map(({ id }) => id));
    const unknown = ids.find((id) => !known.has(id));
    if (unknown !== undefined) {
      const all = known.size > 0 ? `あるのは ${[...known].join(' / ')} です` : '1 つもありません';
      return `measured.${field} の ${unknown} は、変更を当てた後の編み図にありません。${all}`;
    }
    const twice = ids.find((id, i) => ids.indexOf(id) !== i);
    return twice === undefined ? null : `measured.${field} に ${twice} が 2 つあります`;
  };
  const idsOf = (items: readonly { id: string }[] = []) => items.map(({ id }) => id);
  return (
    check('without', measured.without ?? [], parts) ??
    check('parts', idsOf(measured.parts), parts) ??
    check('accessories', idsOf(measured.accessories), accessories)
  );
}

type Scene = {
  pattern: Pattern;
  assembly: Assembly;
  outline: Outline;
  view: OutlineView;
  without: ReadonlySet<string>;
};

/** 差が誤差より大きく、直せる手がかりがあるときだけ `hint` を付ける */
const itemOf = (
  item: string,
  photo: number,
  model: number,
  isOff: boolean,
  hintOf: () => string | null,
): Item => {
  const hint = isOff ? hintOf() : null;
  return {
    item,
    photo,
    model: thousandth(model),
    difference: thousandth(model - photo),
    ...(hint !== null && { hint }),
  };
};
const unseen = (item: string, photo: number, hint = UNSEEN): Item => ({
  item,
  photo,
  model: null,
  difference: null,
  hint,
});

function compareWhole(scene: Scene, { width, widestFromBottom }: NonNullable<Measured['whole']>) {
  const { assembly, outline, without } = scene;
  const { whole, pieces } = outline;
  const items: Item[] = [];
  if (width !== undefined) {
    const model = whole.width / whole.height;
    items.push(
      itemOf('whole.width', width, model, isOffLength(width, model), () => {
        // 高さは、立っている部品のうち、いちばん長く見えるもので直す
        const tallest = assembly.pieces
          .flatMap((piece, i) => {
            const seen = pieces[i];
            const isUpright = Math.abs(axesOf(piece).along[1]) >= ALIGNED;
            return seen && isUpright && !without.has(piece.part) ? [{ piece, seen }] : [];
          })
          .toSorted((a, b) => b.seen.height - a.seen.height)[0]?.piece;
        const [left, right] = whole.edges.map((edge) => assembly.pieces[edge]);
        const height =
          tallest && changeOf(scene, tallest, 'height', whole.width / width - whole.height);
        // 1 段より細かい差
        if (height === null) return null;
        const ways = [
          height,
          left && left === right
            ? changeOf(scene, left, 'width', whole.height * width - whole.width)
            : `幅は ${idsAt(left, right)} の付ける所で決まっているので、そこも見る`,
        ].filter((way) => way !== null && way !== undefined);
        const shape = model < width ? '写真より縦に長い' : '写真より横に長い';
        return `${shape}。高さか幅のどちらかを直す: ${ways.join('。または、')}`;
      }),
    );
  }
  if (widestFromBottom !== undefined) {
    // まっすぐな筒では太い所に幅があるので、写真にいちばん近い所と比べる
    const heights = whole.widest.map((height) => height / whole.height);
    const model = heights.reduce((best, height) =>
      Math.abs(height - widestFromBottom) < Math.abs(best - widestFromBottom) ? height : best,
    );
    const off = model - widestFromBottom;
    items.push(
      itemOf(
        'whole.widestFromBottom',
        widestFromBottom,
        model,
        Math.abs(off) > TOLERANCE.position,
        () => {
          const [left, right] = whole.edges.map((edge) => assembly.pieces[edge]);
          const way = off > 0 ? '下' : '上';
          const mm = Math.abs(off) * whole.height;
          if (!left || left !== right || Math.abs(axesOf(left).along[1]) < ALIGNED) {
            return `いちばん太い所を${way}へ動かす。幅を決めている ${idsAt(left, right)} の、付ける所か形を見直す`;
          }
          const rounds = Math.round(mm / riseOf(scene, left));
          if (rounds === 0) return null;
          return `部品 ${left.part} のいちばん太い所を、約 ${String(rounds)} 段分${way}へ動かす (増やし目と減らし目の段の位置を変える)`;
        },
      ),
    );
  }
  return items;
}

const idsAt = (...pieces: (PlacedPart | undefined)[]) =>
  [...new Set(pieces.flatMap((piece) => piece?.part ?? []))].join('・');

function comparePart(
  scene: Scene,
  { id, ...photo }: NonNullable<Measured['parts']>[number],
): Item[] {
  const { assembly, outline } = scene;
  const [largest] = assembly.pieces
    .flatMap((piece, i) => {
      const seen = outline.pieces[i];
      return piece.part === id && seen ? [{ piece, seen }] : [];
    })
    .toSorted((a, b) => b.seen.width * b.seen.height - a.seen.width * a.seen.height);
  return (['width', 'height'] as const).flatMap((side) => {
    const value = photo[side];
    if (value === undefined) return [];
    const item = `parts.${id}.${side}`;
    if (largest === undefined) return [unseen(item, value)];
    const { piece, seen } = largest;
    const all = outline.whole[side];
    const model = seen[side] / all;
    return [
      itemOf(item, value, model, isOffLength(value, model), () =>
        changeOf(scene, piece, side, value * all - seen[side]),
      ),
    ];
  });
}

/** 増減のない段 1 段で、軸に沿って伸びる長さ (mm)。なければ、段の高さ */
function riseOf({ pattern, assembly }: Scene, { shape }: PlacedPart): number {
  const part = pattern.parts[shape];
  const own = assembly.shapes[shape];
  if (!part || !own) return pattern.gauge.roundMm;
  const lines = own.form === 'tube' ? own.rings : own.rows;
  const counts = stitchCounts(part);
  const rises = counts.flatMap((count, i) => {
    const [below, above] = [lines[i], lines[i + 1]];
    return i > 0 && count === counts[i - 1] && below && above ? [above.y - below.y] : [];
  });
  const rise = rises.length > 0 ? mean(rises) : 0;
  return rise > 0 ? rise : pattern.gauge.roundMm;
}

/**
 * 部品の見た目の幅か高さを `mm` だけ変える手がかり。段の数か目の数で言う。
 * 1 段か 1 目より細かければ、直せないので null
 */
function changeOf(
  scene: Scene,
  piece: PlacedPart,
  side: 'width' | 'height',
  mm: number,
): string | null {
  const { pattern, assembly, view } = scene;
  const { right, up } = OUTLINE_CAMERAS[view];
  const direction = side === 'width' ? right : up;
  const alongOf = (axis: readonly [number, number, number]) =>
    Math.abs(axis[0] * direction[0] + axis[1] * direction[1] + axis[2] * direction[2]);
  const { along, face } = axesOf(piece);
  const id = `部品 ${piece.part}`;
  const isMore = mm > 0;
  if (alongOf(along) >= ALIGNED) {
    const rounds = Math.round(Math.abs(mm) / riseOf(scene, piece));
    if (rounds === 0) return null;
    return `${id} の増減のない段を、約 ${String(rounds)} 段${isMore ? '増やす' : '減らす'}`;
  }
  const shape = assembly.shapes[piece.shape];
  // 斜めの部品と、横から見た平らな編み地は、段や目の数に直せない
  if (alongOf(along) > 1 - ALIGNED || !shape || (shape.form === 'sheet' && alongOf(face) > 0.5)) {
    return `${id} が${isMore ? '小さ' : '大き'}く見える。大きさか、付ける所と傾きを見直す`;
  }
  const around = shape.form === 'tube' ? Math.PI : 1;
  const stitches = Math.round((Math.abs(mm) * around) / pattern.gauge.stitchMm);
  if (stitches === 0) return null;
  const change = `約 ${String(stitches)} 目${isMore ? '増やす' : '減らす'}`;
  if (shape.form === 'sheet') return `${id} の段を、${change}`;
  const radii = shape.rings.map(meanRadius);
  const widest = Math.max(1, radii.indexOf(Math.max(...radii)));
  return `${id} のいちばん太い所 (${String(widest)} 段目あたり) を、${change}`;
}

function compareAccessory(
  scene: Scene,
  { id, fromBottom, gap }: NonNullable<Measured['accessories']>[number],
): Item[] {
  const { assembly, outline, view } = scene;
  const { whole } = outline;
  const seen = assembly.accessories.filter((one) => one.accessory === id && outline.isSeen(one));
  const [first, second] = seen;
  const items: Item[] = [];
  if (fromBottom !== undefined) {
    const item = `accessories.${id}.fromBottom`;
    if (first === undefined) items.push(unseen(item, fromBottom));
    else {
      const model = (mean(seen.map(({ position }) => position[1])) - whole.bottom) / whole.height;
      const off = model - fromBottom;
      items.push(
        itemOf(item, fromBottom, model, Math.abs(off) > TOLERANCE.position, () =>
          moveOf(scene, first, -off * whole.height),
        ),
      );
    }
  }
  if (gap !== undefined) {
    const item = `accessories.${id}.gap`;
    if (first === undefined || second === undefined || seen.length > 2) {
      const hint = `この向きの 3D で見えるのは ${String(seen.length)} 個なので、間隔を比べられません`;
      items.push(unseen(item, gap, hint));
    } else {
      const { right } = OUTLINE_CAMERAS[view];
      const [dx, dy, dz] = [0, 1, 2].map(
        (i) => (first.position[i] ?? 0) - (second.position[i] ?? 0),
      ) as [number, number, number];
      const own = Math.hypot(dx * right[0] + dz * right[2], dy);
      const model = own / whole.width;
      items.push(
        itemOf(item, gap, model, isOffLength(gap, model), () =>
          spreadOf(scene, first, second, gap / Math.max(model, 1e-6)),
        ),
      );
    }
  }
  return items;
}

const placementOf = ({ pattern }: Scene, { accessory, placement }: PlacedAccessory) =>
  pattern.accessories.find(({ id }) => id === accessory)?.placements[placement];

/** 付属品を上下に `mm` 動かす手がかり。付ける部品の、いちばん近い高さの段を探す */
function moveOf(scene: Scene, one: PlacedAccessory, mm: number): string | null {
  const { pattern, assembly } = scene;
  const at = placementOf(scene, one);
  const heights = attachHeights(pattern, assembly, one);
  const now = at && heights[at.round - 1];
  if (at === undefined || now === undefined) return null;
  const way = mm > 0 ? '上' : '下';
  const missOf = (height: number) => Math.abs(height - (now + mm));
  const best = heights.reduce(
    (found, height, i) => (missOf(height) < missOf(heights[found] ?? now) ? i : found),
    at.round - 1,
  );
  const reached = heights[best] ?? now;
  // どの段でも、動かす長さの半分に届かない
  if (missOf(reached) > Math.abs(mm) / 2) {
    // 隣の段が遠いだけなら、いまの段がいちばん近い
    const [low, high] = [Math.min(...heights), Math.max(...heights)];
    if (now + mm >= low && now + mm <= high) return null;
    return `もっと${way}へ動かす。部品 ${at.to} のどの段でも届かないので、${at.to} の大きさか付ける所を見直す`;
  }
  const rounds = Math.abs(best + 1 - at.round);
  if (rounds === 0) return null;
  return `付ける段を、約 ${String(rounds)} 段分${way}へ動かす (部品 ${at.to} の ${String(at.round)} 段目から ${String(best + 1)} 段目あたりへ)`;
}

/** 左右の間隔を `ratio` 倍にする手がかり */
function spreadOf(scene: Scene, a: PlacedAccessory, b: PlacedAccessory, ratio: number) {
  const [one, other] = [placementOf(scene, a), placementOf(scene, b)];
  const way = ratio > 1 ? '広げる' : '狭める';
  if (!one || !other || a.parent !== b.parent || one.angle !== -other.angle || one.angle === 0) {
    return `左右の間隔を約 ${ratio.toFixed(1)} 倍に${way}`;
  }
  const now = Math.abs(one.angle);
  const sin = Math.sin((now * Math.PI) / 180) * ratio;
  if (sin > 1) return `左右の angle を広げても届かない。部品 ${one.to} の太さを見直す`;
  const near = (Math.asin(sin) * 180) / Math.PI;
  const next = Math.round(now > 90 ? 180 - near : near);
  return next === Math.round(now)
    ? null
    : `左右の angle を、±${String(now)} から ±${String(next)} くらいにして${way}`;
}
