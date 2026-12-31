import {
  type Assembly,
  assemblePattern,
  countPieces,
  countPlaced,
  type Joint,
  jointsOf,
  meanRadius,
  type Part,
  type PartShape,
  type Pattern,
  shapePart,
  type Size,
  stitchCounts,
  summarizeMaterials,
} from '@amizu/pattern';
import { describePlaced } from './placed.ts';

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
export const summarize = (pattern: Pattern, first?: ReadonlySet<string>) =>
  measure(pattern, first).calculated;

/**
 * `summarize` の結果と、そのために組み立てた作品。`joints` は `assembly.pieces` と同じ順の付き方。
 * 作品全体を計算しない大きさなら、`assembly` は null で、`joints` は空
 */
export function measure(pattern: Pattern, first: ReadonlySet<string> = new Set()) {
  const { parts, yarns, accessories } = summarizeMaterials(pattern);
  const pieces = new Map(parts.map(({ id, count }) => [id, count]));
  const { sizes, size, assembly } = sizesOf(pattern, pieces, first);
  const joints: Joint[] = assembly === null ? [] : jointsOf(pattern, assembly);
  const placed = assembly && describePlaced(assembly, joints);
  const calculated = {
    /** 付属品を除いた、作品の寸法 */
    size,
    parts: pattern.parts.map((part) => ({
      id: part.id,
      pieces: pieces.get(part.id) ?? 0,
      size: sizes.get(part.id) ?? null,
      stitches: stitchCounts(part),
      ...(placed && { placed: placed.get(part.id) ?? [] }),
    })),
    yarns: yarns.map(({ id, stitches }) => ({ id, stitches })),
    accessories: accessories.map(({ id, count }) => ({ id, pieces: count })),
    ...(size === null && { note: NOT_ASSEMBLED }),
  };
  return { calculated, assembly, joints };
}

function sizesOf(
  pattern: Pattern,
  pieces: ReadonlyMap<string, number>,
  first: ReadonlySet<string>,
): { sizes: Map<string, Size>; size: Size | null; assembly: Assembly | null } {
  if (isSmall(pattern, pieces)) {
    const assembly = assemblePattern(pattern, { stitches: false });
    const { shapes, size } = assembly;
    return {
      sizes: new Map(shapes.map((shape) => [shape.part, rounded(shape.size)])),
      size: rounded(size),
      assembly,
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
  return { sizes, size: null, assembly: null };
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

type Tube = PartShape & { form: 'tube' };

const RIM = {
  /** 縁が開いているとみなす太さ。部品のいちばん太い所に対する割合 */
  open: 0.6,
  /** 縁どうしを合わせるとみなす太さの違い (細いほう ÷ 太いほう) */
  alike: 0.7,
  /** 底かふたとみなす、幅に対する高さ (編み地の厚みを除く) の上限。深いカップは、底で相手の口をふさぐこともあるので数えない */
  cover: 1 / 3,
  /** これより平らな相手は、縁が裾なのか、重ねた飾りなのか決められない */
  plate: 1 / 4,
} as const;

/** 編み終わりか編み始めの縁の太さ。開いていなければ null */
function openRim({ rings }: Tube, end: 'start' | 'finish'): number | null {
  const [edge] = end === 'start' ? rings : rings.slice(-1);
  const radius = edge === undefined ? 0 : meanRadius(edge);
  return radius > 0 && radius >= RIM.open * Math.max(...rings.map(meanRadius)) ? radius : null;
}
const isAlike = (a: number, b: number) => Math.min(a, b) >= RIM.alike * Math.max(a, b);

/**
 * 底かふたのように平らな部品を、相手の開いた縁に、閉じた編み始めの側で付けたときの注意。真ん中が縁に付き、
 * 部品の縁が外を向く。閉じた面に付けたカップなど、わざとそう付ける形と見分けられないときは出さない
 */
export function outwardCovers(pattern: Pattern): string[] {
  const { parts } = pattern;
  const found = parts.flatMap((part) =>
    // 輪に編んだ部品の編み始めは、鎖を輪にしたときのほかは閉じている
    part.mode === 'flat' || part.start.type === 'chain-ring'
      ? []
      : part.placements.flatMap((placement) => {
          const parent = parts.find(({ id }) => id === placement.to);
          const end = parent && openEndAt(parent, placement.round);
          return placement.attach === 'start' && placement.tilt === 0 && end
            ? [{ part, parent, end, round: placement.round }]
            : [];
        }),
  );
  if (found.length === 0 || !isSmall(pattern, countPieces(parts))) return [];

  const shapes = new Map<string, Tube | null>();
  const tubeOf = ({ id }: Part): Tube | null => {
    const known = shapes.get(id);
    if (known !== undefined) return known;
    const shape = shapePart(pattern, id, { stitches: false });
    const tube = shape?.form === 'tube' ? shape : null;
    shapes.set(id, tube);
    return tube;
  };
  /** 縁に、同じくらいの太さのほかの部品も付いているか。もうふさいであるなら、重ねた飾りかもしれない */
  const isShared = (to: Part, round: number, rim: number, self: Part) =>
    parts.some((other) => {
      if (other === self) return false;
      if (!other.placements.some((one) => one.to === to.id && one.round === round)) return false;
      const shape = tubeOf(other);
      return shape !== null && isAlike(Math.max(...shape.rings.map(meanRadius)), rim);
    });

  return found.flatMap(({ part, parent, end, round }) => {
    const [cover, body] = [tubeOf(part), tubeOf(parent)];
    if (cover === null || body === null) return [];
    const [own, rim] = [openRim(cover, 'finish'), openRim(body, end)];
    if (own === null || rim === null || !isAlike(own, rim)) return [];
    if (cover.size.height - cover.thickness > RIM.cover * cover.size.width) return [];
    if (body.size.height <= RIM.plate * body.size.width) return [];
    if (part.placements.filter((one) => one.to === parent.id && one.round === round).length > 1) {
      return [];
    }
    // 相手がその縁で、別の部品に付いている。口はもうふさがっている
    if (parent.placements.some(({ attach = 'finish' }) => attach === end)) return [];
    if (isShared(parent, round, rim, part) || isShared(part, part.rounds.length, own, part)) {
      return [];
    }
    return [
      `部品 ${part.id} は、${parent.id} の開いた縁 (${String(round)} 段目) に、閉じた編み始めの側 ("attach": "start") で付いているので、${part.id} の縁が外を向きます。口をふさぐ底やふたなら、この attach を消して、編み終わりの縁どうしを合わせてください`,
    ];
  });
}

/** `round` が端の段なら、その端。わと鎖から編んだ編み始めは、閉じているので数えない */
function openEndAt({ mode, rounds, start }: Part, round: number): 'start' | 'finish' | null {
  if (mode === 'flat') return null;
  if (round === rounds.length) return 'finish';
  return round === 1 && start.type === 'chain-ring' ? 'start' : null;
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
