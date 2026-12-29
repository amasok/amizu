import {
  assemblePattern,
  countPieces,
  countPlaced,
  type Pattern,
  shapePart,
  type Size,
  stitchCounts,
  summarizeMaterials,
} from '@amizu/pattern';

/** 1 回の要求で寸法を計算する大きさ。形の計算を、CPU 時間 (1 回 10 ms) に収めるため */
export const SIZE_LIMITS = {
  /** 段の合計。1 部品は 200 段までなので、部品 1 つなら必ず計算できる */
  rounds: 200,
  /** 組み立てる部品の個数 */
  pieces: 60,
  /** そのうち、綿を固く詰めない部品の個数。垂れる角度を 1 個ずつ探すので、時間がかかる */
  limpPieces: 8,
} as const;
/** 絵に描く付属品の個数。目が並ぶ作品でも 10 個ほど */
const PICTURE_ACCESSORIES = 100;

const sum = (values: Iterable<number>) => [...values].reduce((total, value) => total + value, 0);

/** 1 回の要求で、作品全体を組み立てられる大きさか */
function isSmall({ parts }: Pattern, pieces: ReadonlyMap<string, number>): boolean {
  const limp = parts.filter(
    ({ stuffing, placements }) => stuffing !== 'firm' && placements.length > 0,
  );
  return (
    sum(parts.map(({ rounds }) => rounds.length)) <= SIZE_LIMITS.rounds &&
    sum(pieces.values()) <= SIZE_LIMITS.pieces &&
    sum(limp.map(({ id }) => pieces.get(id) ?? 0)) <= SIZE_LIMITS.limpPieces
  );
}

/** 1 回の要求で、3D の絵を描ける大きさか */
export function canDraw(pattern: Pattern): boolean {
  const pieces = countPieces(pattern.parts);
  const accessories = pattern.accessories.map(({ placements }) => countPlaced(placements, pieces));
  return isSmall(pattern, pieces) && sum(accessories) <= PICTURE_ACCESSORIES;
}

const tenth = (value: number) => Math.round(value * 10) / 10;
export const rounded = (size: Size): Size => ({
  height: tenth(size.height),
  width: tenth(size.width),
  depth: tenth(size.depth),
});

const NOT_ASSEMBLED =
  '段か部品の個数が多いので、作品全体の寸法 (size) は計算していません。size が null の部品は、get_pattern で part を指定すると寸法が分かります';

/**
 * 編み図から計算した、個数・目数・寸法 (mm)。
 * @param first 大きい編み図のときに、先に寸法を計算する部品
 */
export function summarize(pattern: Pattern, first: ReadonlySet<string> = new Set()) {
  const { parts, yarns, accessories } = summarizeMaterials(pattern);
  const pieces = new Map(parts.map(({ id, count }) => [id, count]));
  const { sizes, size } = sizesOf(pattern, pieces, first);
  return {
    /** 付属品を除いた、作品の寸法 */
    size,
    parts: pattern.parts.map((part) => ({
      id: part.id,
      pieces: pieces.get(part.id) ?? 0,
      size: sizes.get(part.id) ?? null,
      stitches: stitchCounts(part),
    })),
    yarns: yarns.map(({ id, stitches }) => ({ id, stitches })),
    accessories: accessories.map(({ id, count }) => ({ id, pieces: count })),
    ...(size === null && { note: NOT_ASSEMBLED }),
  };
}

function sizesOf(
  pattern: Pattern,
  pieces: ReadonlyMap<string, number>,
  first: ReadonlySet<string>,
): { sizes: Map<string, Size>; size: Size | null } {
  if (isSmall(pattern, pieces)) {
    const { shapes, size } = assemblePattern(pattern, { stitches: false });
    return {
      sizes: new Map(shapes.map((shape) => [shape.part, rounded(shape.size)])),
      size: rounded(size),
    };
  }
  const sizes = new Map<string, Size>();
  let left: number = SIZE_LIMITS.rounds;
  const ordered = pattern.parts.toSorted(
    (a, b) => Number(first.has(b.id)) - Number(first.has(a.id)),
  );
  for (const part of ordered) {
    if (part.rounds.length > left) continue;
    const shape = shapePart(pattern, part.id, { stitches: false });
    if (shape === null) continue;
    left -= part.rounds.length;
    sizes.set(part.id, rounded(shape.size));
  }
  return { sizes, size: null };
}

/**
 * 段の数が変わった部品に、ほかのものが付いているときの注意。付ける段の番号は、勝手に動かさない。
 * 同じ書き込みで足したものと、`round` を直したものは、もう確かめてあるので数えない
 */
export function movedPlacements(before: Pattern | null, after: Pattern): string[] {
  const counts = new Map(before?.parts.map(({ id, rounds }) => [id, rounds.length]));
  const roundsOf = (item: { placements: readonly { to: string; round: number }[] }, id: string) =>
    item.placements.filter(({ to }) => to === id).map(({ round }) => round);
  const known = new Map<string, Pattern['parts'][number] | Pattern['accessories'][number]>(
    before === null ? [] : itemsOf(before),
  );
  return after.parts.flatMap(({ id, rounds }) => {
    const count = counts.get(id);
    if (count === undefined || count === rounds.length) return [];
    const attached = itemsOf(after)
      .filter(([key, item]) => {
        const earlier = known.get(key);
        const old = earlier === undefined ? [] : roundsOf(earlier, id);
        const rounds = roundsOf(item, id);
        // 数か並びが変わったときは、どれとどれが同じものか決められないので、残っている番号で見る
        const isMatched =
          rounds.length === old.length && !isSame(rounds.toSorted(), old.toSorted());
        return rounds.some((round, i) => (isMatched ? old[i] === round : old.includes(round)));
      })
      .map(([, item]) => item.id);
    if (attached.length === 0) return [];
    return [
      `部品 ${id} の段が ${String(count)} から ${String(rounds.length)} に変わりました。付けている ${attached.join('・')} の placements の round は自動では動かないので、位置を確かめてください`,
    ];
  });
}

const isSame = (a: readonly number[], b: readonly number[]) =>
  a.every((value, i) => value === b[i]);

/** 部品と付属品。ID は、部品と付属品で重なってもよい */
const itemsOf = ({ parts, accessories }: Pattern) => [
  ...parts.map((part) => [`part ${part.id}`, part] as const),
  ...accessories.map((accessory) => [`accessory ${accessory.id}`, accessory] as const),
];

/** 前の版から中身が変わった部品の ID */
export function changedParts(before: Pattern | null, after: Pattern): Set<string> {
  const texts = new Map(before?.parts.map((part) => [part.id, JSON.stringify(part)]));
  return new Set(
    after.parts.filter((part) => texts.get(part.id) !== JSON.stringify(part)).map(({ id }) => id),
  );
}
