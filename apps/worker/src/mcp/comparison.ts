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
      view: z.enum(OUTLINE_VIEWS).describe('写真の向き。side は、正面が右を向く側から見る'),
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
/** 全体の幅か高さの、この割合より大きい部品は、それだけで全体を決めているとみなす */
const DECIDES = 0.97;

type Item = {
  item: string;
  photo: number;
  /** その向きから見えないか、比べられなければ null */
  model: number | null;
  /** 3D - 写真 */
  difference: number | null;
  hint?: string;
};
/** `isOff` は、差が誤差より大きいか */
type Found = Item & { isOff: boolean };
export type Comparison = { view: OutlineView; items?: Item[]; note: string };

const TOO_LARGE =
  '段か部品の個数が多く、作品全体を組み立てていないので、比べられません。部品ごとの寸法で確かめてください';
const NOTHING = '全体の外形に入れる部品が見えないので、比べられません。without を確かめてください';
const CLOSE =
  '大きな差はありません。部品の抜けと形 (裾・底・口) は、数字に出ないので絵で確かめてください';
const PREFER =
  'hint は目安です。メモの編み方や、実物で数えた目数・段数が分かっていれば、そちらを優先してください';
const IN_ORDER =
  'hint は、元になる差から順に出します。直すと、ほかの差も変わります。直してからもう一度比べてください';
const TOO_FINE =
  '誤差より大きい差がありますが、段や目の数では、これより細かく合わせられません。絵で確かめてください';
const NO_ITEMS = '比べる項目がありません。写真から読んだ比率を書いてください';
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

  const base = { pattern, assembly, outline, view, without: new Set(without) };
  const scene: Scene = { ...base, scale: scaleOf(base, whole.width, parts) };
  const found = inOrder(scene, [
    ...compareWhole(scene, whole, parts),
    ...parts.flatMap((part) => comparePart(scene, part)),
    ...accessories.flatMap((accessory) => compareAccessory(scene, accessory)),
  ]);
  const items = found.map(({ item, photo, model, difference, hint }): Item => ({
    item,
    photo,
    model,
    difference,
    ...(hint !== undefined && { hint }),
  }));
  return { ok: true, comparison: { view, items, note: noteOf(found) } };
}

const withoutHint = ({ item, photo, model, difference, isOff }: Found): Found => ({
  item,
  photo,
  model,
  difference,
  isOff,
});

function noteOf(items: readonly Found[]): string {
  if (items.length === 0) return NO_ITEMS;
  const off = items.filter(({ isOff }) => isOff);
  if (off.length === 0) return CLOSE;
  if (off.every(({ hint }) => hint === undefined)) return TOO_FINE;
  return off.length > 1 ? `${IN_ORDER}。${PREFER}` : PREFER;
}

/**
 * 元になる差の手がかりだけを残す。全体の縦横の比が違えば、ほかはどれも一緒にずれる。
 * 付ける部品の大きさや、付ける段が違えば、付属品の位置と間隔もずれる
 */
function inOrder({ pattern }: Scene, items: readonly Found[]): Found[] {
  const hinted = new Set(
    items.flatMap(({ item, hint, model }) => (hint && model !== null ? [item] : [])),
  );
  const parentsOf = new Map(
    pattern.accessories.map(({ id, placements }) => [id, placements.map(({ to }) => to)]),
  );
  const isLater = ({ item }: Found) => {
    if (item === 'whole.width') return false;
    if (hinted.has('whole.width')) return true;
    const [kind, id = '', field] = item.split('.');
    if (kind !== 'accessories') return false;
    if (field === 'gap' && hinted.has(`accessories.${id}.fromBottom`)) return true;
    return (parentsOf.get(id) ?? []).some(
      (to) => hinted.has(`parts.${to}.width`) || hinted.has(`parts.${to}.height`),
    );
  };
  return items.map((found) =>
    found.model === null || !isLater(found) ? found : withoutHint(found),
  );
}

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
  /** 写真の全体の高さが、3D の何 mm にあたるか。決められなければ null */
  scale: Scale | null;
};
/** `width` は、写真の全体の幅にあたる長さ (mm)。幅を測っていなければ null */
type Scale = { height: number; width: number | null };

/**
 * 写真と 3D の縮尺。測った長さの多くが一致する縮尺を選ぶと、そこから外れた長さの部品が、直す部品だと分かる。
 * 全体の幅や高さを縮尺にすると、1 つの部品が違うだけで、正しい部品までずれて見える。
 * 3 つより少ないか、同じ数で割れたときは、どちらが正しいか決められない
 */
function scaleOf(
  scene: Omit<Scene, 'scale'>,
  width: number | undefined,
  parts: NonNullable<Measured['parts']>,
): Scale | null {
  const { whole } = scene.outline;
  const samples = [whole.height, ...(width === undefined ? [] : [whole.width / width])];
  for (const part of parts) {
    const seen = largestOf(scene, part.id)?.seen;
    if (!seen) continue;
    if (part.height !== undefined) samples.push(seen.height / part.height);
    if (part.width !== undefined && width !== undefined) {
      samples.push(seen.width / (part.width * width));
    }
  }
  const isNear = (a: number, b: number) => Math.abs(a - b) <= TOLERANCE.length * Math.min(a, b);
  const groups = samples
    .map((one) => samples.filter((other) => isNear(one, other)))
    .toSorted((a, b) => b.length - a.length);
  const [most = []] = groups;
  const isTied = groups.some(
    (group) => group.length === most.length && !group.some((one) => most.includes(one)),
  );
  if (most.length < 3 || isTied) return null;
  const height = mean(most);
  return { height, width: width === undefined ? null : height * width };
}

/** 写真の比率にあたる長さ (mm)。縮尺を決められなければ、3D の全体に合わせる */
const targetOf = ({ outline, scale }: Scene, side: 'width' | 'height', value: number) =>
  value * (scale?.[side] ?? outline.whole[side]);

/** 差が誤差より大きく、直せる手がかりがあるときだけ `hint` を付ける */
const itemOf = (
  item: string,
  photo: number,
  model: number,
  isOff: boolean,
  hintOf: () => string | null,
): Found => {
  const hint = isOff ? hintOf() : null;
  return {
    item,
    photo,
    model: thousandth(model),
    difference: thousandth(model - photo),
    isOff,
    ...(hint !== null && { hint }),
  };
};
const unseen = (item: string, photo: number, hint = UNSEEN): Found => ({
  item,
  photo,
  model: null,
  difference: null,
  isOff: true,
  hint,
});

function compareWhole(
  scene: Scene,
  { width, widestFromBottom }: NonNullable<Measured['whole']>,
  parts: NonNullable<Measured['parts']>,
) {
  const { assembly, outline } = scene;
  const { whole } = outline;
  const items: Found[] = [];
  if (width !== undefined) {
    const model = whole.width / whole.height;
    items.push(
      itemOf('whole.width', width, model, isOffLength(width, model), () =>
        shapeOf(scene, width, parts),
      ),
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
          const rounds = Math.round(mm / straightOf(scene, left).rise);
          if (rounds === 0) return null;
          return `部品 ${left.part} のいちばん太い所を、約 ${String(rounds)} 段分${way}へ動かす (増やし目と減らし目の段の位置を変える)`;
        },
      ),
    );
  }
  return items;
}

/** 全体の縦横の比を写真に合わせる手がかり */
function shapeOf(
  scene: Scene,
  width: number,
  parts: NonNullable<Measured['parts']>,
): string | null {
  const { assembly, outline, view, without, scale } = scene;
  const { whole, spans } = outline;
  const shape = whole.width / whole.height < width ? '写真より縦に長い' : '写真より横に長い';
  const waysOf = (ways: (string | null | undefined)[]) => {
    const known = ways.filter((way) => way !== null && way !== undefined);
    return known.length > 0 ? known.join('、または、') : null;
  };

  const own = parts.flatMap((part) => {
    const largest = largestOf(scene, part.id);
    if (!largest || scale === null) return [];
    const { piece, seen } = largest;
    const ways = (['width', 'height'] as const).flatMap((side) => {
      const value = part[side];
      if (value === undefined) return [];
      const target = targetOf(scene, side, value);
      const isOff = isOffLength(target / scale.height, seen[side] / scale.height);
      return (isOff && changeOf(scene, piece, side, target - seen[side])) || [];
    });
    return [...new Set(ways)];
  });
  if (own.length > 0) {
    return `${shape}。ほかの部品と大きさの比が合わない部品から直す: ${own.join('。')}`;
  }

  const counted = assembly.pieces.flatMap((piece, i) => {
    const span = spans[i];
    return span && !without.has(piece.part) ? [{ piece, span }] : [];
  });
  const upright = counted
    .filter(({ piece }) => Math.abs(axesOf(piece).along[1]) >= ALIGNED)
    .toSorted((a, b) => b.span.height - a.span.height);
  const tallest = upright[0]?.piece;
  // 同じ太さの部品 (胴と底など) は、一緒に直さないと全体の幅が変わらない
  const wide = counted.filter(({ span }) => span.width >= DECIDES * whole.width);
  const [widest] = wide.map(({ piece }) => piece);
  if (!tallest && widest && isFacing(widest, view)) {
    return `${shape}。正面を向いた円は、目の数を変えても縦横の比が変わらない。鎖から編み始める長円か、付ける向きを見直す`;
  }
  const height = tallest && changeOf(scene, tallest, 'height', whole.width / width - whole.height);
  // 1 段より細かい差
  if (height === null) return null;
  const others = idsAt(
    ...upright
      .slice(1)
      .map(({ piece }) => piece)
      .filter((piece) => piece.part !== tallest?.part),
  );
  const more = height !== undefined && others !== '' ? ` (縦に並ぶ ${others} の高さも見る)` : '';
  const [left, right] = whole.edges.map((edge) => assembly.pieces[edge]);
  const across = widest
    ? changeOf(
        scene,
        widest,
        'width',
        whole.height * width - whole.width,
        wide.map(({ piece }) => piece),
      )
    : `幅は ${idsAt(left, right)} の付ける所で決まっているので、そこを見直す`;
  const way = waysOf([height === undefined ? null : `${height}${more}`, across]);
  return way === null ? null : `${shape}。高さか幅のどちらかを直す: ${way}`;
}

/** 見る人のほうを向いた部品。見えるのは断面なので、幅も高さも、目の数で決まる */
const isFacing = (piece: PlacedPart, view: OutlineView) => {
  const { along } = axesOf(piece);
  const { toward } = OUTLINE_CAMERAS[view];
  return Math.abs(along[0] * toward[0] + along[2] * toward[2]) >= ALIGNED;
};

const idsAt = (...pieces: (PlacedPart | undefined)[]) =>
  [...new Set(pieces.flatMap((piece) => piece?.part ?? []))].join('・');

function comparePart(
  scene: Scene,
  { id, ...photo }: NonNullable<Measured['parts']>[number],
): Found[] {
  const { outline, view } = scene;
  const largest = largestOf(scene, id);
  const found = (['width', 'height'] as const).flatMap((side) => {
    const value = photo[side];
    if (value === undefined) return [];
    const item = `parts.${id}.${side}`;
    if (largest === undefined) return [unseen(item, value)];
    const { piece, seen } = largest;
    const all = outline.whole[side];
    const model = seen[side] / all;
    return [
      itemOf(item, value, model, isOffLength(value, model), () => {
        const target = targetOf(scene, side, value);
        // 全体のほうがずれているだけで、この部品の大きさは合っている
        if (scene.scale && !isOffLength(value, (value * seen[side]) / target)) return null;
        // この部品を小さくすると、全体も一緒に小さくなる
        if (scene.scale === null && model >= DECIDES && value < model) {
          const [name, way] = side === 'width' ? ['幅', '横'] : ['高さ', '縦'];
          return `全体の${name}が、部品 ${id} だけで決まっている。写真では、ほかの部品がもっと${way}へ出ているはずなので、そちらの大きさと付ける所を見直す`;
        }
        return changeOf(scene, piece, side, target - seen[side]);
      }),
    ];
  });
  const [first, second] = found;
  // 正面を向いた円では、幅と高さの直し方が同じ。2 回分と読まれないように、1 つにする
  if (first?.hint && second?.hint && largest && isFacing(largest.piece, view)) {
    return [first, withoutHint(second)];
  }
  return found;
}

/** 見えている 1 個。いくつも見えれば、いちばん大きく見えるもの */
const largestOf = ({ assembly, outline }: Omit<Scene, 'scale'>, id: string) =>
  assembly.pieces
    .flatMap((piece, i) => {
      const seen = outline.pieces[i];
      return piece.part === id && seen ? [{ piece, seen }] : [];
    })
    .toSorted((a, b) => b.seen.width * b.seen.height - a.seen.width * a.seen.height)[0];

/** 増減のない段の数 (`count`) と、1 段足したときに伸びる長さ (mm)。なければ、段の高さ */
function straightOf({ pattern, assembly }: Scene, { shape }: PlacedPart) {
  const part = pattern.parts[shape];
  const own = assembly.shapes[shape];
  if (!part || !own) return { count: 0, rise: pattern.gauge.roundMm };
  // 足す段は、立った所に入る。端の丸みで寝ている段も数えられるように、編み地に沿った長さで測る
  const lines =
    own.form === 'tube'
      ? own.rings.map((ring) => ({ y: ring.y, out: meanRadius(ring) }))
      : own.rows.map(({ y }) => ({ y, out: 0 }));
  const counts = stitchCounts(part);
  const rises = counts.flatMap((count, i) => {
    const [below, above] = [lines[i], lines[i + 1]];
    return i > 0 && count === counts[i - 1] && below && above
      ? [Math.hypot(above.y - below.y, above.out - below.out)]
      : [];
  });
  const rise = rises.length > 0 ? mean(rises) : 0;
  return { count: rises.length, rise: rise > 0 ? rise : pattern.gauge.roundMm };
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
  /** 同じ太さで、一緒に直す部品 */
  together: readonly PlacedPart[] = [piece],
): string | null {
  const { pattern, assembly, view } = scene;
  const { right, up } = OUTLINE_CAMERAS[view];
  const direction = side === 'width' ? right : up;
  const alongOf = (axis: readonly [number, number, number]) =>
    Math.abs(axis[0] * direction[0] + axis[1] * direction[1] + axis[2] * direction[2]);
  const { along, face } = axesOf(piece);
  const id = `部品 ${idsAt(...together)}`;
  const isMore = mm > 0;
  if (alongOf(along) >= ALIGNED) {
    const { count, rise } = straightOf(scene, piece);
    const rounds = Math.round(Math.abs(mm) / rise);
    if (rounds === 0) return null;
    if (!isMore && rounds > count) {
      return `${id} の段を、約 ${String(rounds)} 段減らす (増減のない段は ${String(count)} 段だけなので、増やし目と減らし目の段も見直す)`;
    }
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
): Found[] {
  const { assembly, outline, view } = scene;
  const { whole } = outline;
  const seen = assembly.accessories.filter((one) => one.accessory === id && outline.isSeen(one));
  const [first, second] = seen;
  const items: Found[] = [];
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
  // 突き出した筒では、段を変えても高さがほとんど変わらない。遠い段ほど隠れやすいので、近い段を選ぶ
  const enough = Math.min(...heights.map(missOf)) + pattern.gauge.roundMm / 4;
  const best = heights.reduce(
    (found, height, i) =>
      missOf(height) <= enough && Math.abs(i + 1 - at.round) < Math.abs(found + 1 - at.round)
        ? i
        : found,
    heights.findIndex((height) => missOf(height) <= enough),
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
